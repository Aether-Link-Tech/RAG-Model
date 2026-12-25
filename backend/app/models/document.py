import uuid
from datetime import datetime
from typing import Optional, TYPE_CHECKING
from sqlalchemy import Boolean, String, Integer, Text, DateTime, ForeignKey, ForeignKeyConstraint, CheckConstraint, Index, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from backend.app.db.base import Base

if TYPE_CHECKING:
    from backend.app.models.user import User

class Document(Base):
    __tablename__ = "documents"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True
    )
    filename: Mapped[str] = mapped_column(
        String(255),
        nullable=False
    )
    file_path: Mapped[str] = mapped_column(
        String(1024),
        nullable=False
    )
    mime_type: Mapped[str] = mapped_column(
        String(100),
        nullable=False
    )
    file_size: Mapped[int] = mapped_column(
        Integer,
        nullable=False
    )
    # SHA-256 hash: 64-char hex digest; scoped uniqueness enforced via partial unique indexes
    file_hash: Mapped[str] = mapped_column(
        String(64),
        index=True,
        nullable=False
    )
    # FR-087: 'queued' waits for one of the owner's processing slots ('pending' is the
    # older name, kept for existing rows).
    status: Mapped[str] = mapped_column(
        String(30),
        default="queued",
        nullable=False
    )
    visibility: Mapped[str] = mapped_column(
        String(20),
        default="private",
        server_default="private",
        nullable=False
    )
    # Public landing page: an admin marks a public document as usable by guests (not signed in).
    showcase: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default=text("false"),
        nullable=False
    )
    # FR-012: NULL means "Uncategorized". The composite FK below guarantees the
    # collection belongs to the document's owner.
    collection_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        nullable=True,
        index=True
    )
    error_message: Mapped[Optional[str]] = mapped_column(
        Text,
        nullable=True
    )
    # FR-087: when processing started, plus its size-based time limit and a grace period.
    # A document still 'processing' after it is stuck and becomes 'failed' (retryable).
    processing_deadline: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True
    )
    # FR-091: when the file entered staging; NULL once it is verified and in permanent storage.
    staged_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        nullable=True
    )
    # FR-091 / AL-376: safe preview copy built in the sandbox; the viewer serves this, never
    # the original. NULL until the document has been processed with the preview step.
    preview_path: Mapped[Optional[str]] = mapped_column(
        String(1024),
        nullable=True
    )
    preview_mime_type: Mapped[Optional[str]] = mapped_column(
        String(100),
        nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False
    )
    updated_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True),
        onupdate=func.now(),
        nullable=True
    )

    # Relationships
    owner: Mapped["User"] = relationship(
        "User",
        back_populates="documents"
    )

    __table_args__ = (
        ForeignKeyConstraint(
            ["collection_id", "user_id"],
            ["collections.id", "collections.user_id"],
            name="fk_documents_collection_owner",
            ondelete="SET NULL (collection_id)",
        ),
        CheckConstraint(
            "status IN ('pending', 'queued', 'scanning', 'processing', 'indexed', 'failed', 'rejected')",
            name="check_document_status"
        ),
        CheckConstraint(
            "visibility IN ('private', 'public')",
            name="check_document_visibility"
        ),
        Index(
            "uq_documents_private_user_hash",
            "user_id",
            "file_hash",
            unique=True,
            postgresql_where=text("visibility = 'private'"),
        ),
        Index(
            "uq_documents_public_hash",
            "file_hash",
            unique=True,
            postgresql_where=text("visibility = 'public'"),
        ),
    )

    @property
    def has_preview(self) -> bool:
        """A safe preview copy exists and the document is indexed (FR-091 / AL-376)."""
        return bool(self.preview_path) and self.status == "indexed"

    def __repr__(self) -> str:
        return f"<Document id={self.id} filename={self.filename} hash={self.file_hash[:8]} status={self.status}>"
