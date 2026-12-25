"""Per-user upload limits for multi-file uploads (FR-087 / AL-357).

Three limits stop one user from overloading the server:

* storage: the total size of a user's documents may not pass their storage limit: the one an
  admin set for them (AL-351), else MAX_USER_STORAGE_BYTES. The
  final check runs under the per-user storage lock (``db.locks.lock_user_storage``), so two
  uploads at the same moment cannot both pass it;
* rate: UPLOAD_RATE_MAX_FILES files per UPLOAD_RATE_FILES_WINDOW_MINUTES and
  UPLOAD_RATE_MAX_BYTES per UPLOAD_RATE_BYTES_WINDOW_MINUTES, counted in Redis. A refused
  upload gets HTTP 429 with Retry-After and is not counted;
* batch: at most UPLOAD_BATCH_MAX_FILES files in one pre-check (POST /documents/upload-check).
  Each file is still uploaded with its own request, so the rate limit is what the server
  enforces on every upload.

Rate-limit refusals are not suspicious: they never count toward automatic quarantine.
"""
from __future__ import annotations

import logging
import math
import uuid
from dataclasses import dataclass

from fastapi import HTTPException, status
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.core.redis import get_redis
from backend.app.models.document import Document
from backend.app.models.user import User

logger = logging.getLogger(__name__)

RATE_UNAVAILABLE = "Upload limits cannot be checked right now. Please try again in a moment."


def format_bytes(size: int) -> str:
    """Readable size in binary units, like the frontend's formatBytes (e.g. 120 MB)."""
    if size < 1024:
        return f"{size} B"
    value = float(size)
    unit = "B"
    for unit in ("KB", "MB", "GB", "TB"):
        value /= 1024
        if value < 1024:
            break
    number = f"{value:.1f}".removesuffix(".0") if value < 10 else str(round(value))
    return f"{number} {unit}"


def format_wait(seconds: int) -> str:
    """'45 seconds', '1 minute', '7 minutes'."""
    if seconds < 60:
        return f"{seconds} second{'' if seconds == 1 else 's'}"
    minutes = math.ceil(seconds / 60)
    return f"{minutes} minute{'' if minutes == 1 else 's'}"


def _per_window(minutes: int) -> str:
    """'per 10 minutes', 'per hour', 'per 2 hours'."""
    if minutes == 60:
        return "per hour"
    if minutes > 60 and minutes % 60 == 0:
        return f"per {minutes // 60} hours"
    return "per minute" if minutes == 1 else f"per {minutes} minutes"


def _files_rule() -> str:
    return f"{settings.UPLOAD_RATE_MAX_FILES} files {_per_window(settings.UPLOAD_RATE_FILES_WINDOW_MINUTES)}"


def _bytes_rule() -> str:
    return f"{format_bytes(settings.UPLOAD_RATE_MAX_BYTES)} {_per_window(settings.UPLOAD_RATE_BYTES_WINDOW_MINUTES)}"


def _files_key(user_id: uuid.UUID | str) -> str:
    return f"upload_rate:files:{user_id}"


def _bytes_key(user_id: uuid.UUID | str) -> str:
    return f"upload_rate:bytes:{user_id}"


def _too_many(detail: str, retry_after: int) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=detail,
        headers={"Retry-After": str(retry_after)},
    )


# --- storage -----------------------------------------------------------------------------


async def storage_used(db: AsyncSession, user_id: uuid.UUID) -> int:
    """Total size in bytes of the user's own documents (private and public).

    Rejected uploads (FR-091) do not count: their file is in quarantine, not in user storage.
    """
    total = await db.scalar(
        select(func.coalesce(func.sum(Document.file_size), 0)).where(
            Document.user_id == user_id,
            Document.status != "rejected",
        )
    )
    return int(total or 0)


async def storage_limit(db: AsyncSession, user_id: uuid.UUID) -> int:
    """The user's storage limit in bytes (FR-085 / AL-351); 0 or less means no limit.

    An admin can set a limit for one user (``users.storage_limit_bytes``); users without one
    get the default MAX_USER_STORAGE_BYTES.
    """
    custom = await db.scalar(select(User.storage_limit_bytes).where(User.id == user_id))
    # Only a real positive number counts; anything else (no row, NULL) means the default.
    if isinstance(custom, int) and not isinstance(custom, bool) and custom > 0:
        return custom
    return settings.MAX_USER_STORAGE_BYTES


def storage_left(used: int, limit: int) -> int | None:
    """Bytes the user can still store, or None when there is no storage limit."""
    return None if limit <= 0 else max(0, limit - used)


def storage_refusal(needed: int, used: int, limit: int, *, files: int = 1) -> HTTPException:
    """413 with the space still left, e.g. 'you have 120 MB left of your 1 GB'."""
    subject = "This file needs" if files == 1 else "These files need"
    return HTTPException(
        status_code=413,
        detail=(
            f"Not enough storage. {subject} {format_bytes(needed)}, but you have "
            f"{format_bytes(max(0, limit - used))} left of your {format_bytes(limit)}."
        ),
    )


async def check_storage(
    db: AsyncSession, user_id: uuid.UUID, needed: int, *, replacing: int = 0
) -> None:
    """Raise 413 when `needed` more bytes do not fit (`replacing`: size of a file being replaced).

    Call it once early to fail fast, and again under ``lock_user_storage`` right before the
    new size is committed.
    """
    limit = await storage_limit(db, user_id)
    if limit <= 0:
        return
    used = await storage_used(db, user_id) - replacing
    if used + needed > limit:
        raise storage_refusal(needed, used, limit)


