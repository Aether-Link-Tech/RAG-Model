"""Document upload, listing, retrieval, and deletion endpoints.

Protected by Bearer JWT authentication (`CurrentUser`) and PostgreSQL Row-Level
Security (AL-127 / AL-129) via transaction-local `app.user_id` and `app.user_role`.
"""
import asyncio
import codecs
import ctypes.util
import logging
import os
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from backend.app.api.deps import CurrentUser, DbSession
from backend.app.api.v1.collections import get_owned_collection
from backend.app.core.config import settings
from backend.app.core.roles import UserRole
from backend.app.db.locks import (
    lock_user_storage,
    require_active_user_for_mutation,
    user_advisory_lock,
)
from backend.app.models.document import Document
from backend.app.schemas.document import (
    DocumentResponse,
    PublishResponse,
    UploadCheckFileResult,
    UploadCheckRequest,
    UploadCheckResponse,
    Visibility,
)
from backend.app.services import audit_log, quarantine, upload_limits
from backend.app.services.document_ingest import (
    IMAGE_NOT_ENOUGH_TEXT_MESSAGE,
    document_error_message,
    index_document,
    reindex_document_in_background,
)
from backend.app.services.document_images import remove_image_files
from backend.app.services.document_previews import remove_preview_files
from backend.app.services.clamav import (
    ClamAVUnavailableError,
    InfectedFileError,
    scan_and_quarantine,
)
from backend.app.tasks.document_tasks import process_document
from backend.app.services.document_publish import PublishError, publish_private_document
from backend.app.services.storage_paths import (
    UnsafeStoragePathError,
    build_document_staging_path,
    build_document_storage_path,
    build_upload_staging_path,
    create_exclusive_document_staging_file,
    is_staged_path,
    open_document_file_no_follow,
    resolve_document_file_path,
)
from backend.app.services.hash_service import (
    FileSizeLimitExceededError,
    compute_sha256_and_size_stream,
)
from backend.app.services.processing_queue import fail_stuck_documents, start_processing
from backend.app.services.vector_store import delete_document_chunks, rename_document_chunks

logger = logging.getLogger(__name__)

async def log_security_event(
    user_id: str,
    filename: str | None,
    reason: str,
    ip: str,
    event_type: str = audit_log.UPLOAD_REJECTED,
) -> None:
    """Persist a security event to `security_audit_log` (FR-069). Never raises."""
    await audit_log.record_security_event(
        event_type=event_type,
        user_id=user_id,
        filename=filename,
        reason=reason,
        ip_address=None if ip == "unknown" else ip,
    )


async def _count_suspicious_rejection(user_id: uuid.UUID | str, ip: str) -> None:
    """Suspicious rejections count toward automatic quarantine (FR-074 / AL-267)."""
    await quarantine.record_suspicious_rejection(user_id, None if ip == "unknown" else ip)


router = APIRouter(prefix="/documents", tags=["Documents"])


def _load_python_magic():
    """Return the python-magic module only when the libmagic library is installed.

    On hosts without libmagic (e.g. Windows dev machines) `import magic` can hang
    while searching for the DLL, so it is never imported there; validation then
    uses the explicit signature checks below.
    """
    if ctypes.util.find_library("magic") is None:
        return None
    try:
        import magic  # type: ignore[import-not-found]
    except Exception:  # pragma: no cover - environment dependent
        return None
    return magic


_MAGIC = _load_python_magic()

ALLOWED_MIME_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".xml": "application/xml",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    # FR-084 / AL-344: images are read with OCR inside the parser sandbox.
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
}

VIEWABLE_MIME_TYPES = frozenset(
    {
        "application/pdf",
        "text/plain",
        "text/markdown",
        "text/csv",
        "application/xml",
        "image/png",
        "image/jpeg",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    }
)

STREAM_CHUNK_SIZE = 65536
DANGEROUS_INTERMEDIATE_EXTENSIONS = {
    ".exe",
    ".js",
    ".xml",
    ".bat",
    ".cmd",
    ".vbs",
    ".ps1",
    ".scr",
    ".jar",
}
# Archive formats hidden before the final extension (e.g. archive.tar.gz.pdf)
# are flagged for manual review. Ordinary dotted names (Annual.Report.2024.pdf)
# are not affected.
ARCHIVE_INTERMEDIATE_EXTENSIONS = {".tar", ".gz", ".tgz", ".zip", ".7z", ".rar", ".bz2", ".xz"}


def _max_size_message() -> str:
    max_mb = settings.MAX_UPLOAD_BYTES / (1024 * 1024)
    label = f"{int(max_mb)}MB" if max_mb.is_integer() else f"{max_mb:.1f}MB"
    return f"File size exceeds maximum limit of {label}."


def _upload_size(file: UploadFile) -> int:
    """Size of a received upload (Starlette sets ``file.size``; measured if it did not)."""
    if file.size is not None:
        return file.size
    position = file.file.tell()
    file.file.seek(0, os.SEEK_END)
    size = file.file.tell()
    file.file.seek(position)
    return size


def _resolve_mime(filename: str | None, declared: str | None) -> tuple[str, str]:
    if not filename or not Path(filename).name:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file must have a valid filename.",
        )
    suffix = Path(filename).suffix.lower()
    if suffix not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid file type. Only PDF, DOCX, TXT, PNG and JPG files are allowed.",
        )
    return suffix, ALLOWED_MIME_TYPES[suffix]


