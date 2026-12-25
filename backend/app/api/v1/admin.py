"""Admin-only routes (FR-004 / AL-124, AL-126).

The role guard is applied once at router level, so every route added under
/admin is admin-only by default: regular users get 403, anonymous callers 401.
"""
import logging
import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError

from backend.app.api.deps import AdminUser, DbSession, require_roles
from backend.app.api.v1 import users as users_api
from backend.app.core.roles import UserRole
from backend.app.db.locks import user_advisory_lock
from backend.app.models.audit import SecurityAuditLog
from backend.app.models.document import Document
from backend.app.models.role import Role
from backend.app.models.user import User
from backend.app.schemas.chat import ShowcaseUpdate
from backend.app.schemas.user import (
    RoleResponse,
    UserHealthPage,
    UserResponse,
    UserRoleUpdate,
    UserStorageLimitResponse,
    UserStorageLimitUpdate,
    UserWipeRequest,
    UserWipeResponse,
)
from backend.app.services import audit_log, user_health
from backend.app.services.audit_log import EVENT_TYPES
from backend.app.services.user_wipe import wipe_user_data

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/admin",
    tags=["Admin"],
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)


@router.get("/users", response_model=list[UserResponse])
async def admin_list_users(current_admin: AdminUser, db: DbSession) -> list[User]:
    return await users_api.list_users(current_admin, db)


@router.get("/users/health", response_model=UserHealthPage)
async def admin_user_health(
    current_admin: AdminUser,
    db: DbSession,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
) -> UserHealthPage:
    """Admin-only: status, document count, storage and last activity per user (FR-076 / AL-272).

    Paginated with limit/offset, newest accounts first. Deleted accounts are left out.
    """
    return await user_health.list_user_health(db, limit=limit, offset=offset)


@router.patch("/users/{user_id}/role", response_model=UserResponse)
async def admin_update_user_role(
    user_id: uuid.UUID,
    payload: UserRoleUpdate,
    current_admin: AdminUser,
    db: DbSession,
) -> User:
    return await users_api.update_user_role(user_id, payload, current_admin, db)


@router.post("/users/{user_id}/wipe", response_model=UserWipeResponse)
async def admin_wipe_user(
    user_id: uuid.UUID,
    payload: UserWipeRequest,
    current_admin: AdminUser,
    db: DbSession,
) -> UserWipeResponse:
    """Admin-only: wipe all data owned by a single target user (FR-073 / AL-262).

    Delegates to the AL-261 user-scoped wipe service, which handles quarantine,
    advisory locking, cross-store deletion, audit lifecycle events, and reactivation.
    Soft-deleted target accounts are allowed so leftover data can still be purged.
    """
    _ = payload.confirm  # Validated as Literal[True] by Pydantic.
    if user_id == current_admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Administrators cannot wipe their own account.",
        )

    target_exists = (
        await db.execute(select(User.id).where(User.id == user_id))
    ).scalar_one_or_none()
    if target_exists is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    try:
        result = await wipe_user_data(
            user_id,
            actor_user_id=current_admin.id,
            db=db,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invalid target user identifier.",
        ) from exc
    except DBAPIError as exc:
        orig = getattr(exc, "orig", None)
        sqlstate = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
        if sqlstate == "P0002":
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            ) from exc
        logger.exception(
            "Admin user wipe database error for target_user_id=%s actor_user_id=%s",
            user_id,
            current_admin.id,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="User wipe failed. The target account remains quarantined and the operation may be retried.",
        ) from exc
    except Exception as exc:
        logger.exception(
            "Admin user wipe failed for target_user_id=%s actor_user_id=%s",
            user_id,
            current_admin.id,
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="User wipe failed. The target account remains quarantined and the operation may be retried.",
        ) from exc

    return UserWipeResponse.model_validate(result)


@router.post("/users/{user_id}/unquarantine", response_model=UserResponse)
async def admin_unquarantine_user(
    user_id: uuid.UUID,
    current_admin: AdminUser,
    db: DbSession,
) -> User:
    """Admin-only: lift a user's quarantine after review (FR-074 / AL-268).

    Holds the same per-user lock as the wipe, so a quarantine cannot be lifted
    while that user's wipe is still running.
    """
    async with user_advisory_lock(user_id, exclusive=True, bind=db.get_bind()):
        result = await db.execute(
            select(User).where(User.id == user_id, User.is_deleted.is_(False))
        )
        target_user = result.scalar_one_or_none()
        if target_user is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            )
        if target_user.status != "quarantined":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="User is not quarantined.",
            )
        target_user.status = "active"
        # A wipe that failed half-way leaves its own quarantine marked; lifting it here ends
        # that too, so a later security quarantine is never mistaken for the wipe's (AL-263).
        target_user.wipe_in_progress = False
        await db.commit()
        await db.refresh(target_user)

    await audit_log.record_security_event(
        event_type=audit_log.USER_UNQUARANTINED,
        user_id=target_user.id,
        filename=None,
        reason=f"Quarantine lifted by admin actor_user_id={current_admin.id}",
        ip_address=None,
    )
    return target_user


