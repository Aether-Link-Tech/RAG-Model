"""User-scoped wipe orchestration service (AL-261).

Deletes all data owned by a single target user across PostgreSQL, ChromaDB, and
the local filesystem while leaving every other user's data and ClamAV quarantine
evidence untouched.
"""
from __future__ import annotations

import asyncio
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.db.locks import user_advisory_lock
from backend.app.db.session import AsyncSessionLocal
from backend.app.services import audit_log
from backend.app.services.document_images import image_folder, remove_image_files
from backend.app.services.document_previews import remove_preview_files
from backend.app.services.storage_paths import (
    remove_user_storage_dir,
    resolve_public_file_path,
)
from backend.app.services.vector_store import (
    delete_user_private_knowledge,
    delete_user_public_knowledge,
)


@dataclass(frozen=True)
class UserWipeResult:
    """Summary of a completed user-scoped wipe operation."""

    target_user_id: uuid.UUID
    correlation_id: str
    status: str
    documents_deleted: int
    collections_deleted: int
    conversations_deleted: int
    private_collection_deleted: bool
    public_vectors_deleted: int
    private_storage_deleted: bool
    public_files_deleted: int
    public_image_dirs_deleted: int
    is_retry: bool
    already_clean: bool


def _parse_user_uuid(value: uuid.UUID | str, *, field_name: str) -> uuid.UUID:
    if isinstance(value, uuid.UUID):
        return value
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field_name} must be a valid UUID.")
    try:
        return uuid.UUID(value.strip())
    except (ValueError, TypeError, AttributeError) as exc:
        raise ValueError(f"{field_name} must be a valid UUID.") from exc


@asynccontextmanager
async def _session_scope(db: AsyncSession | None) -> AsyncIterator[AsyncSession]:
    if db is not None:
        yield db
        return
    async with AsyncSessionLocal() as session:
        yield session


def _delete_user_filesystem_data(
    target_uuid: uuid.UUID,
    public_docs: list[tuple[uuid.UUID, str | None]],
) -> tuple[bool, int, int]:
    """Delete private storage, public document files, and public image dirs."""
    private_storage_deleted = remove_user_storage_dir(target_uuid)
    public_files_deleted = 0
    public_image_dirs_deleted = 0

    for doc_id, file_path in public_docs:
        if file_path:
            resolved_path = resolve_public_file_path(file_path, must_exist=False)
            try:
                resolved_path.unlink()
                public_files_deleted += 1
            except FileNotFoundError:
                pass

        img_folder = image_folder(target_uuid, doc_id, visibility="public")
        existed = img_folder.exists()
        remove_image_files(target_uuid, doc_id, visibility="public")
        remove_preview_files(target_uuid, doc_id, visibility="public")  # FR-091 / AL-376
        if existed and not img_folder.exists():
            public_image_dirs_deleted += 1

    return private_storage_deleted, public_files_deleted, public_image_dirs_deleted