def _validate_extension_chain(filename: str | None) -> None:
    """Reject executable/script suffixes hidden before an allowed extension."""
    safe_name = Path(filename or "").name
    suffixes = [suffix.lower() for suffix in Path(safe_name).suffixes]
    if any(suffix in DANGEROUS_INTERMEDIATE_EXTENSIONS for suffix in suffixes[:-1]):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Suspicious double extension. Remove the dangerous extension "
                "before the file type (for example, rename report.xml.pdf)."
            ),
        )
    if any(suffix in ARCHIVE_INTERMEDIATE_EXTENSIONS for suffix in suffixes[:-1]):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "This filename hides an archive extension before the file type "
                "and requires manual review before upload."
            ),
        )


UNIQUE_VIOLATION_SQLSTATE = "23505"
DUPLICATE_INDEX_NAMES = {"uq_documents_private_user_hash", "uq_documents_public_hash"}


def _is_duplicate_conflict(exc: IntegrityError) -> bool:
    """True only for SQLSTATE 23505 on the approved private/public unique indexes."""
    orig = getattr(exc, "orig", None)
    if orig is None:
        return False
    causes = [orig, getattr(orig, "__cause__", None), getattr(orig, "_asyncpg_error", None)]
    sqlstate = next(
        (s for s in (getattr(c, "sqlstate", None) or getattr(c, "pgcode", None) for c in causes) if s),
        None,
    )
    constraint = next(
        (n for n in (getattr(c, "constraint_name", None) for c in causes) if n),
        None,
    )
    return sqlstate == UNIQUE_VIOLATION_SQLSTATE and constraint in DUPLICATE_INDEX_NAMES


async def _validate_file_magic_bytes(file: UploadFile, suffix: str) -> None:
    """Validate header signature bytes to reject trivially spoofed extensions."""
    header = await file.read(2048)
    await file.seek(0)

    if not header:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty (0 bytes).",
        )

    expected_mime = ALLOWED_MIME_TYPES[suffix]
    try:
        if _MAGIC is None:
            raise RuntimeError("libmagic not available")
        detected_mime = _MAGIC.from_buffer(header, mime=True)
    except Exception:
        # Keep validation available in developer environments without libmagic;
        # production installs use python-magic for fuller signature detection.
        if header.startswith(b"%PDF-"):
            detected_mime = "application/pdf"
        elif header.startswith(b"\x89PNG\r\n\x1a\n"):
            detected_mime = "image/png"
        elif header.startswith(b"\xff\xd8\xff"):
            detected_mime = "image/jpeg"
        elif header.startswith(b"PK\x03\x04"):
            detected_mime = "application/zip"
        elif b"\x00" in header:
            detected_mime = "application/octet-stream"
        elif header.startswith(b"\x89PNG\r\n\x1a\n"):
            detected_mime = "image/png"
        else:
            try:
                header.decode("utf-8")
                detected_mime = "text/plain"
            except UnicodeDecodeError:
                detected_mime = "application/octet-stream"

    if suffix in {".docx", ".xlsx", ".pptx"}:
        ooxml_markers = {
            ".docx": "word/document.xml",
            ".xlsx": "xl/workbook.xml",
            ".pptx": "ppt/presentation.xml",
        }
        try:
            await file.seek(0)
            with zipfile.ZipFile(file.file) as archive:
                entries = set(archive.namelist())
            is_ooxml = "[Content_Types].xml" in entries and ooxml_markers[suffix] in entries
        except (OSError, zipfile.BadZipFile):
            is_ooxml = False
        finally:
            await file.seek(0)
        if detected_mime in {"application/zip", expected_mime} and is_ooxml:
            detected_mime = expected_mime

    if suffix == ".xls" and header.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):
        detected_mime = expected_mime

    if suffix in {".txt", ".md", ".csv", ".xml"}:
        if b"\x00" in header:
            detected_mime = "application/octet-stream"
        try:
            codecs.getincrementaldecoder("utf-8")().decode(header, final=False)
        except UnicodeDecodeError:
            detected_mime = "application/octet-stream"
        if detected_mime.startswith("text/") or detected_mime in {"application/xml", expected_mime}:
            detected_mime = expected_mime

    if detected_mime != expected_mime:
        logger.warning(
            "Rejected uploaded file with MIME mismatch: filename=%r extension=%s detected=%s expected=%s",
            file.filename,
            suffix,
            detected_mime,
            expected_mime,
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"File content does not match the .{suffix.lstrip('.')} extension. "
                "Choose the correct file type and upload again."
            ),
        )


def _best_effort_remove(path: str | Path | None) -> None:
    if path and os.path.exists(path):
        try:
            os.remove(path)
        except OSError:
            pass


def _best_effort_remove_user_file(
    user_id: uuid.UUID,
    path: str | Path | None,
    *,
    visibility: Visibility = "private",
) -> None:
    """Remove ``path`` only if it resolves safely inside the document's allowed storage directory."""
    if not path:
        return
    try:
        resolved = resolve_document_file_path(
            user_id, path, visibility=visibility, must_exist=False
        )
    except UnsafeStoragePathError:
        logger.warning("Refused to remove unsafe storage path for user %s", user_id)
        return
    _best_effort_remove(resolved)


def _remove_refused_image_files(document: Document) -> None:
    """AL-433: an image refused for too little text keeps nothing on disk.

    Indexing moves the file out of staging and writes its preview copy before the text check,
    so remove the file at its current path, the OCR images and every preview copy.
    """
    visibility: Visibility = "public" if document.visibility == "public" else "private"
    remove_image_files(document.user_id, document.id, visibility=visibility)
    _best_effort_remove_user_file(document.user_id, document.file_path, visibility=visibility)
    try:
        remove_preview_files(document.user_id, document.id, visibility=visibility)
    except Exception:
        logger.exception("Refused image %s was removed but its preview copy could not be", document.id)


async def _safe_rollback(db: DbSession) -> None:
    try:
        await db.rollback()
    except Exception:
        pass


