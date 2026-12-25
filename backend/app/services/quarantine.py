"""Automatic user quarantine (FR-074 / AL-267).

A user is quarantined when an upload contains malware, or after too many suspicious
upload rejections within a short window. Quarantine only flips ``users.status``: the
account can no longer sign in or change data (see ``deps.get_current_user`` and
``db.locks``), while its documents stay untouched for review. Admins see every
quarantine in the security audit log and lift it with
``POST /admin/users/{id}/unquarantine`` (AL-268).
"""
from __future__ import annotations

import logging
import uuid

from redis.exceptions import RedisError
from sqlalchemy import update

from backend.app.core.config import settings
from backend.app.core.redis import get_redis
from backend.app.db.session import AsyncSessionLocal
from backend.app.models.user import User
from backend.app.services import audit_log

logger = logging.getLogger(__name__)


def _rejections_key(user_id: uuid.UUID | str) -> str:
    return f"quarantine:upload_rejections:{user_id}"


async def quarantine_user(user_id: uuid.UUID | str, reason: str, ip_address: str | None = None) -> bool:
    """Quarantine an active user and record it in the audit log.

    Returns True when the account was quarantined now, False when it was already
    quarantined, deleted or missing. Never raises: a failure here must not hide the
    original upload error from the caller.
    """
    target_id = uuid.UUID(str(user_id))
    try:
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                update(User)
                .where(User.id == target_id, User.status == "active", User.is_deleted.is_(False))
                .values(status="quarantined", wipe_in_progress=False)
                .returning(User.id)
            )
            changed = result.scalar_one_or_none() is not None
            if not changed:
                # AL-263: a wipe locks the account with status="quarantined" and
                # wipe_in_progress=True, and lifts that lock when it ends. A security
                # quarantine raised during the wipe takes the lock over, so the wipe's
                # end keeps the account locked until an admin lifts it.
                result = await session.execute(
                    update(User)
                    .where(
                        User.id == target_id,
                        User.status == "quarantined",
                        User.wipe_in_progress.is_(True),
                        User.is_deleted.is_(False),
                    )
                    .values(wipe_in_progress=False)
                    .returning(User.id)
                )
                changed = result.scalar_one_or_none() is not None
            await session.commit()
    except Exception:
        logger.exception("Automatic quarantine failed for user_id=%s", target_id)
        return False

    if not changed:
        return False

    logger.warning("User quarantined automatically: user_id=%s reason=%s", target_id, reason)
    await audit_log.record_security_event(
        event_type=audit_log.USER_QUARANTINED,
        user_id=target_id,
        filename=None,
        reason=f"Automatic quarantine: {reason}",
        ip_address=ip_address,
    )
    await _reset_rejections(target_id)
    return True


async def quarantine_for_malware(
    user_id: uuid.UUID | str, signature: str, ip_address: str | None = None
) -> bool:
    """Quarantine the uploader of an infected file, if enabled."""
    if not settings.AUTO_QUARANTINE_ON_MALWARE:
        return False
    return await quarantine_user(user_id, f"malware detected ({signature})", ip_address)


async def record_suspicious_rejection(user_id: uuid.UUID | str, ip_address: str | None = None) -> bool:
    """Count a suspicious upload rejection; quarantine when the limit is reached.

    Returns True when this rejection caused a quarantine. If Redis is unavailable the
    rejection is not counted (the upload itself is still rejected).
    """
    limit = settings.AUTO_QUARANTINE_REJECTION_LIMIT
    if limit <= 0:
        return False
    key = _rejections_key(user_id)
    try:
        pipe = get_redis().pipeline()
        pipe.incr(key)
        pipe.expire(key, settings.AUTO_QUARANTINE_WINDOW_MINUTES * 60)
        count, _ = await pipe.execute()
    except RedisError:
        logger.warning("Upload rejection counter unavailable; not counted for user_id=%s", user_id)
        return False

    if int(count) < limit:
        return False
    return await quarantine_user(
        user_id,
        f"{count} rejected uploads within {settings.AUTO_QUARANTINE_WINDOW_MINUTES} minutes",
        ip_address,
    )


async def _reset_rejections(user_id: uuid.UUID | str) -> None:
    """Start counting from zero again, so a lifted quarantine is not re-triggered at once."""
    try:
        await get_redis().delete(_rejections_key(user_id))
    except RedisError:
        pass