@router.put("/users/{user_id}/storage-limit", response_model=UserStorageLimitResponse)
async def admin_set_storage_limit(
    user_id: uuid.UUID,
    payload: UserStorageLimitUpdate,
    current_admin: AdminUser,
    db: DbSession,
) -> UserStorageLimitResponse:
    """Admin-only: set one user's storage limit, or null for the default (FR-085 / AL-351).

    A limit below what the user already stores is allowed: nothing is deleted, the user
    just cannot upload more until they are under it again.
    """
    result = await db.execute(select(User).where(User.id == user_id, User.is_deleted.is_(False)))
    target_user = result.scalar_one_or_none()
    if target_user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")

    previous = target_user.storage_limit_bytes
    target_user.storage_limit_bytes = payload.storage_limit_bytes
    await db.commit()
    await db.refresh(target_user)

    await audit_log.record_security_event(
        event_type=audit_log.USER_STORAGE_LIMIT_CHANGED,
        user_id=target_user.id,
        filename=None,
        reason=(
            f"Storage limit changed by admin actor_user_id={current_admin.id} "
            f"from={previous if previous is not None else 'default'} "
            f"to={payload.storage_limit_bytes if payload.storage_limit_bytes is not None else 'default'}"
        ),
        ip_address=None,
    )
    return UserStorageLimitResponse(
        user_id=target_user.id,
        storage_limit_bytes=max(0, user_health.effective_storage_limit(target_user)),
        storage_limit_is_default=target_user.storage_limit_bytes is None,
        storage_used_bytes=await user_health.storage_bytes_for(db, target_user.id),
    )


@router.get("/roles", response_model=list[RoleResponse])
async def admin_list_roles(db: DbSession) -> list[Role]:
    result = await db.execute(select(Role).order_by(Role.id))
    return list(result.scalars().all())


# --- FR-069 / AL-168: security audit log ------------------------------------------


class AuditLogEntry(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID | None
    event_type: str
    filename: str | None
    reason: str
    ip_address: str | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class AuditLogPage(BaseModel):
    items: list[AuditLogEntry]
    total: int
    limit: int
    offset: int


@router.get("/audit-log", response_model=AuditLogPage)
async def list_audit_log(
    db: DbSession,
    event_type: Annotated[Literal[EVENT_TYPES] | None, Query()] = None,  # type: ignore[valid-type]
    user_id: uuid.UUID | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    q: Annotated[str | None, Query(max_length=100, description="Search filename or reason")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AuditLogPage:
    """Security audit log, newest first. PostgreSQL RLS also limits reads to admins."""
    filters = []
    if event_type:
        filters.append(SecurityAuditLog.event_type == event_type)
    if user_id:
        filters.append(SecurityAuditLog.user_id == user_id)
    if since:
        filters.append(SecurityAuditLog.created_at >= since)
    if until:
        filters.append(SecurityAuditLog.created_at <= until)
    if q:
        escaped = q.replace("\\", "\\\\").replace("%", "\%").replace("_", "\_")
        pattern = "%" + escaped + "%"
        filters.append(
            SecurityAuditLog.filename.ilike(pattern, escape="\\")
            | SecurityAuditLog.reason.ilike(pattern, escape="\\")
        )

    total = (await db.execute(select(func.count(SecurityAuditLog.id)).where(*filters))).scalar_one()
    rows = await db.execute(
        select(SecurityAuditLog)
        .where(*filters)
        .order_by(SecurityAuditLog.created_at.desc())
        .limit(limit)
        .offset(offset)
    )
    return AuditLogPage(
        items=[AuditLogEntry.model_validate(row) for row in rows.scalars().all()],
        total=int(total),
        limit=limit,
        offset=offset,
    )


class ShowcaseResponse(BaseModel):
    id: uuid.UUID
    filename: str
    showcase: bool


@router.patch("/documents/{document_id}/showcase", response_model=ShowcaseResponse)
async def set_document_showcase(
    document_id: uuid.UUID, payload: ShowcaseUpdate, db: DbSession, current_admin: AdminUser
) -> ShowcaseResponse:
    """Landing page: mark a public, indexed document as usable by guests (or remove it).

    Private documents are invisible to admins under RLS, so they are 404 like any missing document.
    """
    document = (await db.execute(select(Document).where(Document.id == document_id))).scalar_one_or_none()
    if document is None or document.visibility != "public":
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Document not found.")
    if payload.showcase and document.status != "indexed":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Only indexed documents can be shown to guests.")
    document.showcase = payload.showcase
    await db.commit()
    return ShowcaseResponse(id=document.id, filename=document.filename, showcase=document.showcase)