def _duplicate_conflict_detail(visibility: Visibility) -> str:
    if visibility == "private":
        return "A private document with this content hash already exists in your workspace."
    return "A public document with this content hash already exists in the shared knowledge pool."


@router.post("", response_model=DocumentResponse, status_code=status.HTTP_201_CREATED)
async def upload_document(
    request: Request,
    db: DbSession,
    current_user: CurrentUser,
    file: UploadFile = File(...),
    visibility: Visibility = Form("private"),
    collection_id: str | None = Form(default=None),
) -> DocumentResponse:
    """Upload a document with streaming SHA-256 hashing and scoped duplicate detection."""
    client_ip = request.client.host if request.client else "unknown"
    user_id_str = str(current_user.id)
    filename_str = file.filename or "unknown"
    _, target_collection_id = await _resolve_collection_field(db, current_user.id, collection_id)

    if visibility not in ("private", "public"):
        await log_security_event(user_id_str, filename_str, "Invalid visibility parameter", client_ip)
        raise HTTPException(status_code=400, detail="visibility must be private or public")

    size_header = file.size or 0
    if size_header and size_header > settings.MAX_UPLOAD_BYTES:
        await log_security_event(user_id_str, filename_str, "File size limit exceeded (header)", client_ip)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_max_size_message(),
        )

    # FR-087: the rate limit runs before the file checks below, so a refused (429) upload
    # never reaches the suspicious-rejection counter of automatic quarantine.
    await upload_limits.count_upload(current_user.id, _upload_size(file))

    try:
        _validate_extension_chain(file.filename)
    except HTTPException as exc:
        await log_security_event(user_id_str, filename_str, f"Extension chain validation failed: {exc.detail}", client_ip)
        await _count_suspicious_rejection(current_user.id, client_ip)
        raise

    try:
        suffix, mime_type = _resolve_mime(file.filename, file.content_type)
    except HTTPException as exc:
        await log_security_event(user_id_str, filename_str, f"MIME/Filename validation failed: {exc.detail}", client_ip)
        await _count_suspicious_rejection(current_user.id, client_ip)
        raise

    try:
        await _validate_file_magic_bytes(file, suffix)
    except HTTPException as exc:
        await log_security_event(user_id_str, filename_str, f"Magic bytes validation failed: {exc.detail}", client_ip)
        if file.size != 0:  # an empty file is an honest mistake, not an attack
            await _count_suspicious_rejection(current_user.id, client_ip)
        raise

    try:
        file_hash, file_size = await compute_sha256_and_size_stream(
            file,
            chunk_size=STREAM_CHUNK_SIZE,
            max_bytes=settings.MAX_UPLOAD_BYTES,
        )
    except FileSizeLimitExceededError as exc:
        await log_security_event(user_id_str, filename_str, "File size limit exceeded during stream", client_ip)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=_max_size_message(),
        ) from exc

    if file_size == 0:
        await log_security_event(user_id_str, filename_str, "Uploaded file is empty (0 bytes)", client_ip)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty (0 bytes).",
        )

    async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
        await require_active_user_for_mutation(db, current_user)

        # Scoped duplicate pre-check
        if visibility == "private":
            duplicate_stmt = select(Document.id).where(
                Document.visibility == "private",
                Document.user_id == current_user.id,
                Document.file_hash == file_hash,
            )
        else:
            duplicate_stmt = select(Document.id).where(
                Document.visibility == "public",
                Document.file_hash == file_hash,
            )

        existing = await db.execute(duplicate_stmt)
        if existing.scalar_one_or_none() is not None:
            await log_security_event(user_id_str, filename_str, f"Duplicate {visibility} document conflict", client_ip)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=_duplicate_conflict_detail(visibility),
            )

        # FR-087: fail fast before the file is stored and scanned; checked again under the lock.
        try:
            await upload_limits.check_storage(db, current_user.id, file_size)
        except HTTPException:
            await log_security_event(user_id_str, filename_str, "Storage limit exceeded", client_ip)
            raise

        document_id = uuid.uuid4()
        safe_filename = Path(file.filename or f"{document_id}{suffix}").name
        try:
            # FR-091: the upload waits in staging until the worker has scanned and parsed it.
            file_path = build_upload_staging_path(
                current_user.id, document_id, safe_filename, visibility=visibility
            )
            tmp_path, buffer = create_exclusive_document_staging_file(
                current_user.id,
                document_id,
                safe_filename,
                visibility=visibility,
                purpose="upload",
            )
        except UnsafeStoragePathError as exc:
            await log_security_event(user_id_str, filename_str, f"Upload rejected: {exc}", client_ip)
            await _count_suspicious_rejection(current_user.id, client_ip)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid filename.",
            ) from exc
        committed = False

        try:
            written_bytes = 0
            with buffer:
                await file.seek(0)
                while chunk := await file.read(STREAM_CHUNK_SIZE):
                    written_bytes += len(chunk)
                    if written_bytes > settings.MAX_UPLOAD_BYTES:
                        raise FileSizeLimitExceededError(settings.MAX_UPLOAD_BYTES)
                    buffer.write(chunk)
                buffer.flush()

            # FR-087: final storage check under the per-user storage lock, which is held
            # until the commit below, so a simultaneous upload cannot use the same free space.
            await lock_user_storage(db, current_user.id)
            try:
                await upload_limits.check_storage(db, current_user.id, written_bytes)
            except HTTPException:
                await log_security_event(user_id_str, filename_str, "Storage limit exceeded", client_ip)
                raise

            # FR-091: no malware scan here any more. The request returns at once and the
            # worker scans (ClamAV), parses (sandbox) and only then promotes the file.
            os.replace(tmp_path, file_path)

            document = Document(
                id=document_id,
                user_id=current_user.id,
                filename=safe_filename,
                file_path=file_path,
                mime_type=mime_type,
                file_size=written_bytes,
                file_hash=file_hash,
                status="queued",  # FR-087: waits for one of the owner's processing slots
                visibility=visibility,
                collection_id=target_collection_id,
                staged_at=datetime.now(timezone.utc),
            )
            db.add(document)
            await db.commit()
            committed = True
        except FileSizeLimitExceededError as exc:
            _best_effort_remove(tmp_path)
            if not committed:
                _best_effort_remove(file_path)
            await _safe_rollback(db)
            await log_security_event(user_id_str, filename_str, "File size limit exceeded during disk write", client_ip)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_max_size_message(),
            ) from exc
        except IntegrityError as exc:
            _best_effort_remove(tmp_path)
            if not committed:
                _best_effort_remove(file_path)
            await _safe_rollback(db)
            if _is_duplicate_conflict(exc):
                await log_security_event(user_id_str, filename_str, "Database unique constraint duplicate conflict", client_ip)
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=_duplicate_conflict_detail(visibility),
                ) from exc
            await log_security_event(user_id_str, filename_str, "Database integrity constraint violation", client_ip)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Database integrity constraint violated during document registration.",
            ) from exc
        except OSError as exc:
            _best_effort_remove(tmp_path)
            if not committed:
                _best_effort_remove(file_path)
            await _safe_rollback(db)
            await log_security_event(user_id_str, filename_str, "Filesystem storage error", client_ip)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to persist uploaded document to storage.",
            ) from exc
        except BaseException:
            if not committed:
                _best_effort_remove(tmp_path)
                _best_effort_remove(file_path)
                await _safe_rollback(db)
            raise

        try:
            process_document.delay(str(document.id), str(current_user.id), current_user.role)
        except Exception as exc:
            logger.exception("Could not queue indexing job for document %s", document.id)
            await _safe_rollback(db)
            document = await db.get(Document, document_id)
            if document is not None:
                document.status = "failed"
                document.error_message = "Could not queue the indexing job"
                await db.commit()
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Document was uploaded, but its indexing job could not be queued. Please retry.",
            ) from exc
        await db.refresh(document)
        if document.status == "failed" and document.error_message == IMAGE_NOT_ENOUGH_TEXT_MESSAGE:
            _remove_refused_image_files(document)
            await db.delete(document)
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=IMAGE_NOT_ENOUGH_TEXT_MESSAGE,
            )
        return _to_response(document, current_user.id)