# --- rate --------------------------------------------------------------------------------


def _wait(ttl: int, window_seconds: int) -> int:
    """Seconds until a window resets; a key without expiry waits a whole window."""
    return max(1, int(ttl)) if int(ttl) >= 0 else window_seconds


async def count_upload(user_id: uuid.UUID, size: int) -> None:
    """Count one upload of `size` bytes; raise 429 with Retry-After when it passes a limit.

    Every upload that gets past this check counts, whatever happens to the file afterwards
    (the server has already received it). A refused upload is taken off the counters again.
    Fails closed with 503 when Redis is unavailable.
    """
    max_files = settings.UPLOAD_RATE_MAX_FILES
    max_bytes = settings.UPLOAD_RATE_MAX_BYTES
    if max_files <= 0 and max_bytes <= 0:
        return
    files_key, bytes_key = _files_key(user_id), _bytes_key(user_id)
    files_window = settings.UPLOAD_RATE_FILES_WINDOW_MINUTES * 60
    bytes_window = settings.UPLOAD_RATE_BYTES_WINDOW_MINUTES * 60
    try:
        redis = get_redis()
        # INCR and EXPIRE NX in one transaction: a new window gets its expiry, and a counter
        # left without one (a refund racing the expiry) gets one again, so a window always ends.
        async with redis.pipeline(transaction=True) as pipe:
            pipe.incr(files_key)
            pipe.expire(files_key, files_window, nx=True)
            pipe.ttl(files_key)
            pipe.incrby(bytes_key, size)
            pipe.expire(bytes_key, bytes_window, nx=True)
            pipe.ttl(bytes_key)
            files, _, files_ttl, total, _, bytes_ttl = await pipe.execute()

        over_files = max_files > 0 and int(files) > max_files
        over_bytes = max_bytes > 0 and int(total) > max_bytes
        if not (over_files or over_bytes):
            return
        async with redis.pipeline(transaction=True) as pipe:
            pipe.decr(files_key)
            pipe.decrby(bytes_key, size)
            await pipe.execute()
    except RedisError as exc:
        logger.warning("Upload rate limit unavailable for user_id=%s", user_id)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=RATE_UNAVAILABLE) from exc

    refusals = []
    if over_files:
        refusals.append((_wait(files_ttl, files_window), _files_rule()))
    if over_bytes:
        refusals.append((_wait(bytes_ttl, bytes_window), _bytes_rule()))
    retry_after, rule = max(refusals)
    logger.warning("Upload rate limit reached for user_id=%s (%s)", user_id, rule)
    raise _too_many(f"Upload limit reached: {rule}. Try again in {format_wait(retry_after)}.", retry_after)


@dataclass(frozen=True)
class RateRoom:
    """What the user can still upload in the current rate windows (None: no limit)."""

    uploads_left: int | None
    bytes_left: int | None
    files_reset: int  # seconds until the file window resets (0 when none is running)
    bytes_reset: int


async def rate_room(user_id: uuid.UUID) -> RateRoom:
    """Read the rate counters without counting anything. Fails closed with 503."""
    max_files = settings.UPLOAD_RATE_MAX_FILES
    max_bytes = settings.UPLOAD_RATE_MAX_BYTES
    if max_files <= 0 and max_bytes <= 0:
        return RateRoom(None, None, 0, 0)
    try:
        async with get_redis().pipeline(transaction=False) as pipe:
            pipe.get(_files_key(user_id))
            pipe.ttl(_files_key(user_id))
            pipe.get(_bytes_key(user_id))
            pipe.ttl(_bytes_key(user_id))
            files, files_ttl, total, bytes_ttl = await pipe.execute()
    except RedisError as exc:
        logger.warning("Upload rate limit unavailable for user_id=%s", user_id)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=RATE_UNAVAILABLE) from exc
    return RateRoom(
        uploads_left=max(0, max_files - int(files or 0)) if max_files > 0 else None,
        bytes_left=max(0, max_bytes - int(total or 0)) if max_bytes > 0 else None,
        files_reset=max(0, int(files_ttl)),
        bytes_reset=max(0, int(bytes_ttl)),
    )


def check_batch_rate(room: RateRoom, count: int, size: int) -> None:
    """Raise 429 when a planned batch of `count` files and `size` bytes does not fit `room`."""
    if room.uploads_left is not None and count > room.uploads_left:
        wait = max(1, room.files_reset)
        left = room.uploads_left
        if left == 0:
            detail = f"Upload limit reached: {_files_rule()}. Try again in {format_wait(wait)}."
        else:
            detail = (
                f"Upload limit: {_files_rule()}. You can upload {left} more "
                f"file{'' if left == 1 else 's'} now. Remove some files or try again in {format_wait(wait)}."
            )
        raise _too_many(detail, wait)
    if room.bytes_left is not None and size > room.bytes_left:
        wait = max(1, room.bytes_reset)
        if room.bytes_left == 0:
            detail = f"Upload limit reached: {_bytes_rule()}. Try again in {format_wait(wait)}."
        else:
            detail = (
                f"Upload limit: {_bytes_rule()}. You can upload {format_bytes(room.bytes_left)} more "
                f"now. Remove some files or try again in {format_wait(wait)}."
            )
        raise _too_many(detail, wait)
