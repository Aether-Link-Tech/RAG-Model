import uuid
from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

Visibility = Literal["private", "public"]


class DocumentBase(BaseModel):
    filename: str = Field(..., max_length=255)
    mime_type: str = Field(..., max_length=100)
    file_size: int = Field(..., gt=0)


class DocumentCreate(DocumentBase):
    user_id: uuid.UUID
    file_path: str
    file_hash: str = Field(..., min_length=64, max_length=64, description="64-char SHA-256 hexadecimal hash")
    visibility: Visibility = "private"


class DocumentResponse(DocumentBase):
    id: uuid.UUID
    # Only populated for the caller's own documents; None for other users' public
    # documents so the uploader's identity is never revealed (FR-006).
    user_id: Optional[uuid.UUID] = None
    is_owner: bool = False
    file_hash: str
    status: str
    visibility: Visibility
    # Landing page: an admin made this public document available to guests.
    showcase: bool = False
    # FR-012: None means "Uncategorized". Only shown for the caller's own documents.
    collection_id: Optional[uuid.UUID] = None
    error_message: Optional[str] = None
    # FR-091 / AL-376: a safe preview copy exists and the document is indexed. The viewer
    # (AL-386) serves only that copy, never the original file.
    has_preview: bool = False
    created_at: datetime
    updated_at: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class PublishResponse(DocumentResponse):
    """Response of POST /documents/{id}/publish (AL-185): the new public document."""

    # Set when the publish succeeded but a non-critical cleanup step did not.
    warning: Optional[str] = None


class UploadCheckFile(BaseModel):
    """One file the user has chosen but not sent yet (FR-087)."""

    name: str = Field(..., max_length=1024)
    size: int = Field(..., ge=0)


class UploadCheckRequest(BaseModel):
    """POST /documents/upload-check: the files of a planned batch. Empty = only the limits."""

    files: list[UploadCheckFile] = Field(default_factory=list, max_length=1000)


class UploadCheckFileResult(BaseModel):
    name: str
    size: int
    ok: bool
    # Why this file would be refused (type, size, empty); the other files can still upload.
    reason: Optional[str] = None


class UploadCheckResponse(BaseModel):
    """The user's upload limits and what is left, plus a verdict for every planned file."""

    max_files_per_batch: int
    max_file_size: int
    storage_limit: int  # 0 = no storage limit
    storage_used: int
    storage_left: Optional[int] = None  # None when there is no storage limit
    uploads_left: Optional[int] = None  # files left in the current rate window; None = no limit
    upload_bytes_left: Optional[int] = None
    files: list[UploadCheckFileResult]
