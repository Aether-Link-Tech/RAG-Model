import logging
import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from backend.app.api.deps import AdminUser, CurrentUser, DbSession
from backend.app.core.roles import UserRole
from backend.app.core.security import hash_password
from backend.app.db.locks import require_active_user_for_mutation, user_advisory_lock
from backend.app.models.user import User
from backend.app.schemas.auth import normalize_email, validate_password_strength
from backend.app.schemas.user import UserCreate, UserResponse, UserRoleUpdate
from backend.app.services.storage_paths import remove_user_storage_dir
from backend.app.services.vector_store import delete_user_private_knowledge

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/users", tags=["Users"])


async def _soft_delete_user(db: DbSession, target_user: User) -> User:
    """Soft-delete a user account and purge only their private vector collection and storage folder.

    Public documents uploaded by the user remain intact in PostgreSQL, disk
    storage (``public/documents/``), and the shared public Chroma collection.
    """
    try:
        delete_user_private_knowledge(target_user.id)
    except Exception:
        logger.warning(
            "Best-effort private vector collection cleanup failed for user %s",
            target_user.id,
            exc_info=True,
        )
    target_user.is_deleted = True
    await db.commit()
    await db.refresh(target_user)
    try:
        remove_user_storage_dir(target_user.id)
    except Exception:
        logger.warning(
            "Best-effort private storage directory cleanup failed for user %s",
            target_user.id,
            exc_info=True,
        )
    return target_user


@router.post("", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def create_user(payload: UserCreate, _admin: AdminUser, db: DbSession) -> User:
    """Admin-only: create a regular, already-verified account.

    Self-service sign-up goes through POST /auth/register (captcha + email verification).
    """
    try:
        email = normalize_email(payload.email)
        validate_password_strength(payload.password)
    except ValueError as exc:
        raise HTTPException(
            status_code=422, detail=str(exc)
        ) from exc
    user = User(
        email=email,
        full_name=payload.full_name,
        hashed_password=hash_password(payload.password),
        role=UserRole.USER.value,
        is_verified=True,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A user with this email already exists",
        ) from exc
    await db.refresh(user)
    return user


@router.get("", response_model=list[UserResponse])
async def list_users(_admin: AdminUser, db: DbSession) -> list[User]:
    result = await db.execute(
        select(User)
        .where(User.is_deleted.is_(False))
        .order_by(User.created_at.desc())
    )
    return list(result.scalars().all())


@router.get("/me", response_model=UserResponse)
async def read_me(current_user: CurrentUser) -> User:
    return current_user


@router.delete("/me/private-collection", status_code=status.HTTP_200_OK)
async def delete_my_private_collection(current_user: CurrentUser, db: DbSession) -> dict:
    async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
        await require_active_user_for_mutation(db, current_user)
        deleted = delete_user_private_knowledge(current_user.id)
    return {
        "user_id": str(current_user.id),
        "private_collection_deleted": deleted,
        "public_collection_untouched": True,
    }


@router.delete("/me", response_model=UserResponse)
async def delete_me(current_user: CurrentUser, db: DbSession) -> User:
    async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
        await require_active_user_for_mutation(db, current_user)
        return await _soft_delete_user(db, current_user)


@router.delete("/{user_id}", response_model=UserResponse)
async def delete_user(
    user_id: uuid.UUID,
    current_user: CurrentUser,
    db: DbSession,
) -> User:
    if current_user.role != UserRole.ADMIN and current_user.id != user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to delete this user account.",
        )
    async with user_advisory_lock(user_id, exclusive=False, bind=db.get_bind()):
        if current_user.id == user_id:
            await require_active_user_for_mutation(db, current_user)
        result = await db.execute(
            select(User).where(User.id == user_id, User.is_deleted.is_(False))
        )
        target_user = result.scalar_one_or_none()
        if target_user is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            )
        if getattr(target_user, "status", "active") != "active":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="User account is currently quarantined",
            )
        return await _soft_delete_user(db, target_user)


@router.patch("/{user_id}/role", response_model=UserResponse)
async def update_user_role(
    user_id: uuid.UUID,
    payload: UserRoleUpdate,
    current_admin: AdminUser,
    db: DbSession,
) -> User:
    """Admin-only: promote or demote another user (FR-004 / AL-21).

    The target's existing tokens stop working on their next request, because
    `get_current_user` rejects tokens whose role claim no longer matches the database.
    """
    if user_id == current_admin.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Administrators cannot change their own role.",
        )
    result = await db.execute(
        select(User).where(User.id == user_id, User.is_deleted.is_(False))
    )
    target_user = result.scalar_one_or_none()
    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )
    target_user.role = payload.role.value
    await db.commit()
    await db.refresh(target_user)
    return target_user
