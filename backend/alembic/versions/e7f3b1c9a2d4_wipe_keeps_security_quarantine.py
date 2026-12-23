"""Wipe keeps a security quarantine in place (FR-073 / AL-263)

A wipe quarantines the user while it runs and used to set them back to 'active' at
the end, even when an admin or the automatic trigger (FR-074) had quarantined them
for a security reason before the wipe. That silently lifted the quarantine.

`users.wipe_in_progress` remembers that the quarantine was set by the wipe itself:
- begin_user_wipe sets it when it moves an active user to 'quarantined';
- complete_user_wipe restores 'active' only when it is set, clears it, and now returns
  the user's final status so the API can report it.
A security quarantine stays until an admin lifts it (POST /admin/users/{id}/unquarantine).

Revision ID: e7f3b1c9a2d4
Revises: e8b4c2d6f1a7
Create Date: 2026-12-21 01:00:00
"""
from typing import Sequence, Union

from alembic import op


revision: str = "e7f3b1c9a2d4"
down_revision: Union[str, Sequence[str], None] = "e8b4c2d6f1a7"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


_BEGIN_USER_WIPE = """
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
           wipe_epoch = wipe_epoch + 1{extra_set}
     WHERE id = p_target_user_id
       AND status <> 'quarantined';

    RETURN QUERY
    SELECT d.id, d.file_path
      FROM public.documents d
     WHERE d.user_id = p_target_user_id
       AND d.visibility = 'public';
END;
$$;
"""


def upgrade() -> None:
    op.execute(
        "ALTER TABLE public.users "
        "ADD COLUMN wipe_in_progress BOOLEAN NOT NULL DEFAULT false;"
    )

    # Only a quarantine the wipe sets itself is marked; an existing quarantine is left as is.
    op.execute(_BEGIN_USER_WIPE.replace("{extra_set}", ",\n           wipe_in_progress = true"))

    # The return type changes (void -> varchar), so the function is dropped and recreated.
    op.execute("DROP FUNCTION IF EXISTS public.complete_user_wipe(uuid)")
    op.execute("""
    CREATE FUNCTION public.complete_user_wipe(
        p_target_user_id uuid
    )
    RETURNS varchar
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    DECLARE
        v_status varchar;
    BEGIN
        UPDATE public.users
           SET status = CASE WHEN wipe_in_progress THEN 'active' ELSE status END,
               wipe_in_progress = false
         WHERE id = p_target_user_id
        RETURNING status INTO v_status;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'user not found' USING ERRCODE = 'P0002';
        END IF;
        RETURN v_status;
    END;
    $$;
    """)
    op.execute("REVOKE ALL ON FUNCTION public.complete_user_wipe(uuid) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION public.complete_user_wipe(uuid) TO rag_app")


def downgrade() -> None:
    op.execute("DROP FUNCTION IF EXISTS public.complete_user_wipe(uuid)")
    op.execute("""
    CREATE FUNCTION public.complete_user_wipe(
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
    op.execute("REVOKE ALL ON FUNCTION public.complete_user_wipe(uuid) FROM PUBLIC")
    op.execute("GRANT EXECUTE ON FUNCTION public.complete_user_wipe(uuid) TO rag_app")

    op.execute(_BEGIN_USER_WIPE.replace("{extra_set}", ""))
    op.execute("ALTER TABLE public.users DROP COLUMN IF EXISTS wipe_in_progress;")
