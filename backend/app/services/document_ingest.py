from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import threading
import uuid
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.db.locks import check_user_can_mutate, user_advisory_lock
from backend.app.db.session import AsyncSessionLocal
from backend.app.models.document import Document
from backend.app.models.document_chunk import DocumentChunk
from backend.app.services.chunk_context import build_chunk_metadata, build_embedding_text
from backend.app.models.user import User
from backend.app.services.chunking import has_enough_text, split_text
from backend.app.services.document_parser import (
    DocumentParserError,
    ParserCancelledError,
    ParserResourceLimitError,
    ParserSandboxError,
    ParserTimeoutError,
    PreviewBuildError,
    SafePreview,
    UnsupportedDocumentError,
    build_preview,
    extract_layout,
    extract_text,
    is_image_document,
)
from backend.app.services.document_previews import write_preview
from backend.app.services.embedding import EmbeddingError, embed_texts
from backend.app.services import near_duplicate
from backend.app.services.near_duplicate import NearDuplicateError
from backend.app.services.document_state import ensure_document_exists
from backend.app.services.document_images import (
    ImageOCR,
    clear_document_images,
    process_document_images,
)
from backend.app.services.ocr_merge import chunks_from_segments, clean_segments, merge_layout, merged_text
from backend.app.services.text_cleaning import clean_text
from backend.app.services.processing_queue import start_processing
from backend.app.services.vector_store import (
    Visibility,
    cleanup_stale_document_chunks,
    upsert_chunks,
)

logger = logging.getLogger(__name__)


class IngestError(RuntimeError):
    pass


IMAGE_NOT_ENOUGH_TEXT_MESSAGE = (
    "This image doesn't contain enough readable text to search. "
    "Try a clearer image or upload the document instead."
)
IMAGE_OCR_OFF_MESSAGE = "Text recognition (OCR) is turned off, so images cannot be read right now."
IMAGE_OCR_FAILED_MESSAGE = "Text recognition could not read this image right now. Please retry."


PREVIEW_FAILED_MESSAGE = (
    "A safe preview copy (proof) of this document could not be created, so the document "
    "was not stored or indexed. Please upload it again."
)


class PreviewError(IngestError):
    """FR-091 / AL-376: no safe preview copy, so the document is not kept as proof."""

    def __init__(self) -> None:
        super().__init__(PREVIEW_FAILED_MESSAGE)


class ImageTextError(IngestError):
    """FR-084 / AL-344: an uploaded image has too little readable text to index."""

    def __init__(self, message: str = IMAGE_NOT_ENOUGH_TEXT_MESSAGE) -> None:
        super().__init__(message)
        self.user_message = message


def _readable_chars(text: str) -> int:
    """Letters and digits only, so OCR noise such as stray punctuation does not count."""
    return sum(1 for char in text if char.isalnum())


class UserQuarantinedError(RuntimeError):
    """Raised when indexing is aborted because the owner is quarantined or deleted."""


async def is_user_active_for_indexing(db: AsyncSession, user_id: uuid.UUID) -> bool:
    """Return True only if the owner exists, is active, and is not soft-deleted.

    Uses a fresh PostgreSQL query so an in-flight worker observes a concurrent
    wipe's `status = 'quarantined'` immediately before committing or upserting.
    """
    return await check_user_can_mutate(db, user_id)


_OCR_SUFFIXES = (".pdf", ".docx", ".png", ".jpg", ".jpeg")


def _may_contain_images(document: Document) -> bool:
    return Path(document.file_path or document.filename).suffix.lower() in _OCR_SUFFIXES


def _is_image(document: Document) -> bool:
    suffix = Path(document.file_path or document.filename).suffix.lower()
    return is_image_document(suffix, document.mime_type or "")


def document_error_message(exc: Exception) -> str:
    if isinstance(exc, ImageTextError):
        return exc.user_message
    if isinstance(exc, PreviewError):
        return PREVIEW_FAILED_MESSAGE
    if isinstance(exc, NearDuplicateError):
        return "A similar document already exists."
    if isinstance(exc, EmbeddingError):
        return "Embedding service is unavailable. Please retry."
    if isinstance(exc, (DocumentParserError, UnsupportedDocumentError, OSError)):
        return "The file could not be read."
    if isinstance(exc, IngestError):
        return "No extractable text was found in the document."
    return "Processing failed. Please retry or contact support."


