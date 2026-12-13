"""PostgreSQL per-user advisory locks for coordinating user-scoped wipe and indexing."""
from __future__ import annotations

import contextvars
import hashlib
import inspect
import uuid
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import HTTPException, status
from sqlalchemy import select, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from backend.app.models.user import User

_held_shared_locks: contextvars.ContextVar[frozenset[str]] = contextvars.ContextVar(
    "held_user_shared_locks", default=frozenset()
)


def user_advisory_lock_key(user_id: uuid.UUID | str) -> int:
    """Return a deterministic signed 64-bit PostgreSQL bigint key for a user."""
    normalized = uuid.UUID(str(user_id))
    digest = hashlib.sha256(f"user_wipe:{normalized}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], byteorder="big", signed=True)


def user_storage_lock_key(user_id: uuid.UUID | str) -> int:
    """Key of the per-user storage lock (FR-087), separate from the wipe lock key."""
    normalized = uuid.UUID(str(user_id))
    digest = hashlib.sha256(f"user_storage:{normalized}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], byteorder="big", signed=True)


async def lock_user_storage(db: AsyncSession, user_id: uuid.UUID | str) -> None:
    """Hold the user's storage lock until the current transaction commits or rolls back.

    Uploads take it right before the final storage check and keep it until the new size is
    committed, so two uploads at the same moment cannot both fit into the same free space.
    It has its own key: upgrading the shared wipe lock that uploads already hold could deadlock.
    """
    if not isinstance(db, AsyncSession) or db.get_bind().dialect.name != "postgresql":
        return
    await db.execute(
        text("SELECT pg_advisory_xact_lock(:key)"), {"key": user_storage_lock_key(user_id)}
    )


@asynccontextmanager
async def user_advisory_lock(
    user_id: uuid.UUID | str,
    *,
    exclusive: bool = False,
    bind: AsyncEngine | Engine | None = None,
) -> AsyncIterator[None]:
    """Acquire a PostgreSQL session-level advisory lock for `user_id` on a dedicated connection.

    Shared locks (`exclusive=False`) are reentrant per `user_id` within the same async
    context via a `ContextVar`, so nested `_process_document` -> `index_document`
    calls do not double-acquire.
    """
    uid_str = str(uuid.UUID(str(user_id)))
    if not exclusive and uid_str in _held_shared_locks.get():
        yield
        return

    if inspect.iscoroutine(bind):
        bind.close()
        yield
        return

    if bind is None:
        from backend.app.db.session import engine

        target_bind: AsyncEngine | Engine = engine
    else:
        target_bind = bind

    dialect = getattr(target_bind, "dialect", None)
    if getattr(dialect, "name", None) != "postgresql" or not hasattr(target_bind, "connect"):
        yield
        return

    key = user_advisory_lock_key(uid_str)
    acquire_fn = "pg_advisory_lock" if exclusive else "pg_advisory_lock_shared"
    release_fn = "pg_advisory_unlock" if exclusive else "pg_advisory_unlock_shared"

    if isinstance(target_bind, Engine):
        if getattr(dialect, "is_async", False):
            async_engine = AsyncEngine(target_bind)
        else:
            with target_bind.connect() as conn:
                conn = conn.execution_options(isolation_level="AUTOCOMMIT")
                conn.execute(text(f"SELECT {acquire_fn}(:key)"), {"key": key})
                token = (
                    None
                    if exclusive
                    else _held_shared_locks.set(_held_shared_locks.get() | {uid_str})
                )
                try:
                    yield
                finally:
                    if token is not None:
                        _held_shared_locks.reset(token)
                    unlocked = False
                    try:
                        conn.execute(text(f"SELECT {release_fn}(:key)"), {"key": key})
                        unlocked = True
                    finally:
                        if not unlocked:
                            conn.invalidate()
            return
    else:
        async_engine = target_bind

    async with async_engine.connect() as conn:
        conn = await conn.execution_options(isolation_level="AUTOCOMMIT")
        await conn.execute(text(f"SELECT {acquire_fn}(:key)"), {"key": key})
        token = (
            None
            if exclusive
            else _held_shared_locks.set(_held_shared_locks.get() | {uid_str})
        )
        try:
            yield
        finally:
            if token is not None:
                _held_shared_locks.reset(token)
            unlocked = False
            try:
                await conn.execute(text(f"SELECT {release_fn}(:key)"), {"key": key})
                unlocked = True
            finally:
                if not unlocked:
                    await conn.invalidate()


async def check_user_can_mutate(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    expected_wipe_epoch: int | None = None,
) -> bool:
    """Query PostgreSQL directly (bypassing ORM identity map) to verify the user can mutate data.

    Returns True iff the user row exists, `status == 'active'`, `is_deleted is False`,
    and (`expected_wipe_epoch is None or wipe_epoch == expected_wipe_epoch`).
    """
    if not isinstance(db, AsyncSession):
        return True
    result = await db.execute(
        select(User.status, User.is_deleted, User.wipe_epoch).where(User.id == user_id)
    )
    row = result.first()
    if row is None:
        return False
    user_status, is_deleted, wipe_epoch = row
    if user_status != "active" or is_deleted is not False:
        return False
    if expected_wipe_epoch is not None and wipe_epoch != expected_wipe_epoch:
        return False
    return True


async def require_active_user_for_mutation(
    db: AsyncSession,
    current_user: User,
) -> None:
    """Abort with 401 if `current_user` is quarantined, deleted, or from a pre-wipe epoch."""
    if not isinstance(db, AsyncSession):
        if (
            getattr(current_user, "status", "active") != "active"
            or getattr(current_user, "is_deleted", False) is not False
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="User account is quarantined or inactive",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return
    can_mutate = await check_user_can_mutate(
        db,
        current_user.id,
        expected_wipe_epoch=getattr(current_user, "wipe_epoch", None),
    )
    if not can_mutate:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account is quarantined or inactive",
            headers={"WWW-Authenticate": "Bearer"},
        )


def user_processing_lock_key(user_id: uuid.UUID | str) -> int:
    """Key of the per-user processing-slot lock (FR-087), separate from the wipe lock key."""
    normalized = uuid.UUID(str(user_id))
    digest = hashlib.sha256(f"user_processing:{normalized}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], byteorder="big", signed=True)


async def lock_user_processing(db: AsyncSession, user_id: uuid.UUID | str) -> None:
    """Hold the user's processing-slot lock until the current transaction ends (FR-087).

    A worker counts the user's documents in 'processing' and claims a slot in the same
    transaction, so two workers can never take the same last free slot.
    """
    if not isinstance(db, AsyncSession) or db.get_bind().dialect.name != "postgresql":
        return
    await db.execute(
        text("SELECT pg_advisory_xact_lock(:key)"), {"key": user_processing_lock_key(user_id)}
    )
