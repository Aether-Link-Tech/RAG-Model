"""store users.email and users.full_name as plaintext and drop users.email_hash

Schema-only forward migration for the development-stage reset workflow:
- Fails fast if encrypted (`v1:%`) user rows still exist so an unreset database
  never silently retains ciphertext in plaintext columns.
- Restores users.email and users.full_name to VARCHAR(255).
- Restores UNIQUE index ix_users_email on users(email).
- Drops ix_users_email_hash and users.email_hash.
- Leaves users.hashed_password and security_audit_log.ip_address untouched.

Revision ID: b7e4c9a2f105
Revises: a3c58e1f7b92
Create Date: 2026-12-15 18:05:00.000000
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "b7e4c9a2f105"
down_revision: Union[str, Sequence[str], None] = "a3c58e1f7b92"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    conn = op.get_bind()
    encrypted_count = conn.execute(
        sa.text(
            "SELECT count(*) FROM users "
            "WHERE email LIKE 'v1:%' OR full_name LIKE 'v1:%'"
        )
    ).scalar_one()
    if encrypted_count > 0:
        raise RuntimeError(
            f"Found {encrypted_count} user row(s) with encrypted ('v1:') email or full_name. "
            "Reset the development database before running this forward-only schema migration."
        )

    op.alter_column(
        "users",
        "email",
        existing_type=sa.Text(),
        type_=sa.String(length=255),
        existing_nullable=False,
    )
    op.alter_column(
        "users",
        "full_name",
        existing_type=sa.Text(),
        type_=sa.String(length=255),
        existing_nullable=True,
    )
    op.create_index("ix_users_email", "users", ["email"], unique=True)
    op.drop_index("ix_users_email_hash", table_name="users")
    op.drop_column("users", "email_hash")


def downgrade() -> None:
    raise NotImplementedError(
        "Forward-only migration: reset the development database or restore from backup to roll back."
    )
