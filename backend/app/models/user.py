import uuid
from datetime import datetime
from typing import TYPE_CHECKING
from sqlalchemy import BigInteger, String, Boolean, DateTime, CheckConstraint, Integer, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship, validates
from backend.app.core.crypto import normalize_email
from backend.app.core.roles import UserRole
from backend.app.db.base import Base

if TYPE_CHECKING:
    from backend.app.models.document import Document

class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4
    )
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    firebase_uid: Mapped[str | None] = mapped_column(
        String(255),
        unique=True,
        index=True,
        nullable=True,
    )
    hashed_password: Mapped[str | None] = mapped_column(
        String(255),
        nullable=True,
    )
    full_name: Mapped[str | None] = mapped_column(
        String(255),
        nullable=True
    )
    # FR-001: self-registered accounts stay pending until the email is verified.
    is_verified: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default="false",
        nullable=False
    )
    role: Mapped[str] = mapped_column(
        String(20),
        default=UserRole.USER.value,
        nullable=False
    )
    status: Mapped[str] = mapped_column(
        String(20),
        default="active",
        server_default="active",
        nullable=False,
    )
    wipe_epoch: Mapped[int] = mapped_column(
        Integer,
        default=0,
        server_default="0",
        nullable=False,
    )
    # FR-073 / AL-263: True only while a wipe holds the quarantine it set itself, so the
    # wipe gives 'active' back afterwards but never lifts a security quarantine.
    wipe_in_progress: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        server_default="false",
        nullable=False,
    )
    # FR-085 / AL-351: storage limit an admin set for this user; None = MAX_USER_STORAGE_BYTES.
    storage_limit_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False
    )
    is_deleted: Mapped[bool] = mapped_column(
        Boolean,
        default=False,
        nullable=False
    )

    # Relationships
    documents: Mapped[list["Document"]] = relationship(
        "Document",
        back_populates="owner",
        cascade="all, delete-orphan"
    )

    __table_args__ = (
        CheckConstraint("role IN ('admin', 'user')", name="check_user_role"),
        CheckConstraint("status IN ('active', 'quarantined')", name="check_user_status"),
    )

    @validates("email")
    def _normalise_email(self, _key: str, value: str) -> str:
        return normalize_email(value)

    @property
    def account_status(self) -> str:
        return "active" if self.is_verified else "pending_verification"

    @property
    def is_admin(self) -> bool:
        return self.role == UserRole.ADMIN

    def __repr__(self) -> str:
        return f"<User id={self.id} role={self.role}>"