def _check_planned_file(name: str, size: int) -> str | None:
    """Why a chosen file would be refused (name, type, size), or None if it may be sent."""
    try:
        _validate_extension_chain(name)
        _resolve_mime(name, None)
    except HTTPException as exc:
        return str(exc.detail)
    if size == 0:
        return "Uploaded file is empty (0 bytes)."
    if size > settings.MAX_UPLOAD_BYTES:
        return _max_size_message()
    return None


@router.post("/upload-check", response_model=UploadCheckResponse)
async def check_upload_batch(
    payload: UploadCheckRequest,
    db: DbSession,
    current_user: CurrentUser,
) -> UploadCheckResponse:
    """Check a planned batch before any file is sent (FR-087 / AL-357).

    The whole batch is refused when it has too many files (400), does not fit into the
    storage left (413) or into the current upload rate windows (429 with Retry-After).
    Files with a bad name, type or size are reported one by one, so the others can still be
    uploaded. Only names and sizes are checked here: every upload is checked again in full.
    Nothing is counted, and an empty list just returns the limits and what is left.
    """
    max_files = settings.UPLOAD_BATCH_MAX_FILES
    if len(payload.files) > max_files:
        extra = len(payload.files) - max_files
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"You can upload up to {max_files} files at a time. "
                f"Remove {extra} file{'' if extra == 1 else 's'} and try again."
            ),
        )

    results = []
    for planned in payload.files:
        reason = _check_planned_file(planned.name, planned.size)
        results.append(
            UploadCheckFileResult(name=planned.name, size=planned.size, ok=reason is None, reason=reason)
        )
    accepted = [r for r in results if r.ok]
    needed = sum(r.size for r in accepted)

    used = await upload_limits.storage_used(db, current_user.id)
    limit = await upload_limits.storage_limit(db, current_user.id)
    left = upload_limits.storage_left(used, limit)
    if left is not None and needed > left:
        raise upload_limits.storage_refusal(needed, used, limit, files=len(accepted))

    room = await upload_limits.rate_room(current_user.id)
    upload_limits.check_batch_rate(room, len(accepted), needed)

    return UploadCheckResponse(
        max_files_per_batch=max_files,
        max_file_size=settings.MAX_UPLOAD_BYTES,
        storage_limit=max(0, limit),
        storage_used=used,
        storage_left=left,
        uploads_left=room.uploads_left,
        upload_bytes_left=room.bytes_left,
        files=results,
    )


def _to_response(document: Document, caller_id: uuid.UUID) -> DocumentResponse:
    """Serialize a document for `caller_id`, hiding the uploader of documents they don't own."""
    owned = document.user_id == caller_id
    response = DocumentResponse.model_validate(document)
    return response.model_copy(
        update={
            "is_owner": owned,
            "user_id": document.user_id if owned else None,
            # Collections are private to their owner.
            "collection_id": document.collection_id if owned else None,
        }
    )


_UNCATEGORIZED_VALUES = {"", "none", "null", "uncategorized"}


