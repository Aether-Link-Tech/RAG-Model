"""user_wipe SECURITY DEFINER functions (AL-261)

Revision ID: cff4ae890625
Revises: 7a8b9c0d1e2f
Create Date: 2026-11-30 00:47:33.899921

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'cff4ae890625'
down_revision: Union[str, Sequence[str], None] = '7a8b9c0d1e2f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE public.users ADD COLUMN wipe_epoch INTEGER NOT NULL DEFAULT 0;"
    )

    op.execute("""
    CREATE OR REPLACE FUNCTION public.begin_user_wipe(
        p_target_user_id uuid
    )
    RETURNS TABLE(document_id uuid, file_path varchar)
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
        PERFORM 1
          FROM public.users
         WHERE id = p_target_user_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'user not found' USING ERRCODE = 'P0002';
        END IF;

        UPDATE public.users
           SET status = 'quarantined',
               wipe_epoch = wipe_epoch + 1
         WHERE id = p_target_user_id
           AND status <> 'quarantined';

        RETURN QUERY
        SELECT d.id, d.file_path
          FROM public.documents d
         WHERE d.user_id = p_target_user_id
           AND d.visibility = 'public';
    END;
    $$;
    """)
    op.execute(
        "REVOKE ALL ON FUNCTION public.begin_user_wipe(uuid) FROM PUBLIC"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION public.begin_user_wipe(uuid) TO rag_app"
    )

    op.execute("""
    CREATE OR REPLACE FUNCTION public.delete_user_owned_records(
        p_target_user_id uuid
    )
    RETURNS TABLE(
        documents_deleted integer,
        collections_deleted integer,
        conversations_deleted integer
    )
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    DECLARE
        v_documents_deleted     integer := 0;
        v_collections_deleted   integer := 0;
        v_conversations_deleted integer := 0;
    BEGIN
        PERFORM 1
          FROM public.users
         WHERE id = p_target_user_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'user not found' USING ERRCODE = 'P0002';
        END IF;

        DELETE FROM public.documents
         WHERE user_id = p_target_user_id;
        GET DIAGNOSTICS v_documents_deleted = ROW_COUNT;

        DELETE FROM public.collections
         WHERE user_id = p_target_user_id;
        GET DIAGNOSTICS v_collections_deleted = ROW_COUNT;

        DELETE FROM public.conversations
         WHERE user_id = p_target_user_id;
        GET DIAGNOSTICS v_conversations_deleted = ROW_COUNT;

        RETURN QUERY
        SELECT v_documents_deleted, v_collections_deleted, v_conversations_deleted;
    END;
    $$;
    """)
    op.execute(
        "REVOKE ALL ON FUNCTION public.delete_user_owned_records(uuid) FROM PUBLIC"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION public.delete_user_owned_records(uuid) TO rag_app"
    )

    op.execute("""
    CREATE OR REPLACE FUNCTION public.complete_user_wipe(
        p_target_user_id uuid
    )
    RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
        PERFORM 1
          FROM public.users
         WHERE id = p_target_user_id
         FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'user not found' USING ERRCODE = 'P0002';
        END IF;

        UPDATE public.users
           SET status = 'active'
         WHERE id = p_target_user_id
           AND status <> 'active';
    END;
    $$;
    """)
    op.execute(
        "REVOKE ALL ON FUNCTION public.complete_user_wipe(uuid) FROM PUBLIC"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION public.complete_user_wipe(uuid) TO rag_app"
    )


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS public.complete_user_wipe(uuid)")
    op.execute("DROP FUNCTION IF EXISTS public.delete_user_owned_records(uuid)")
    op.execute("DROP FUNCTION IF EXISTS public.begin_user_wipe(uuid)")
    op.execute("ALTER TABLE public.users DROP COLUMN IF EXISTS wipe_epoch;")
