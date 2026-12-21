"""Per-user storage limit set by an admin (FR-085 / AL-351)

`users.storage_limit_bytes` holds an admin-chosen storage limit for one user. NULL means
"use the default" (MAX_USER_STORAGE_BYTES, 1 GB). Only a positive number can be stored.

Revision ID: a6c2e9f4b8d1
Revises: d5e1a7c3b9f2
Create Date: 2026-12-22 00:00:00
"""
from typing import Sequence, Union

from alembic import op


revision: str = "a6c2e9f4b8d1"
down_revision: Union[str, Sequence[str], None] = "d5e1a7c3b9f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # The table's existing GRANTs and RLS policies cover the new column; nothing else to add.
    op.execute("ALTER TABLE public.users ADD COLUMN storage_limit_bytes BIGINT NULL")
    op.execute(
        "ALTER TABLE public.users ADD CONSTRAINT ck_users_storage_limit_positive "
        "CHECK (storage_limit_bytes IS NULL OR storage_limit_bytes > 0)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE public.users DROP CONSTRAINT IF EXISTS ck_users_storage_limit_positive")
    op.execute("ALTER TABLE public.users DROP COLUMN IF EXISTS storage_limit_bytes")
