import asyncio
import logging
import uuid

from backend.app.core.celery_app import celery_app
from backend.app.core.config import settings
from backend.app.db.locks import user_advisory_lock
from backend.app.db.rls import clear_rls_context, configure_rls_context
from backend.app.models.document import Document
from backend.app.services import audit_log, quarantine
from backend.app.services.clamav import (
    ClamAVUnavailableError,
    InfectedFileError,
    scan_and_quarantine,
)
from backend.app.services.document_state import DocumentDeletedError
from backend.app.services.document_ingest import (
    UserQuarantinedError,
    document_error_message,
    index_document,
    is_user_active_for_indexing,
)
from backend.app.services.document_images import remove_image_files
from backend.app.services.document_previews import remove_preview_files
from backend.app.services.embedding import EmbeddingError
from backend.app.services.near_duplicate import NearDuplicateError
from backend.app.services.processing_queue import claim_processing_slot, time_limit_message
from backend.app.services.storage_paths import is_staged_path, resolve_document_file_path
from backend.app.services.vector_store import delete_document_chunks
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import NullPool

logger = logging.getLogger(__name__)

worker_engine = create_async_engine(
    settings.app_database_url,
    echo=settings.DEBUG,
    future=True,
    poolclass=NullPool,
)
WorkerSessionLocal = async_sessionmaker(
    bind=worker_engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


class ProcessingTimeLimitExceeded(Exception):
    """The document took longer than its size-based time limit (FR-087)."""


async def _index_within_time_limit(db: AsyncSession, document: Document, limit: int) -> None:
    """Index `document`, cancelling the work after `limit` seconds.

    On cancel the indexer marks the document failed and stops the parser sandbox. Only this
    time limit becomes ProcessingTimeLimitExceeded; other timeouts keep their own handling.
    """
    timeout = asyncio.timeout(limit)
    try:
        async with timeout:
            await index_document(db, document)
    except TimeoutError:
        if timeout.expired():
            raise ProcessingTimeLimitExceeded() from None
        raise


class ScanUnavailableError(ConnectionError):
    """ClamAV could not scan a staged upload; Celery retries the job (FR-091)."""


REJECTED_MESSAGE = "Malware was detected. The file was quarantined and will not be indexed."
SCAN_UNAVAILABLE_MESSAGE = "Malware scanning is temporarily unavailable. Please retry."


async def _scan_staged_file(db: AsyncSession, document: Document) -> bool:
    """FR-091: scan a staged upload with ClamAV. Returns True when the file is clean.

    Infected: the file goes to quarantine, the document becomes 'rejected', the event is
    audit-logged and the owner is quarantined (FR-074). ClamAV down: the document goes back to
    'queued' (freeing its slot) and ScanUnavailableError makes Celery retry later.
    """
    owner_id = document.user_id
    visibility = "public" if document.visibility == "public" else "private"
    path = resolve_document_file_path(
        owner_id, document.file_path, visibility=visibility, must_exist=True
    )
    try:
        await asyncio.to_thread(
            scan_and_quarantine, str(path), owner_id, document.id, visibility=visibility
        )
    except InfectedFileError as exc:
        document.status = "rejected"
        document.error_message = REJECTED_MESSAGE
        await db.commit()
        logger.warning(
            "Quarantined infected upload: user_id=%s document=%s signature=%s",
            owner_id,
            document.id,
            exc.signature,
        )
        await audit_log.record_security_event(
            event_type=audit_log.UPLOAD_REJECTED,
            user_id=owner_id,
            filename=document.filename,
            reason=f"Malware detected: {exc.signature}",
            ip_address=None,
        )
        await quarantine.quarantine_for_malware(owner_id, exc.signature, None)
        return False
    except ClamAVUnavailableError as exc:
        document.status = "queued"
        document.error_message = None
        await db.commit()
        logger.warning("ClamAV unavailable; scan of document %s will be retried", document.id)
        raise ScanUnavailableError("Malware scanner unavailable") from exc
    return True


async def _process_document(
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    user_role: str,
) -> bool:
    """Process one document. Returns True when it must wait for a free processing slot."""
    async with WorkerSessionLocal() as db:
        try:
            await configure_rls_context(db, user_id, user_role)
            bind = db.get_bind() if hasattr(db, "get_bind") else None
            if bind is not None:
                async with user_advisory_lock(user_id, exclusive=False, bind=bind):
                    return await _process_document_locked(db, document_id, user_id)
            return await _process_document_locked(db, document_id, user_id)
        finally:
            clear_rls_context(db)


async def _process_document_locked(
    db: AsyncSession,
    document_id: uuid.UUID,
    user_id: uuid.UUID,
) -> bool:
    if not await is_user_active_for_indexing(db, user_id):
        logger.info(
            "Indexing aborted: user %s is quarantined or deleted (document %s)",
            user_id,
            document_id,
        )
        return False

    document = await db.get(Document, document_id)
    if document is None:
        logger.warning(
            "Indexing skipped: document %s not visible to user %s",
            document_id,
            user_id,
        )
        return False

    if document.status == "rejected":
        logger.info("Document %s was rejected by the malware scan; not processing it", document_id)
        return False

    # FR-087: at most MAX_PROCESSING_PER_USER documents of a user process at once.
    # FR-091: a staged upload starts with its malware scan, which holds the slot too.
    staged = is_staged_path(document.file_path)
    limit = await claim_processing_slot(db, document, "scanning" if staged else "processing")
    if limit is None:
        logger.info("No free processing slot for user %s; document %s stays queued", user_id, document_id)
        return True

    try:
        if staged and not await _scan_staged_file(db, document):
            return False
        await _index_within_time_limit(db, document, limit)
    except UserQuarantinedError:
        await db.rollback()
        logger.info(
            "Indexing aborted mid-flight: user %s is quarantined or deleted (document %s)",
            user_id,
            document_id,
        )
        return False
    except DocumentDeletedError:
        await db.rollback()
        logger.info("Indexing stopped: document %s was deleted while it was processed", document_id)
        return False
    except ProcessingTimeLimitExceeded:
        logger.warning("Processing of document %s passed its %s s time limit", document_id, limit)
        await db.rollback()
        if not await is_user_active_for_indexing(db, user_id):
            return False
        document = await db.get(Document, document_id)
        if document is not None:
            document.status = "failed"
            document.error_message = time_limit_message(document.file_size)
            await db.commit()
    except NearDuplicateError as exc:
        logger.exception("Indexing of %s rejected as near-duplicate", document_id)
        if not await is_user_active_for_indexing(db, user_id):
            await db.rollback()
            return False
        owner_id = document.user_id
        document.status = "failed"
        document.error_message = document_error_message(exc)
        await db.commit()

        try:
            file_path = resolve_document_file_path(
                owner_id,
                document.file_path,
                visibility=document.visibility,
                must_exist=False,
            )
            file_path.unlink()
        except FileNotFoundError:
            pass
        except Exception:
            logger.exception(
                "Could not remove rejected near-duplicate file for document %s",
                document_id,
            )
        try:
            remove_image_files(
                owner_id,
                document_id,
                visibility=document.visibility,
            )
        except Exception:
            logger.exception(
                "Could not remove images for rejected near-duplicate document %s",
                document_id,
            )
        try:
            remove_preview_files(owner_id, document_id, visibility=document.visibility)
        except Exception:
            logger.exception(
                "Could not remove the preview of rejected near-duplicate document %s",
                document_id,
            )
        try:
            delete_document_chunks(
                user_id=owner_id,
                document_id=document_id,
                visibility=document.visibility,
            )
        except Exception:
            logger.exception(
                "Could not remove vectors for rejected near-duplicate document %s",
                document_id,
            )
        await audit_log.record_security_event(
            event_type=audit_log.UPLOAD_REJECTED,
            user_id=owner_id,
            filename=document.filename,
            reason="Near-duplicate of an existing document",
            ip_address=None,
        )
    except (EmbeddingError, OperationalError, TimeoutError, ConnectionError):
        raise
    except Exception as exc:
        logger.exception("Unexpected indexing failure for document %s", document_id)
        await db.rollback()
        if not await is_user_active_for_indexing(db, user_id):
            return False
        document = await db.get(Document, document_id)
        if document is not None:
            document.status = "failed"
            document.error_message = document_error_message(exc)
            await db.commit()
    return False


GAVE_UP_MESSAGE = "Processing failed after several attempts. Please upload the document again."


async def _mark_failed(
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    user_role: str,
    message: str = GAVE_UP_MESSAGE,
) -> None:
    """The job gave up (retries exhausted or an error escaped): never leave the document 'processing'."""
    async with WorkerSessionLocal() as db:
        try:
            await configure_rls_context(db, user_id, user_role)
            if not await is_user_active_for_indexing(db, user_id):
                return
            document = await db.get(Document, document_id)
            if document is not None and document.status not in ("indexed", "failed", "rejected"):
                document.status = "failed"
                document.error_message = message
                await db.commit()
        finally:
            clear_rls_context(db)


async def _mark_failed_and_dispose(
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    user_role: str,
    message: str = GAVE_UP_MESSAGE,
) -> None:
    try:
        await _mark_failed(document_id, user_id, user_role, message)
    finally:
        await worker_engine.dispose()


class ProcessDocumentTask(celery_app.Task):
    """Runs after the final attempt fails (Celery calls on_failure only when no retry is left)."""

    def on_failure(self, exc, task_id, args, kwargs, einfo):
        try:
            document_id = args[0] if args else kwargs["document_id"]
            user_id = args[1] if len(args) > 1 else kwargs["user_id"]
            user_role = args[2] if len(args) > 2 else kwargs.get("user_role", "user")
            message = SCAN_UNAVAILABLE_MESSAGE if isinstance(exc, ScanUnavailableError) else GAVE_UP_MESSAGE
            asyncio.run(
                _mark_failed_and_dispose(uuid.UUID(document_id), uuid.UUID(user_id), user_role, message)
            )
            logger.error("Indexing of document %s gave up: %s", document_id, type(exc).__name__)
        except Exception:
            logger.exception("Could not mark document as failed after the indexing job gave up")


async def _process_and_dispose(
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    user_role: str,
) -> bool:
    try:
        return await _process_document(document_id, user_id, user_role)
    finally:
        await worker_engine.dispose()


# Celery kills a job after this long: a backstop for work the size-based time limit (at most
# PROCESSING_TIME_LIMIT_MAX_SECONDS) cannot interrupt. Its document is then failed as stuck.
HARD_TIME_LIMIT_SECONDS = settings.PROCESSING_TIME_LIMIT_MAX_SECONDS + 300


@celery_app.task(
    base=ProcessDocumentTask,
    name="backend.app.tasks.document_tasks.process_document",
    acks_late=True,
    reject_on_worker_lost=True,
    autoretry_for=(EmbeddingError, OperationalError, TimeoutError, ConnectionError),
    retry_backoff=True,
    retry_backoff_max=300,
    retry_jitter=True,
    max_retries=3,
    time_limit=HARD_TIME_LIMIT_SECONDS,
)
def process_document(
    document_id: str,
    user_id: str,
    user_role: str = "user",
) -> None:
    must_wait = asyncio.run(
        _process_and_dispose(
            uuid.UUID(document_id),
            uuid.UUID(user_id),
            user_role,
        )
    )
    if must_wait:
        requeue_processing(document_id, user_id, user_role)


def requeue_processing(document_id: str, user_id: str, user_role: str) -> None:
    """No processing slot is free: the document stays queued and its job runs again later."""
    process_document.apply_async(
        args=[document_id, user_id, user_role],
        countdown=settings.PROCESSING_QUEUE_RETRY_SECONDS,
    )
