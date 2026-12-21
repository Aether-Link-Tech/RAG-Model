"""documents: staged upload pipeline statuses (FR-091 / AL-373)

Uploads are now kept in a staging folder until the background worker has scanned them with
ClamAV and parsed them in the sandbox; only then is the file moved to permanent storage.

- 'scanning': the worker is running the malware scan (holds a processing slot, like
  'processing').
- 'rejected': malware was found; the file is in quarantine. Never retried.
- staged_at: when the file entered staging (NULL once it is in permanent storage). Used to
  clean up staged files of failed documents after a retention period.

The table-level grants to rag_app and the row-level policies on documents already cover
the new column and values.

Revision ID: d5e1a7c3b9f2
Revises: c4d8e2f1a903
Create Date: 2026-12-18 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "d5e1a7c3b9f2"
down_revision: Union[str, Sequence[str], None] = "c4d8e2f1a903"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

STATUSES_BEFORE = "status IN ('pending', 'queued', 'processing', 'indexed', 'failed')"
STATUSES_AFTER = (
    "status IN ('pending', 'queued', 'scanning', 'processing', 'indexed', 'failed', 'rejected')"
)


def upgrade() -> None:
    op.drop_constraint("check_document_status", "documents", type_="check")
    op.create_check_constraint("check_document_status", "documents", STATUSES_AFTER)
    op.add_column("documents", sa.Column("staged_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("documents", "staged_at")
    op.execute("UPDATE documents SET status = 'failed' WHERE status IN ('scanning', 'rejected')")
    op.drop_constraint("check_document_status", "documents", type_="check")
    op.create_check_constraint("check_document_status", "documents", STATUSES_BEFORE)
