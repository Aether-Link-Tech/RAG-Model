"""documents: 'queued' status and processing_deadline (FR-087 / AL-358)

New uploads wait as 'queued' until one of the owner's processing slots is free (at most
MAX_PROCESSING_PER_USER at once). processing_deadline is set when processing starts: the
size-based time limit plus a grace period. A document still 'processing' after it is stuck
and is marked failed, so the owner can retry it. 'pending' stays allowed for older rows.

The table-level grants to rag_app and the row-level policies on documents already cover
the new column.

Revision ID: a3c58e1f7b92
Revises: f2a8c41d9b37
Create Date: 2026-12-12 02:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "a3c58e1f7b92"
down_revision: Union[str, Sequence[str], None] = "f2a8c41d9b37"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

STATUSES_BEFORE = "status IN ('pending', 'processing', 'indexed', 'failed')"
STATUSES_AFTER = "status IN ('pending', 'queued', 'processing', 'indexed', 'failed')"


def upgrade() -> None:
    op.drop_constraint("check_document_status", "documents", type_="check")
    op.create_check_constraint("check_document_status", "documents", STATUSES_AFTER)
    op.add_column(
        "documents",
        sa.Column("processing_deadline", sa.DateTime(timezone=True), nullable=True),
    )
    # Documents already processing get the longest deadline (30-minute limit + 2-minute grace),
    # so one that is stuck cannot hold a processing slot forever.
    op.execute(
        "UPDATE documents SET processing_deadline = now() + interval '32 minutes' "
        "WHERE status = 'processing'"
    )


def downgrade() -> None:
    op.drop_column("documents", "processing_deadline")
    op.execute("UPDATE documents SET status = 'pending' WHERE status = 'queued'")
    op.drop_constraint("check_document_status", "documents", type_="check")
    op.create_check_constraint("check_document_status", "documents", STATUSES_BEFORE)