async def _extract_document_content(
    db: AsyncSession,
    document: Document,
    cancel_event: threading.Event,
) -> tuple[str, list | None]:
    doc_visibility: Visibility = "public" if document.visibility == "public" else "private"
    safe_file_path = str(
        resolve_document_file_path(
            document.user_id,
            document.file_path,
            visibility=doc_visibility,
            must_exist=True,
        )
    )
    image = _is_image(document)
    if image and not settings.OCR_ENABLED:
        raise ImageTextError(IMAGE_OCR_OFF_MESSAGE)
    # An image has no text layer, so only the layout pass (which carries the picture) runs.
    text = "" if image else await asyncio.to_thread(
        extract_text,
        safe_file_path,
        document.mime_type,
        document.filename,
        owner_id=document.user_id,
        visibility=doc_visibility,
        cancel_event=cancel_event,
    )
    segments = None
    if _may_contain_images(document):  # PDF and DOCX: the formats with a layout
        if settings.OCR_ENABLED:
            await clear_document_images(db, document)
        layout_args = (safe_file_path, document.mime_type, document.filename)
        layout_kwargs = dict(owner_id=document.user_id, visibility=doc_visibility, cancel_event=cancel_event)
        try:
            try:
                layout = await asyncio.to_thread(
                    extract_layout, *layout_args, **layout_kwargs, include_images=settings.OCR_ENABLED
                )
            except ParserCancelledError:
                raise
            except ParserSandboxError as first_error:
                if not settings.OCR_ENABLED:
                    raise
                layout = None
                if isinstance(first_error, (ParserResourceLimitError, ParserTimeoutError)):
                    # The OCR fallback engine (RapidOCR, ~300 MB of models) re-reads regions
                    # Tesseract read poorly; on a hard picture that can pass the sandbox's
                    # memory or time limit. Read the pictures again with Tesseract only.
                    logger.warning(
                        "Image OCR pass hit the sandbox limit for document %s; retrying with Tesseract only",
                        document.id,
                    )
                    try:
                        layout = await asyncio.to_thread(
                            extract_layout,
                            *layout_args,
                            **layout_kwargs,
                            include_images=True,
                            ocr_fallback=False,
                        )
                    except ParserCancelledError:
                        raise
                    except ParserSandboxError:
                        if image:
                            raise
                if layout is None:
                    if image:
                        raise first_error
                    # A PDF/DOCX whose pictures cannot be OCR'd inside the sandbox keeps its
                    # text: read the layout again without images.
                    logger.warning(
                        "Image OCR pass failed for document %s; indexing its text without image text",
                        document.id,
                        exc_info=True,
                    )
                    layout = await asyncio.to_thread(
                        extract_layout, *layout_args, **layout_kwargs, include_images=False
                    )
        except ParserCancelledError:
            raise
        except DocumentParserError:
            if image or (settings.OCR_ENABLED and not text.strip()):
                raise
            # Page and section are extras: index the sandbox-extracted text without them.
            logger.warning("Layout extraction failed for document %s", document.id, exc_info=True)
            return text, None
        ocr_results: dict[int, ImageOCR] = {}
        if settings.OCR_ENABLED and layout.get("images"):
            if not await is_user_active_for_indexing(db, document.user_id):
                raise UserQuarantinedError("Owner account is quarantined or deleted")
            ocr_results = await process_document_images(db, document, layout)
            await db.flush()
        if image and ocr_results and all(result.status != "done" for result in ocr_results.values()):
            # The OCR engine failed (not "found no text"): say so, so the user can retry.
            raise ImageTextError(IMAGE_OCR_FAILED_MESSAGE)
        segments = merge_layout(layout, ocr_results) or None
    return text, segments


def _without_nul(value):
    """Drop NUL characters: PostgreSQL rejects them in text columns ("invalid byte sequence")."""
    return value.replace("\x00", "") if isinstance(value, str) else value