async def wipe_user_data(
    target_user_id: uuid.UUID | str,
    *,
    actor_user_id: uuid.UUID | str | None = None,
    db: AsyncSession | None = None,
) -> UserWipeResult:
    """Quarantine a user, wipe all their DB/Chroma/filesystem data, then end the wipe.

    The user becomes 'active' again unless they were already quarantined for a security
    reason before the wipe; that quarantine stays until an admin lifts it (AL-263).
    """
    # 1. Validate target_user_id as uuid.UUID before touching DB, FS, or Chroma.
    target_uuid = _parse_user_uuid(target_user_id, field_name="target_user_id")
    actor_uuid = (
        _parse_user_uuid(actor_user_id, field_name="actor_user_id")
        if actor_user_id is not None
        else None
    )
    correlation_id = str(uuid.uuid4())
    actor_label = str(actor_uuid) if actor_uuid is not None else "system"

    # 2. Record USER_WIPE_STARTED (non-sensitive metadata only).
    await audit_log.record_security_event(
        event_type=audit_log.USER_WIPE_STARTED,
        user_id=target_uuid,
        filename=None,
        reason=(
            f"correlation_id={correlation_id} "
            f"target_user_id={target_uuid} "
            f"actor_user_id={actor_label}"
        ),
        ip_address=None,
    )

    phase = "begin_user_wipe"
    async with _session_scope(db) as session:
        async with user_advisory_lock(
            target_uuid, exclusive=True, bind=session.get_bind()
        ):
            try:
                # 3. Quarantine user and snapshot public (document_id, file_path).
                status_row = await session.execute(
                    text("SELECT status FROM public.users WHERE id = :uid"),
                    {"uid": target_uuid},
                )
                existing_status = status_row.scalar_one_or_none()
                is_retry = existing_status == "quarantined"

                begin_rows = (
                    await session.execute(
                        text(
                            "SELECT document_id, file_path "
                            "FROM public.begin_user_wipe(:uid)"
                        ),
                        {"uid": target_uuid},
                    )
                ).all()
                await session.commit()

                public_docs: list[tuple[uuid.UUID, str | None]] = [
                    (row[0], row[1]) for row in begin_rows
                ]
                public_doc_ids = [doc_id for doc_id, _ in public_docs]

                # 4. Delete Chroma private collection and user's public chunks.
                phase = "chroma_delete"
                private_collection_deleted = await asyncio.to_thread(
                    delete_user_private_knowledge, target_uuid
                )
                public_vectors_deleted = await asyncio.to_thread(
                    delete_user_public_knowledge,
                    target_uuid,
                    document_ids=public_doc_ids,
                )

                # 5. Delete filesystem data (private + legacy dir, public files, public image dirs).
                phase = "filesystem_delete"
                (
                    private_storage_deleted,
                    public_files_deleted,
                    public_image_dirs_deleted,
                ) = await asyncio.to_thread(
                    _delete_user_filesystem_data, target_uuid, public_docs
                )

                # 6. Transactionally delete user-owned DB records.
                phase = "db_delete"
                counts_row = (
                    await session.execute(
                        text(
                            "SELECT documents_deleted, collections_deleted, conversations_deleted "
                            "FROM public.delete_user_owned_records(:uid)"
                        ),
                        {"uid": target_uuid},
                    )
                ).one()
                await session.commit()

                documents_deleted = int(counts_row[0] or 0)
                collections_deleted = int(counts_row[1] or 0)
                conversations_deleted = int(counts_row[2] or 0)

                already_clean = (
                    documents_deleted == 0
                    and collections_deleted == 0
                    and conversations_deleted == 0
                    and not private_collection_deleted
                    and public_vectors_deleted == 0
                    and not private_storage_deleted
                    and public_files_deleted == 0
                    and public_image_dirs_deleted == 0
                )

                counts_summary = (
                    f"correlation_id={correlation_id} "
                    f"target_user_id={target_uuid} "
                    f"actor_user_id={actor_label} "
                    f"documents_deleted={documents_deleted} "
                    f"collections_deleted={collections_deleted} "
                    f"conversations_deleted={conversations_deleted} "
                    f"private_collection_deleted={private_collection_deleted} "
                    f"public_vectors_deleted={public_vectors_deleted} "
                    f"private_storage_deleted={private_storage_deleted} "
                    f"public_files_deleted={public_files_deleted} "
                    f"public_image_dirs_deleted={public_image_dirs_deleted} "
                    f"is_retry={is_retry} "
                    f"already_clean={already_clean}"
                )

                # 7. Record USER_WIPE_DATA_DELETED before reactivating the user.
                phase = "audit_data_deleted"
                await audit_log.record_security_event(
                    event_type=audit_log.USER_WIPE_DATA_DELETED,
                    user_id=target_uuid,
                    filename=None,
                    reason=counts_summary,
                    ip_address=None,
                    raise_on_error=True,
                )

                # 8 + 9. Atomically end the wipe and record USER_WIPE_COMPLETED in the same
                # PostgreSQL transaction so the user never becomes active without a durable
                # completion audit record. complete_user_wipe gives 'active' back only when the
                # wipe set the quarantine itself; a security quarantine (FR-074) stays until an
                # admin lifts it (AL-263). It returns the user's final status.
                phase = "complete_user_wipe"
                final_status = (
                    await session.execute(
                        text("SELECT public.complete_user_wipe(:uid)"),
                        {"uid": target_uuid},
                    )
                ).scalar_one()
                phase = "audit_completed"
                await audit_log.record_security_event(
                    event_type=audit_log.USER_WIPE_COMPLETED,
                    user_id=target_uuid,
                    filename=None,
                    reason=f"{counts_summary} status_after={final_status}",
                    ip_address=None,
                    raise_on_error=True,
                    session=session,
                    commit=False,
                )
                await session.commit()
            except Exception as exc:
                await session.rollback()
                await audit_log.record_security_event(
                    event_type=audit_log.USER_WIPE_FAILED,
                    user_id=target_uuid,
                    filename=None,
                    reason=(
                        f"correlation_id={correlation_id} "
                        f"target_user_id={target_uuid} "
                        f"actor_user_id={actor_label} "
                        f"phase={phase} "
                        f"error_type={type(exc).__name__}"
                    ),
                    ip_address=None,
                    raise_on_error=False,
                )
                raise

    return UserWipeResult(
        target_user_id=target_uuid,
        correlation_id=correlation_id,
        status=final_status,
        documents_deleted=documents_deleted,
        collections_deleted=collections_deleted,
        conversations_deleted=conversations_deleted,
        private_collection_deleted=private_collection_deleted,
        public_vectors_deleted=public_vectors_deleted,
        private_storage_deleted=private_storage_deleted,
        public_files_deleted=public_files_deleted,
        public_image_dirs_deleted=public_image_dirs_deleted,
        is_retry=is_retry,
        already_clean=already_clean,
    )