async def _resolve_collection_field(
    db: DbSession, owner_id: uuid.UUID, raw: str | None
) -> tuple[bool, uuid.UUID | None]:
    """Parse a `collection_id` form/query value (FR-012).

    Returns (provided, collection_id). An empty value or "uncategorized" means
    "no collection". A collection that is not the caller's is 404, like any
    other resource the caller cannot see.
    """
    if raw is None:
        return False, None
    value = raw.strip()
    if value.lower() in _UNCATEGORIZED_VALUES:
        return True, None
    try:
        collection_id = uuid.UUID(value)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail="collection_id must be a UUID or 'uncategorized'.",
        ) from exc
    collection = await get_owned_collection(db, owner_id, collection_id)
    return True, collection.id


async def _fail_stuck_documents(db: DbSession, user_id: uuid.UUID) -> None:
    """FR-087: the caller's documents stuck in processing past their deadline become failed."""
    if await fail_stuck_documents(db, user_id):
        await db.commit()


@router.get("", response_model=list[DocumentResponse])
async def list_documents(
    db: DbSession,
    current_user: CurrentUser,
    collection_id: str | None = None,
) -> list[DocumentResponse]:
    """List own and public documents. With `collection_id` (a UUID or
    "uncategorized"), list only the caller's own documents in that collection."""
    await _fail_stuck_documents(db, current_user.id)
    query = select(Document).where(
        or_(
            Document.user_id == current_user.id,
            Document.visibility == "public",
        )
    )
    if collection_id is not None:
        _, target = await _resolve_collection_field(db, current_user.id, collection_id)
        query = query.where(
            Document.user_id == current_user.id,
            Document.collection_id.is_(None) if target is None else Document.collection_id == target,
        )
    result = await db.execute(query.order_by(Document.created_at.desc()))
    return [_to_response(doc, current_user.id) for doc in result.scalars().all()]


@router.get("/{document_id}", response_model=DocumentResponse)
async def get_document(
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
) -> DocumentResponse:
    await _fail_stuck_documents(db, current_user.id)
    return _to_response(
        await _accessible_document(db, current_user.id, document_id), current_user.id
    )


@router.post(
    "/{document_id}/retry",
    response_model=DocumentResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def retry_document(
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
) -> DocumentResponse:
    """Queue processing again for one of the caller's own failed documents."""
    async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
        await require_active_user_for_mutation(db, current_user)
        # FR-087: a document stuck in processing past its deadline can be retried at once.
        await _fail_stuck_documents(db, current_user.id)
        document = await _accessible_document(db, current_user.id, document_id)
        if document.user_id != current_user.id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
        if document.status != "failed":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Only failed documents can be retried.",
            )

        document.status = "queued"
        document.error_message = None
        await db.commit()
        try:
            process_document.delay(str(document.id), str(current_user.id), current_user.role)
        except Exception as exc:
            logger.exception("Could not queue retry for document %s", document.id)
            await _safe_rollback(db)
            document = await db.get(Document, document_id)
            if document is not None:
                document.status = "failed"
                document.error_message = "Could not queue the indexing job"
                await db.commit()
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Document retry could not be queued. Please try again.",
            ) from exc

        await db.refresh(document)
        if document.status == "failed" and document.error_message == IMAGE_NOT_ENOUGH_TEXT_MESSAGE:
            _remove_refused_image_files(document)
            await db.delete(document)
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=IMAGE_NOT_ENOUGH_TEXT_MESSAGE,
            )
        return _to_response(document, current_user.id)


def _content_disposition(filename: str, *, disposition: str = "attachment") -> str:
    """Build an attachment or inline Content-Disposition header matching Starlette FileResponse."""
    clean = filename.replace("\r", "").replace("\n", "")
    try:
        clean.encode("latin-1")
    except UnicodeEncodeError:
        return f"{disposition}; filename*=utf-8''{quote(clean)}"
    escaped = clean.replace("\\", "\\\\").replace('"', '\\"')
    return f'{disposition}; filename="{escaped}"'


def _require_verified_file(document: Document) -> None:
    """FR-091: never serve a file that has not passed the malware scan and the sandbox parse.

    A staged file (still being checked, or failed and waiting for a retry) and a rejected one
    (malware, moved to quarantine) are refused with 409, so the owner sees why.
    """
    if document.status == "rejected":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This file was rejected by the malware scan and cannot be opened.",
        )
    if is_staged_path(document.file_path):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This file is still being checked and cannot be opened yet.",
        )


async def _stream_user_file(file_obj):
    """Stream an already-opened file descriptor and close it on completion or disconnect."""
    try:
        while chunk := await asyncio.to_thread(file_obj.read, STREAM_CHUNK_SIZE):
            yield chunk
    finally:
        file_obj.close()


@router.get("/{document_id}/download")
async def download_document(
    request: Request,
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
) -> StreamingResponse:
    """Download a document file (AL-182), owner only.

    Ask-only access: other users may ask questions about public documents and see the cited
    passages, but only the uploader can download the file. Any other caller gets 404 (same as a
    missing document, so nothing is revealed) and the attempt is audit-logged. The stored path
    is never exposed.
    """
    document = await _accessible_document(db, current_user.id, document_id)
    if document.user_id != current_user.id:
        await log_security_event(
            str(current_user.id), document.filename, "Download blocked: only the owner can download",
            request.client.host if request.client else "unknown", audit_log.DOWNLOAD_BLOCKED,
        )
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    _require_verified_file(document)

    doc_visibility: Visibility = "public" if document.visibility == "public" else "private"
    try:
        file_obj = open_document_file_no_follow(
            document.user_id, document.file_path, visibility=doc_visibility
        )
    except (UnsafeStoragePathError, FileNotFoundError) as exc:
        # Missing file, symlink, or stored path outside the owner's namespace: never serve it.
        reason = (
            "Download blocked: stored path outside the owner's namespace"
            if isinstance(exc, UnsafeStoragePathError)
            else "Download blocked: file missing from storage"
        )
        await log_security_event(
            str(current_user.id), document.filename, reason,
            request.client.host if request.client else "unknown", audit_log.DOWNLOAD_BLOCKED,
        )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="File not found on storage server.",
        ) from exc

    try:
        file_size = os.fstat(file_obj.fileno()).st_size
        headers = {
            "Content-Disposition": _content_disposition(document.filename),
            "Content-Length": str(file_size),
        }
    except BaseException:
        file_obj.close()
        raise

    logger.info("Document %s downloaded by user %s", document.id, current_user.id)

    return StreamingResponse(
        _stream_user_file(file_obj),
        media_type=document.mime_type,
        headers=headers,
        background=BackgroundTask(file_obj.close),
    )


