"""documents: safe preview copy (FR-091 / AL-376)

The parser sandbox now also builds a safe preview copy of every document (scripts, actions,
attachments and metadata removed). It is stored next to the original only after the file
passed the malware scan and the sandbox parse; the document viewer serves the preview,
never the original.

- preview_path: where the preview copy is stored (NULL until built).
- preview_mime_type: what the preview is (application/pdf, image/png, image/jpeg or
  text/plain; charset=utf-8).

The table-level grants to rag_app and the row-level policies on documents already cover
the new columns.

Revision ID: e8b4c2d6f1a7
Revises: d5e1a7c3b9f2
Create Date: 2026-12-20 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "e8b4c2d6f1a7"
down_revision: Union[str, Sequence[str], None] = "d5e1a7c3b9f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("documents", sa.Column("preview_path", sa.String(length=1024), nullable=True))
    op.add_column("documents", sa.Column("preview_mime_type", sa.String(length=100), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "preview_mime_type")
    op.drop_column("documents", "preview_path")
