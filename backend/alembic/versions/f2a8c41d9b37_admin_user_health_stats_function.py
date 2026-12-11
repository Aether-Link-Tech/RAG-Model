"""admin_user_health_stats SECURITY DEFINER function (FR-076 / AL-272)

Admins must see how many documents and how much storage every user has, but the
documents RLS policy (correctly) hides other users' private documents from them.
This function runs as its owner to count across all rows, and returns only
per-user numbers: no titles, file names or contents ever leave it. It refuses
to run unless the calling transaction is bound to an admin (app.user_role).

Revision ID: f2a8c41d9b37
Revises: d1e2f3a4b5c6
Create Date: 2026-12-10 03:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "f2a8c41d9b37"
down_revision: Union[str, Sequence[str], None] = "d1e2f3a4b5c6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("""
    CREATE OR REPLACE FUNCTION public.admin_user_health_stats(
        p_user_ids uuid[]
    )
    RETURNS TABLE(
        user_id uuid,
        document_count bigint,
        storage_bytes bigint,
        last_activity timestamptz
    )
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
        IF COALESCE(NULLIF(current_setting('app.user_role', true), ''), '') <> 'admin' THEN
            RAISE EXCEPTION 'admin role required' USING ERRCODE = '42501';
        END IF;

        RETURN QUERY
        SELECT u.id,
               COALESCE(d.document_count, 0)::bigint,
               COALESCE(d.storage_bytes, 0)::bigint,
               GREATEST(d.last_document_at, c.last_conversation_at)
          FROM public.users u
          LEFT JOIN (
                SELECT doc.user_id,
                       count(*) AS document_count,
                       sum(doc.file_size) AS storage_bytes,
                       max(COALESCE(doc.updated_at, doc.created_at)) AS last_document_at
                  FROM public.documents doc
                 WHERE doc.user_id = ANY(p_user_ids)
                 GROUP BY doc.user_id
          ) d ON d.user_id = u.id
          LEFT JOIN (
                SELECT conv.user_id,
                       max(COALESCE(conv.updated_at, conv.created_at)) AS last_conversation_at
                  FROM public.conversations conv
                 WHERE conv.user_id = ANY(p_user_ids)
                 GROUP BY conv.user_id
          ) c ON c.user_id = u.id
         WHERE u.id = ANY(p_user_ids);
    END;
    $$;
    """)
    op.execute("REVOKE ALL ON FUNCTION public.admin_user_health_stats(uuid[]) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION public.admin_user_health_stats(uuid[]) TO rag_app")


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS public.admin_user_health_stats(uuid[])")
