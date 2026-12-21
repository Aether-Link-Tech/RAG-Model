"""add users.firebase_uid and make users.hashed_password nullable

Phase 1 foundation for Firebase Authentication:
- Adds nullable users.firebase_uid (VARCHAR(255)) with unique index ix_users_firebase_uid.
  PostgreSQL treats NULL values as distinct in unique indexes, so multiple existing
  password-based users can have NULL firebase_uid while non-null UIDs stay unique.
- Makes users.hashed_password nullable without dropping the column or altering existing rows.
- Downgrade fails fast if any user row has hashed_password IS NULL rather than fabricating
  hashes or deleting user records.

Revision ID: c4d8e2f1a903
Revises: b7e4c9a2f105
Create Date: 2026-12-15 22:20:00.000000
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c4d8e2f1a903"
down_revision: Union[str, Sequence[str], None] = "b7e4c9a2f105"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("firebase_uid", sa.String(length=255), nullable=True),
    )
    op.create_index("ix_users_firebase_uid", "users", ["firebase_uid"], unique=True)
    op.alter_column(
        "users",
        "hashed_password",
        existing_type=sa.String(length=255),
        nullable=True,
    )


def downgrade() -> None:
    conn = op.get_bind()
    null_password_count = conn.execute(
        sa.text("SELECT count(*) FROM users WHERE hashed_password IS NULL")
    ).scalar_one()
    if null_password_count > 0:
        raise RuntimeError(
            f"Cannot safely downgrade migration {revision}: found {null_password_count} "
            "user row(s) with NULL hashed_password. Explicitly remove or backfill "
            "passwordless user rows before restoring NOT NULL on users.hashed_password."
        )

    op.alter_column(
        "users",
        "hashed_password",
        existing_type=sa.String(length=255),
        nullable=False,
    )
    op.drop_index("ix_users_firebase_uid", table_name="users")
    op.drop_column("users", "firebase_uid")