def _document_text(text: str, segments: list | None) -> str:
    """Text for duplicate detection; the layout text is used only when it adds OCR text."""
    if segments and any(segment.source_type == "ocr" for segment in segments):
        return merged_text(segments)
    return text


async def check_document_for_near_duplicate(
    db: AsyncSession, document: Document
) -> None:
    """Run the same parsing and duplicate comparison used by indexing before upload dispatch."""
    cancel_event = threading.Event()
    try:
        text, segments = await _extract_document_content(db, document, cancel_event)
        content = _document_text(text, segments)
        await near_duplicate.check_text_for_near_duplicate(db, document, content)
    finally:
        if _may_contain_images(document):
            await clear_document_images(db, document)


async def index_document(db: AsyncSession, document: Document) -> Document:
    # Captured up front: a rollback expires ORM attributes, which must not lazy-load later.
    owner_id, document_id = document.user_id, document.id
    if not await is_user_active_for_indexing(db, owner_id):
        raise UserQuarantinedError("Owner account is quarantined or deleted")
    doc_visibility: Visibility = "public" if document.visibility == "public" else "private"
    # Fail closed before any DB or file operation if the stored path leaves its allowed namespace.
    safe_file_path = str(
        resolve_document_file_path(
            owner_id, document.file_path, visibility=doc_visibility, must_exist=False
        )
    )
    bind = db.get_bind() if hasattr(db, "get_bind") else None
    if bind is None:
        return await _index_document_locked(db, document, owner_id, document_id)
    async with user_advisory_lock(owner_id, exclusive=False, bind=bind):
        if not await is_user_active_for_indexing(db, owner_id):
            raise UserQuarantinedError("Owner account is quarantined or deleted")
        return await _index_document_locked(db, document, owner_id, document_id)


async def build_safe_preview(document: Document, cancel_event: threading.Event) -> SafePreview:
    """Build the safe preview copy in the sandbox (FR-091 / AL-376).

    Runs before the file leaves staging. Any failure means the document is not kept: the
    preview is the proof shown with answers, so a document without one is not indexed.
    """
    visibility: Visibility = "public" if document.visibility == "public" else "private"
    safe_file_path = str(
        resolve_document_file_path(
            document.user_id, document.file_path, visibility=visibility, must_exist=True
        )
    )
    try:
        return await asyncio.to_thread(
            build_preview,
            safe_file_path,
            document.mime_type,
            document.filename,
            owner_id=document.user_id,
            visibility=visibility,
            cancel_event=cancel_event,
        )
    except ParserCancelledError:
        raise
    except (PreviewBuildError, UnsupportedDocumentError) as exc:
        logger.warning("Safe preview could not be built for document %s: %s", document.id, exc)
        raise PreviewError() from exc


async def store_safe_preview(db: AsyncSession, document: Document, preview: SafePreview) -> None:
    """Write the preview next to the verified original and record it (committed at once)."""
    visibility: Visibility = "public" if document.visibility == "public" else "private"
    try:
        path = await asyncio.to_thread(
            write_preview, document.user_id, document.id, preview, visibility=visibility
        )
    except (OSError, UnsafeStoragePathError) as exc:
        logger.exception("Safe preview could not be stored for document %s", document.id)
        raise PreviewError() from exc
    document.preview_path = path
    document.preview_mime_type = preview.mime_type
    await db.commit()


async def promote_if_staged(db: AsyncSession, document: Document) -> None:
    """Move a staged upload into permanent storage and record the new path (FR-091).

    The new path is committed at once, so a later failure (near duplicate, embedding error)
    still points at the real file. If the commit fails the file is moved back.
    """
    staged_path = document.file_path
    if not is_staged_path(staged_path):
        return
    owner_id = document.user_id
    visibility = "public" if document.visibility == "public" else "private"
    final_path = await asyncio.to_thread(
        promote_staged_file,
        owner_id,
        document.id,
        staged_path,
        document.filename,
        visibility=visibility,
    )
    document.file_path = final_path
    document.staged_at = None
    try:
        await db.commit()
    except BaseException:
        try:
            os.replace(final_path, resolve_document_file_path(
                owner_id, staged_path, visibility=visibility, must_exist=False
            ))
        except Exception:
            logger.exception("Could not move document %s back to staging", document.id)
        raise
    logger.info("Document %s moved from staging to permanent storage", document.id)


