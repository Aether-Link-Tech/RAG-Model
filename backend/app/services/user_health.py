"""Per-user health numbers for the admin dashboard (FR-076 / AL-272).

Accounts come from the users table; document counts, storage and last activity come
from the ``admin_user_health_stats`` database function, which counts across every
user's documents (private ones included) but only ever returns numbers. The calling
session must be bound to an admin, which the admin router already guarantees.
"""
from __future__ import annotations

import uuid

from sqlalchemy import bindparam, func, select, text
from sqlalchemy.dialects.postgresql import ARRAY, UUID
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.models.user import User
from backend.app.schemas.user import UserHealthItem, UserHealthPage

_STATS_SQL = text(
    "SELECT user_id, document_count, storage_bytes, last_activity "
    "FROM public.admin_user_health_stats(:user_ids)"
).bindparams(bindparam("user_ids", type_=ARRAY(UUID(as_uuid=True))))


def effective_storage_limit(user: User) -> int:
    """The limit an admin set for this user (AL-351), else MAX_USER_STORAGE_BYTES."""
    if user.storage_limit_bytes is not None:
        return int(user.storage_limit_bytes)
    return settings.MAX_USER_STORAGE_BYTES


async def storage_bytes_for(db: AsyncSession, user_id: uuid.UUID) -> int:
    """Storage one user's documents take, counted by the admin stats function.

    A plain SELECT from an admin session would only see that user's public documents
    (RLS), so the SECURITY DEFINER function is used, as for the dashboard.
    """
    row = (await db.execute(_STATS_SQL, {"user_ids": [user_id]})).first()
    return int(row.storage_bytes) if row is not None else 0


async def list_user_health(db: AsyncSession, *, limit: int, offset: int) -> UserHealthPage:
    """Return one page of active (not deleted) accounts with their health numbers."""
    active_users = User.is_deleted.is_(False)
    total = await db.scalar(select(func.count()).select_from(User).where(active_users)) or 0

    users = (
        await db.execute(
            select(User)
            .where(active_users)
            .order_by(User.created_at.desc(), User.id)
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    stats: dict[uuid.UUID, tuple[int, int, object]] = {}
    if users:
        rows = await db.execute(_STATS_SQL, {"user_ids": [user.id for user in users]})
        stats = {
            row.user_id: (int(row.document_count), int(row.storage_bytes), row.last_activity)
            for row in rows
        }

    items = []
    for user in users:
        document_count, storage_bytes, last_activity = stats.get(user.id, (0, 0, None))
        items.append(
            UserHealthItem(
                id=user.id,
                email=user.email,
                full_name=user.full_name,
                role=user.role,
                status=user.status,
                quarantined=user.status == "quarantined",
                document_count=document_count,
                storage_bytes=storage_bytes,
                storage_limit_bytes=max(0, effective_storage_limit(user)),
                storage_limit_is_default=user.storage_limit_bytes is None,
                last_activity=last_activity,
            )
        )
    return UserHealthPage(items=items, total=total, limit=limit, offset=offset)