@router.get("/{document_id}/content")
async def stream_document_content(
    request: Request,
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
) -> StreamingResponse:
    """Stream an owned PDF or TXT document inline for the authenticated Document Viewer.

    Enforces the exact same owner-only rule as `/download` before checking the MIME type,
    so non-owners (including admins and callers viewing public Ask-only documents) always
    receive a uniform 404 and never learn whether the document exists or what type it is.
    """
    document = await _accessible_document(db, current_user.id, document_id)
    if document.user_id != current_user.id:
        await log_security_event(
            str(current_user.id),
            document.filename,
            "Inline view blocked: only the owner can view",
            request.client.host if request.client else "unknown",
            audit_log.ACCESS_DENIED,
        )
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")

    if document.mime_type not in VIEWABLE_MIME_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Inline viewing is supported for PDF, TXT, PNG, JPG, and DOCX files.",
        )
    _require_verified_file(document)

    doc_visibility: Visibility = "public" if document.visibility == "public" else "private"
    try:
        file_obj = open_document_file_no_follow(
            document.user_id, document.file_path, visibility=doc_visibility
        )
    except (UnsafeStoragePathError, FileNotFoundError) as exc:
        reason = (
            "Inline view blocked: stored path outside the owner's namespace"
            if isinstance(exc, UnsafeStoragePathError)
            else "Inline view blocked: file missing from storage"
        )
        await log_security_event(
            str(current_user.id),
            document.filename,
            reason,
            request.client.host if request.client else "unknown",
            audit_log.ACCESS_DENIED,
        )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="File not found on storage server.",
        ) from exc

    try:
        file_size = os.fstat(file_obj.fileno()).st_size
        headers = {
            "Content-Disposition": _content_disposition(document.filename, disposition="inline"),
            "Content-Length": str(file_size),
            "Cache-Control": "private, no-store, no-cache, must-revalidate",
            "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff",
        }
    except BaseException:
        file_obj.close()
        raise

    media_type = "text/plain; charset=utf-8" if document.mime_type == "text/plain" else document.mime_type
    logger.info("Document %s streamed inline by user %s", document.id, current_user.id)

    return StreamingResponse(
        _stream_user_file(file_obj),
        media_type=media_type,
        headers=headers,
        background=BackgroundTask(file_obj.close),
    )


@router.post(
    "/{document_id}/publish",
    response_model=PublishResponse,
    status_code=status.HTTP_201_CREATED,
)
async def publish_document_endpoint(
    request: Request,
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
) -> PublishResponse:
    """Publish one of the caller's own indexed private documents (AL-185).

    Owner only, no request body. Anyone else (admins included) and unknown ids get
    404; already published, duplicate public content and not-indexed documents get
    409. Returns the NEW public document.
    """
    caller_id = current_user.id
    try:
        result = await publish_private_document(
            db,
            caller_id=caller_id,
            document_id=document_id,
            client_ip=request.client.host if request.client else "unknown",
            expected_wipe_epoch=getattr(current_user, "wipe_epoch", None),
        )
    except PublishError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    base = _to_response(result.document, caller_id)
    return PublishResponse(**base.model_dump(), warning=result.warning)