async def _index_document_locked(
    db: AsyncSession,
    document: Document,
    owner_id: uuid.UUID,
    document_id: uuid.UUID,
) -> Document:
    document.status = "processing"
    document.error_message = None
    await db.commit()
    await db.refresh(document)

    cancel_event = threading.Event()
    try:
        text, segments = await _extract_document_content(db, document, cancel_event)
        # FR-015: remove extraction noise (dot leaders, symbol runs, invisible characters)
        # before duplicate detection, chunking and embedding.
        text = clean_text(text or "")
        segments = clean_segments(segments) if segments else segments
        await ensure_document_exists(db, document_id)  # AL-422
        # FR-091 / AL-376: the sandbox also builds the safe preview copy shown as proof.
        preview = await build_safe_preview(document, cancel_event)
        # FR-091: the file passed the malware scan and the sandbox parse; only now does it
        # leave staging for permanent storage, followed by its preview copy.
        await promote_if_staged(db, document)
        await store_safe_preview(db, document, preview)
        full_text = _without_nul(_document_text(text, segments))

        # FR-081: compare with the caller's own and public documents. Documents without any
        # text (e.g. a scan whose images could not be read) are not fingerprinted, otherwise
        # every such document would look identical.
        if _is_image(document) and _readable_chars(full_text) < settings.IMAGE_MIN_TEXT_CHARS:
            raise ImageTextError()

        fingerprint = await near_duplicate.check_text_for_near_duplicate(
            db, document, full_text
        )

        if segments:
            chunk_items = chunks_from_segments(segments)
        else:
            chunk_items = [
                (piece, {"source_type": "text", "page": 0, "section": ""})
                for piece in split_text(text)
            ]
        # PostgreSQL text cannot hold NUL characters, which some PDFs carry in their text layer.
        chunk_items = [
            (_without_nul(piece), {k: _without_nul(v) for k, v in extra.items()})
            for piece, extra in chunk_items
        ]
        # Page numbers and stray symbols carry nothing to search for.
        chunk_items = [(piece, extra) for piece, extra in chunk_items if has_enough_text(piece)]
        if not chunk_items:
            raise IngestError("No extractable text found in document")
        chunks = [piece for piece, _ in chunk_items]
        visibility: Visibility = "public" if document.visibility == "public" else "private"
        ids = [f"{document.id}:{index}" for index in range(len(chunks))]
        chunk_metadata = []
        for index, (_, extra) in enumerate(chunk_items):
            chunk_metadata.append(
                build_chunk_metadata(
                    {**extra, "position": index},
                    document_id=str(document.id),
                    document_name=document.filename,
                    parent_heading=extra.get("parent_heading"),
                )
            )
        embedding_texts = [
            build_embedding_text(
                chunk, document.filename, metadata["section"], source_type=extra.get("source_type", "text")
            )
            for (chunk, extra), metadata in zip(chunk_items, chunk_metadata)
        ]
        await ensure_document_exists(db, document_id)  # AL-422: deleted while chunking?
        embeddings = await embed_texts(embedding_texts)
        await ensure_document_exists(db, document_id)  # nothing goes to Chroma for a deleted document
        # Chroma rejects NULL metadata values; PostgreSQL keeps the nullable section below.
        metadatas = []
        for index, ((_, extra), metadata) in enumerate(zip(chunk_items, chunk_metadata)):
            metadatas.append(
                {
                    **extra,
                    **metadata,
                    "section": metadata["section"] or "",
                    "chunk_id": ids[index],
                    "filename": document.filename,
                    "chunk_index": index,
                    "embedding_model": settings.EMBEDDING_MODEL_VERSION,
                }
            )
        if not await is_user_active_for_indexing(db, owner_id):
            await db.rollback()
            raise UserQuarantinedError("Owner account is quarantined or deleted")
        upsert_chunks(
            user_id=document.user_id,
            ids=ids,
            embeddings=embeddings,
            documents=chunks,
            metadatas=metadatas,
            visibility=visibility,
        )
        cleanup_stale_document_chunks(
            user_id=document.user_id,
            document_id=document.id,
            chunk_ids=ids,
            visibility=visibility,
        )
        database_chunks = []
        for index, ((chunk, extra), metadata) in enumerate(zip(chunk_items, chunk_metadata)):
            bbox = extra.get("bbox")
            if isinstance(bbox, str):
                bbox = json.loads(bbox)
            image_id = extra.get("image_id")
            database_chunks.append(
                DocumentChunk(
                    document_id=document.id,
                    user_id=document.user_id,
                    visibility=visibility,
                    chunk_index=index,
                    page=metadata["page"],
                    section=metadata["section"],
                    context_summary=metadata["context_summary"],
                    content=chunk,
                    embedding_model=settings.EMBEDDING_MODEL_VERSION,
                    chroma_id=ids[index],
                    source_type=extra.get("source_type", "text"),
                    image_id=uuid.UUID(str(image_id)) if image_id else None,
                    bbox=bbox,
                    ocr_confidence=extra.get("ocr_confidence"),
                )
            )
        await db.execute(
            delete(DocumentChunk).where(
                DocumentChunk.document_id == document.id,
                DocumentChunk.user_id == document.user_id,
                DocumentChunk.visibility == visibility,
            )
        )
        db.add_all(database_chunks)
        if fingerprint is not None:
            await near_duplicate.store_fingerprint(db, document, fingerprint)
        document.status = "indexed"
        document.error_message = None
    except NearDuplicateError as exc:
        logger.exception("Document indexing rejected as near-duplicate")
        await db.rollback()
        document.status = "failed"
        document.error_message = document_error_message(exc)
        await db.commit()
        await db.refresh(document)
        raise
    except (EmbeddingError, TimeoutError, ConnectionError) as exc:
        logger.exception("Temporary indexing failure for document %s", document_id)
        document.status = "failed"
        document.error_message = document_error_message(exc)
        await db.commit()
        await db.refresh(document)
        raise
    except asyncio.CancelledError:
        cancel_event.set()
        document.status = "failed"
        document.error_message = "Document indexing was cancelled"
        try:
            await db.commit()
        except Exception:
            pass
        raise
    except (
        DocumentParserError,
        UnsupportedDocumentError,
        IngestError,
        OSError,
        ValueError,
    ) as exc:
        logger.exception("Document indexing failed for document %s", document_id)
        document.status = "failed"
        document.error_message = document_error_message(exc)

    await db.commit()
    await db.refresh(document)
    return document


