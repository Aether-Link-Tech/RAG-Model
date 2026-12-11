import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from backend.app.core.roles import UserRole


class UserCreate(BaseModel):
    """Admin-created account (POST /users). Self-registration uses /auth/register."""

    email: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=8, max_length=128)
    full_name: str | None = Field(default=None, max_length=255)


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
    # Latest document or chat activity; null when the user has done neither yet.
    last_activity: datetime | None = None


class UserHealthPage(BaseModel):
    """A page of GET /api/v1/admin/users/health, newest accounts first."""

    items: list[UserHealthItem]
    total: int
    limit: int
    offset: int
