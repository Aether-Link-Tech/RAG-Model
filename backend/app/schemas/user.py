import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.app.core.roles import UserRole


class UserResponse(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str | None = None
    role: UserRole
    is_verified: bool
    created_at: datetime
    is_deleted: bool
    # FR-074: "quarantined" accounts are locked until an admin lifts the quarantine.
    status: Literal["active", "quarantined"] = "active"

    model_config = ConfigDict(from_attributes=True)


class UserRoleUpdate(BaseModel):
    role: UserRole


class RoleResponse(BaseModel):
    id: int
    name: str
    description: str | None = None

    model_config = ConfigDict(from_attributes=True)


class UserWipeRequest(BaseModel):
    """Explicit confirmation required to trigger a user-scoped wipe (AL-262)."""

    confirm: Literal[True]

    @field_validator("confirm", mode="before")
    @classmethod
    def _require_strict_true(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Confirmation must be boolean true.")
        return value


class UserWipeResponse(BaseModel):
    """Summary of a completed user-scoped wipe operation (AL-261 / AL-262)."""

    target_user_id: uuid.UUID
    correlation_id: str
    status: str
    documents_deleted: int
    collections_deleted: int
    conversations_deleted: int
    private_collection_deleted: bool
    public_vectors_deleted: int
    private_storage_deleted: bool
    public_files_deleted: int
    public_image_dirs_deleted: int
    is_retry: bool
    already_clean: bool

    model_config = ConfigDict(from_attributes=True)


class UserHealthItem(BaseModel):
    """One row of the admin user health dashboard (FR-076 / AL-272)."""

    id: uuid.UUID
    email: str
    full_name: str | None = None
    role: UserRole
    status: Literal["active", "quarantined"]
    quarantined: bool
    document_count: int
    storage_bytes: int
    # FR-085 / AL-351: the storage limit that applies to this user (0 = no limit), and whether
    # it is the default or one an admin set for them.
    storage_limit_bytes: int
    storage_limit_is_default: bool
    # Latest document or chat activity; null when the user has done neither yet.
    last_activity: datetime | None = None


class UserHealthPage(BaseModel):
    """A page of GET /api/v1/admin/users/health, newest accounts first."""

    items: list[UserHealthItem]
    total: int
    limit: int
    offset: int


# Admins may set 1 MB .. 1 TB per user; null puts the user back on the default limit.
STORAGE_LIMIT_MIN_BYTES = 1024 * 1024
STORAGE_LIMIT_MAX_BYTES = 1024 * 1024 * 1024 * 1024


class UserStorageLimitUpdate(BaseModel):
    """Body of PUT /admin/users/{id}/storage-limit (FR-085 / AL-351)."""

    storage_limit_bytes: int | None = Field(
        default=None, ge=STORAGE_LIMIT_MIN_BYTES, le=STORAGE_LIMIT_MAX_BYTES
    )


class UserStorageLimitResponse(BaseModel):
    """A user's storage limit after an admin changed it (FR-085 / AL-351)."""

    user_id: uuid.UUID
    storage_limit_bytes: int
    storage_limit_is_default: bool
    storage_used_bytes: int
