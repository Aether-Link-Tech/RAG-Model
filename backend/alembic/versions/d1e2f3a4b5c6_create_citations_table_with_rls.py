"""Create citations table with PostgreSQL FORCE RLS (FR-043 / AL-315).

Revision ID: d1e2f3a4b5c6
Revises: cff4ae890625
Create Date: 2026-12-07 07:20:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from backend.app.db.rls_policies import drop_owner_rls_sql, owner_rls_sql

# revision identifiers, used by Alembic.
revision: str = "d1e2f3a4b5c6"
down_revision: Union[str, Sequence[str], None] = "cff4ae890625"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_unique_constraint("uq_messages_id_user", "messages", ["id", "user_id"])

    op.create_table(
        "citations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column("message_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("marker", sa.Integer(), nullable=False),
        sa.Column(
            "document_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("documents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("chunk_id", sa.String(length=128), nullable=True),
        sa.Column("page", sa.Integer(), nullable=True),
        sa.Column("section", sa.String(length=255), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["message_id", "user_id"],
            ["messages.id", "messages.user_id"],
            ondelete="CASCADE",
            name="fk_citations_message_owner",
        ),
        sa.CheckConstraint("marker >= 1", name="check_citation_marker_positive"),
        sa.UniqueConstraint("message_id", "marker", name="uq_citations_message_marker"),
    )
    op.create_index("ix_citations_user_id", "citations", ["user_id"])
    op.create_index("ix_citations_document_id", "citations", ["document_id"])
    op.create_index("ix_citations_message_id", "citations", ["message_id"])

    for statement in owner_rls_sql("citations"):
        op.execute(statement)


def downgrade() -> None:
    for statement in drop_owner_rls_sql("citations"):
        op.execute(statement)

    op.drop_index("ix_citations_message_id", table_name="citations")
    op.drop_index("ix_citations_document_id", table_name="citations")
    op.drop_index("ix_citations_user_id", table_name="citations")
    op.drop_table("citations")
    op.drop_constraint("uq_messages_id_user", "messages", type_="unique")