from backend.app.services.storage_paths import (
    UnsafeStoragePathError,
    build_public_storage_path,
    build_staging_path,
    build_storage_path,
    is_staged_path,
    promote_staged_file,
    public_storage_dir,
    resolve_document_file_path,
    resolve_public_file_path,
    user_storage_dir,
    validate_safe_filename,
)


async def reindex_document_in_background(
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    user_role: str = "user",
) -> None:
    """Reload and re-index a document in a session owned by the background task.

    The session runs as the non-superuser rag_app role under RLS, so it must be
    bound to the acting user's identity; without it the document is invisible
    and would stay 'processing' forever.
    """
    from backend.app.db.rls import clear_rls_context, configure_rls_context

    async with AsyncSessionLocal() as db:
        try:
            await configure_rls_context(db, user_id, user_role)
            document = await db.get(Document, document_id)
            if document is None:
                logger.warning("Re-index skipped: document %s not visible to user %s", document_id, user_id)
                return
            # FR-087: a fresh deadline, so the stuck-document sweep leaves this run alone.
            start_processing(document)
            try:
                await index_document(db, document)
            except NearDuplicateError:
                # A replacement that duplicates another document stays failed with the reason.
                logger.info("Re-index of %s rejected as near-duplicate", document_id)
        finally:
            clear_rls_context(db)