@router.put(
    "/{document_id}",
    response_model=DocumentResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def update_document(
    request: Request,
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
    background_tasks: BackgroundTasks,
    file: UploadFile | None = File(default=None),
    filename: str | None = Form(default=None),
    collection_id: str | None = Form(default=None),
) -> DocumentResponse:
    """Rename a document, move it to another collection, or replace its contents
    and queue a fresh index. `collection_id` may be a UUID of one of the caller's
    collections, or empty / "uncategorized" to take it out of its collection.

    Only the owner may update. Another user's private document -> 404 (never
    revealed); another user's public document -> 403.
    """
    if file is None and filename is None and collection_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide a new filename, a replacement file, or a collection_id.",
        )

    async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
        await require_active_user_for_mutation(db, current_user)
        document = await _accessible_document(db, current_user.id, document_id)
        client_ip = request.client.host if request.client else "unknown"
        if document.user_id != current_user.id:
            if document.visibility == "private":
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
            await log_security_event(
                str(current_user.id), document.filename, "Update denied: not the owner", client_ip,
                audit_log.ACCESS_DENIED,
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only the owner can update this document.",
            )
        # Captured up front: after a rollback ORM attributes expire and must not be
        # lazy-loaded inside the async error handlers.
        actor_id = current_user.id
        actor_role = current_user.role
        doc_id = document.id
        move_collection, target_collection_id = await _resolve_collection_field(
            db, actor_id, collection_id
        )

        if filename is not None:
            filename = Path(filename).name.strip()
            if not filename or len(filename) > 255:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Filename must contain 1 to 255 characters.",
                )
            if file is None and Path(filename).suffix.lower() != Path(document.filename).suffix.lower():
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Renaming cannot change the file type. Upload a replacement file to change formats.",
                )

        if file is None:
            if move_collection:
                document.collection_id = target_collection_id
            if filename is None:
                await db.commit()
                await db.refresh(document)
                return _to_response(document, current_user.id)
            document.filename = filename
            await db.commit()
            try:
                rename_document_chunks(
                    user_id=document.user_id,
                    document_id=document.id,
                    filename=document.filename,
                    visibility="public" if document.visibility == "public" else "private",
                )
            except Exception:
                # The database name is authoritative; a later re-index refreshes vector metadata.
                background_tasks.add_task(
                    reindex_document_in_background, document.id, current_user.id, current_user.role
                )
            await db.refresh(document)
            return _to_response(document, current_user.id)

        replacement_name = filename or Path(file.filename or document.filename).name
        replacement_name = Path(replacement_name).name
        old_size = document.file_size
        # FR-087: same size check and upload rate limit as a new upload, before the
        # suspicious-file checks, so a refused (429) replacement never counts toward quarantine.
        upload_size = _upload_size(file)
        if upload_size > settings.MAX_UPLOAD_BYTES:
            await log_security_event(
                str(actor_id), replacement_name, "Replacement exceeds the size limit", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=_max_size_message())
        await upload_limits.count_upload(actor_id, upload_size)
        # A replacement goes through the same validation chain as a new upload.
        try:
            _validate_extension_chain(replacement_name)
            suffix, mime_type = _resolve_mime(replacement_name, file.content_type)
            await _validate_file_magic_bytes(file, suffix)
        except HTTPException as exc:
            await log_security_event(
                str(current_user.id), replacement_name, f"Replacement rejected: {exc.detail}", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            if file.size != 0:  # an empty file is an honest mistake, not an attack
                await _count_suspicious_rejection(current_user.id, client_ip)
            raise
        try:
            file_hash, file_size = await compute_sha256_and_size_stream(
                file,
                chunk_size=STREAM_CHUNK_SIZE,
                max_bytes=settings.MAX_UPLOAD_BYTES,
            )
        except FileSizeLimitExceededError as exc:
            await log_security_event(
                str(actor_id), replacement_name, "Replacement exceeds the size limit", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=_max_size_message(),
            ) from exc
        if file_size == 0:
            await log_security_event(
                str(actor_id), replacement_name, "Replacement is empty (0 bytes)", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            raise HTTPException(status_code=400, detail="Uploaded file is empty (0 bytes).")

        duplicate_query = select(Document.id).where(
            Document.id != document.id,
            Document.visibility == document.visibility,
            Document.file_hash == file_hash,
        )
        if document.visibility == "private":
            duplicate_query = duplicate_query.where(Document.user_id == current_user.id)
        existing = await db.execute(duplicate_query)
        if existing.scalar_one_or_none() is not None:
            await log_security_event(
                str(actor_id), replacement_name, f"Duplicate {document.visibility} document conflict",
                client_ip, audit_log.REPLACE_REJECTED,
            )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=_duplicate_conflict_detail(
                    "public" if document.visibility == "public" else "private"
                ),
            )

        # FR-087: the replaced file's space is freed, so only the difference must fit.
        try:
            await upload_limits.check_storage(db, actor_id, file_size, replacing=old_size)
        except HTTPException:
            await log_security_event(
                str(actor_id), replacement_name, "Storage limit exceeded", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            raise

        visibility: Visibility = "public" if document.visibility == "public" else "private"
        old_path = document.file_path
        try:
            resolved_old_path = resolve_document_file_path(
                document.user_id, old_path, visibility=visibility, must_exist=False
            )
            replacement_path = Path(
                build_document_storage_path(
                    document.user_id,
                    document.id,
                    replacement_name,
                    visibility=visibility,
                    variant=uuid.uuid4().hex,
                )
            )
            temporary_path, buffer = create_exclusive_document_staging_file(
                document.user_id,
                document.id,
                replacement_name,
                visibility=visibility,
                purpose="replace",
            )
        except UnsafeStoragePathError as exc:
            await log_security_event(
                str(actor_id), replacement_name, f"Replacement rejected: {exc}", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            await _count_suspicious_rejection(actor_id, client_ip)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Document storage path is unsafe; replacement rejected.",
            ) from exc

        try:
            written_bytes = 0
            with buffer:
                await file.seek(0)
                while chunk := await file.read(STREAM_CHUNK_SIZE):
                    written_bytes += len(chunk)
                    if written_bytes > settings.MAX_UPLOAD_BYTES:
                        raise FileSizeLimitExceededError(settings.MAX_UPLOAD_BYTES)
                    buffer.write(chunk)
                buffer.flush()

            await asyncio.to_thread(
                scan_and_quarantine,
                str(temporary_path),
                actor_id,
                doc_id,
                visibility=visibility,
            )
            # FR-087: final storage check under the per-user lock, held until the commit below.
            await lock_user_storage(db, actor_id)
            try:
                await upload_limits.check_storage(db, actor_id, written_bytes, replacing=old_size)
            except HTTPException:
                await log_security_event(
                    str(actor_id), replacement_name, "Storage limit exceeded", client_ip,
                    audit_log.REPLACE_REJECTED,
                )
                raise
            os.replace(temporary_path, replacement_path)

            document.filename = replacement_name
            document.file_path = str(replacement_path)
            document.mime_type = mime_type
            document.file_size = written_bytes
            document.file_hash = file_hash
            document.status = "queued"
            document.error_message = None
            if move_collection:
                document.collection_id = target_collection_id
            await db.commit()
        except FileSizeLimitExceededError as exc:
            _best_effort_remove(str(temporary_path))
            _best_effort_remove(str(replacement_path))
            await _safe_rollback(db)
            raise HTTPException(400, detail=_max_size_message()) from exc
        except IntegrityError as exc:
            _best_effort_remove(str(temporary_path))
            _best_effort_remove(str(replacement_path))
            await _safe_rollback(db)
            if _is_duplicate_conflict(exc):
                raise HTTPException(
                    status_code=409,
                    detail=_duplicate_conflict_detail(
                        visibility
                    ),
                ) from exc
            raise
        except InfectedFileError as exc:
            _best_effort_remove(str(temporary_path))
            await _safe_rollback(db)
            await log_security_event(
                str(actor_id), replacement_name, f"Malware detected in replacement: {exc.signature}", client_ip,
                audit_log.REPLACE_REJECTED,
            )
            await quarantine.quarantine_for_malware(
                actor_id, exc.signature, None if client_ip == "unknown" else client_ip
            )
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Malware was detected. The file was quarantined and the update was blocked.",
            ) from exc
        except ClamAVUnavailableError as exc:
            _best_effort_remove(str(temporary_path))
            await _safe_rollback(db)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Malware scanning is temporarily unavailable. Please retry the update.",
            ) from exc
        except BaseException:
            _best_effort_remove(str(temporary_path))
            _best_effort_remove(str(replacement_path))
            await _safe_rollback(db)
            raise

        try:
            delete_document_chunks(
                user_id=document.user_id,
                document_id=document.id,
                visibility=visibility,
            )
        except Exception as exc:
            document.status = "failed"
            document.error_message = "Old document index could not be cleared before re-indexing."
            await db.commit()
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="The document was replaced, but its old index could not be cleared. Retry the update.",
            ) from exc

        if resolved_old_path != replacement_path.resolve():
            _best_effort_remove_user_file(
                document.user_id, resolved_old_path, visibility=visibility
            )
        try:
            process_document.delay(str(doc_id), str(actor_id), actor_role)
        except Exception as exc:
            logger.exception("Could not queue indexing job for document %s", doc_id)
            await _safe_rollback(db)
            document = await db.get(Document, doc_id)
            if document is not None:
                document.status = "failed"
                document.error_message = "Could not queue the indexing job"
                await db.commit()
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Document was replaced, but its indexing job could not be queued. Please retry.",
            ) from exc
        await db.refresh(document)
        return _to_response(document, actor_id)


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    request: Request,
    document_id: uuid.UUID,
    db: DbSession,
    current_user: CurrentUser,
) -> None:
    document = await _accessible_document(db, current_user.id, document_id)
    if document.visibility == "private" and document.user_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    if (
        document.visibility == "public"
        and document.user_id != current_user.id
        and current_user.role != UserRole.ADMIN
    ):
        await log_security_event(
            str(current_user.id), document.filename, "Delete denied: not the owner or an admin",
            request.client.host if request.client else "unknown", audit_log.ACCESS_DENIED,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the original uploader or an admin can delete a public document.",
        )

    visibility: Visibility = "public" if document.visibility == "public" else "private"
    document_id = document.id
    owner_id = document.user_id
    async with user_advisory_lock(owner_id, exclusive=False, bind=db.get_bind()):
        if owner_id == current_user.id:
            await require_active_user_for_mutation(db, current_user)
        if isinstance(db, AsyncSession):
            refreshed = await db.execute(
                select(Document)
                .where(Document.id == document_id)
                .execution_options(populate_existing=True)
            )
            document = refreshed.scalar_one_or_none()
            if document is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail="Document not found"
                )

        try:
            original_path = resolve_document_file_path(
                owner_id, document.file_path, visibility=visibility, must_exist=False
            )
            staged_path = build_document_staging_path(
                owner_id,
                document_id,
                visibility=visibility,
                purpose="delete",
                existing_path=original_path,
            )
        except UnsafeStoragePathError as exc:
            await log_security_event(
                str(current_user.id), document.filename, f"Delete blocked: {exc}",
                request.client.host if request.client else "unknown", audit_log.ACCESS_DENIED,
            )
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Document storage path is unsafe; deletion rejected.",
            ) from exc
        staged_file = False

        # Move the file aside first so a failed database delete can restore it.
        if original_path.exists():
            try:
                os.replace(original_path, staged_path)
                staged_file = True
            except OSError as exc:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Document file could not be staged for deletion.",
                ) from exc

        try:
            # ChromaDB is outside the PostgreSQL transaction. Repair its index if
            # the SQL delete fails after vector cleanup succeeds.
            delete_document_chunks(
                user_id=document.user_id,
                document_id=document_id,
                visibility=visibility,
            )
            await db.delete(document)
            await db.commit()
        except Exception as exc:
            await _safe_rollback(db)
            if staged_file and staged_path.exists():
                try:
                    os.replace(staged_path, original_path)
                except OSError:
                    logger.exception("Could not restore document file after delete failure")
            try:
                restored_document = await db.get(Document, document_id)
                if restored_document is not None:
                    start_processing(restored_document)  # FR-087: a fresh deadline for this run
                    await index_document(db, restored_document)
            except Exception:
                logger.exception("Could not restore document index after delete failure")
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Document deletion could not be completed. Please retry.",
            ) from exc

        remove_image_files(owner_id, document_id, visibility=visibility)  # extracted images (FR-058); rows cascade
        try:
            remove_preview_files(owner_id, document_id, visibility=visibility)  # FR-091 / AL-376
        except Exception:
            logger.exception("Document was deleted but its preview copy could not be removed")
        if staged_file:
            try:
                staged_path.unlink()
            except OSError:
                # Keep the tombstone name so it cannot be mistaken for a live upload.
                logger.exception("Document was deleted but its staged file could not be removed")


async def _accessible_document(
    db: DbSession,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
) -> Document:
    result = await db.execute(
        select(Document).where(
            Document.id == document_id,
            or_(
                Document.user_id == user_id,
                Document.visibility == "public",
            ),
        )
    )
    document = result.scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found")
    return document
