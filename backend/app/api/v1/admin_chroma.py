"""Admin-only ChromaDB management routes.

Mounted under `/api/v1/admin/chromadb` with a router-level ADMIN role guard.
Sync ChromaDB HttpClient calls run via `asyncio.to_thread`.
"""
from __future__ import annotations

import asyncio
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from sqlalchemy import select

from backend.app.api.deps import AdminUser, DbSession, require_roles
from backend.app.core.roles import UserRole
from backend.app.models.document import Document
from backend.app.models.user import User
from backend.app.schemas.chroma_admin import (
    ChromaActionResponse,
    ChromaBulkDeleteRequest,
    ChromaBulkDownloadRequest,
    ChromaCollectionDetailResponse,
    ChromaCollectionKind,
    ChromaCollectionsResponse,
    ChromaDocumentDetailResponse,
    ChromaDocumentsResponse,
    ChromaIntegrityReportResponse,
    ChromaStatusResponse,
)
from backend.app.services import audit_log, chroma_admin
from backend.app.services.chroma_admin import (
    ChromaCollectionNotFoundError,
    ChromaDocumentNotFoundError,
    ChromaOriginalForbiddenError,
    ChromaOriginalNotFoundError,
    parse_date_bound,
)

router = APIRouter(
    prefix="/admin/chromadb",
    tags=["Admin ChromaDB"],
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)


async def _load_user_and_doc_lookups(
    db: DbSession,
) -> tuple[dict[str, dict[str, str | None]], dict[str, dict[str, Any]]]:
    """Load lightweight owner and document metadata maps from Postgres."""
    user_rows = (
        await db.execute(select(User.id, User.email, User.full_name, User.role))
    ).all()
    users: dict[str, dict[str, str | None]] = {
        row.id.hex: {
            "email": row.email,
            "full_name": row.full_name,
            "role": row.role,
        }
        for row in user_rows
    }

    doc_rows = (
        await db.execute(
            select(
                Document.id,
                Document.user_id,
                Document.filename,
                Document.file_path,
                Document.visibility,
                Document.mime_type,
                Document.file_size,
                Document.status,
                Document.created_at,
            )
        )
    ).all()
    docs: dict[str, dict[str, Any]] = {
        row.id.hex: {
            "user_id": str(row.user_id),
            "filename": row.filename,
            "file_path": row.file_path,
            "visibility": row.visibility,
            "mime_type": row.mime_type,
            "file_size": row.file_size,
            "status": row.status,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }
        for row in doc_rows
    }
    return users, docs


def _content_disposition(filename: str) -> str:
    """Build a safe attachment Content-Disposition header with RFC 5987 UTF-8 fallback."""
    clean = filename.replace("\r", "").replace("\n", "")
    try:
        clean.encode("latin-1")
    except UnicodeEncodeError:
        ascii_fallback = clean.encode("ascii", "ignore").decode("ascii").strip() or "download"
        ascii_escaped = ascii_fallback.replace("\\", "\\\\").replace('"', '\\"')
        return f'attachment; filename="{ascii_escaped}"; filename*=UTF-8\'\'{quote(clean)}'
    escaped = clean.replace("\\", "\\\\").replace('"', '\\"')
    return f'attachment; filename="{escaped}"'


@router.get("/status", response_model=ChromaStatusResponse)
async def get_status(_admin: AdminUser) -> ChromaStatusResponse:
    """Return ChromaDB connectivity, version, config, and aggregate vector stats."""
    return await asyncio.to_thread(chroma_admin.get_chroma_status)


@router.post("/reconnect", response_model=ChromaStatusResponse)
async def reconnect(_admin: AdminUser) -> ChromaStatusResponse:
    """Reset the cached ChromaDB HttpClient and re-probe connectivity."""
    return await asyncio.to_thread(chroma_admin.reconnect_chroma)


@router.get("/collections", response_model=ChromaCollectionsResponse)
async def list_collections(
    _admin: AdminUser,
    db: DbSession,
    kind: ChromaCollectionKind | None = None,
    q: Annotated[str | None, Query(max_length=128)] = None,
) -> ChromaCollectionsResponse:
    """List ChromaDB collections classified into public, private, and unknown."""
    users, _ = await _load_user_and_doc_lookups(db)
    try:
        return await asyncio.to_thread(chroma_admin.list_chroma_collections, kind, q, users)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc


@router.get("/collections/{collection_name}", response_model=ChromaCollectionDetailResponse)
async def get_collection_detail(
    collection_name: str,
    _admin: AdminUser,
    db: DbSession,
    sample_limit: Annotated[int, Query(ge=1, le=50)] = 10,
) -> ChromaCollectionDetailResponse:
    """Inspect metadata and unredacted sample chunks for a single collection."""
    users, _ = await _load_user_and_doc_lookups(db)
    try:
        return await asyncio.to_thread(
            chroma_admin.get_chroma_collection_detail,
            collection_name,
            sample_limit,
            users,
        )
    except ChromaCollectionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc


@router.delete("/collections/{collection_name}", response_model=ChromaActionResponse)
async def delete_collection(
    collection_name: str,
    admin: AdminUser,
    request: Request,
    confirm: bool = Query(False, description="Must be true to confirm permanent deletion."),
) -> ChromaActionResponse:
    """Delete a ChromaDB collection. Requires `confirm=true`."""
    if not confirm:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Confirmation required: pass confirm=true to delete a collection.",
        )
    try:
        res = await asyncio.to_thread(chroma_admin.delete_chroma_collection, collection_name)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except ChromaCollectionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc

    await audit_log.record_security_event(
        event_type="chromadb_collection_deleted",
        user_id=admin.id,
        filename=collection_name,
        reason=f"Admin deleted ChromaDB collection {collection_name}",
        ip_address=request.client.host if request.client else None,
    )
    return res


@router.get("/documents", response_model=ChromaDocumentsResponse)
async def list_documents(
    admin: AdminUser,
    db: DbSession,
    kind: ChromaCollectionKind | None = None,
    q: Annotated[str | None, Query(max_length=128)] = None,
    since: Annotated[str | None, Query(max_length=64)] = None,
    until: Annotated[str | None, Query(max_length=64)] = None,
    before: Annotated[str | None, Query(max_length=64)] = None,
    after: Annotated[str | None, Query(max_length=64)] = None,
) -> ChromaDocumentsResponse:
    """List documents stored in ChromaDB with owner attribution and date filters."""
    users, docs = await _load_user_and_doc_lookups(db)
    try:
        items, public_total, private_total = await asyncio.to_thread(
            chroma_admin.list_chroma_documents,
            kind=kind,
            q=q,
            since=parse_date_bound(since, end_of_day=False),
            until=parse_date_bound(until, end_of_day=True),
            before=parse_date_bound(before, end_of_day=False),
            after=parse_date_bound(after, end_of_day=True),
            user_lookup=users,
            doc_lookup=docs,
            requesting_user_id=str(admin.id),
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc
    return ChromaDocumentsResponse(
        items=items,
        total=len(items),
        public_total=public_total,
        private_total=private_total,
    )


@router.get(
    "/documents/{collection_name}/{document_id}",
    response_model=ChromaDocumentDetailResponse,
)
async def get_document_detail(
    collection_name: str,
    document_id: str,
    admin: AdminUser,
    db: DbSession,
) -> ChromaDocumentDetailResponse:
    """Return every ordered chunk (full unredacted text + metadata) for a document."""
    users, docs = await _load_user_and_doc_lookups(db)
    try:
        return await asyncio.to_thread(
            chroma_admin.get_chroma_document_detail,
            collection_name,
            document_id,
            user_lookup=users,
            doc_lookup=docs,
            requesting_user_id=str(admin.id),
        )
    except (ChromaCollectionNotFoundError, ChromaDocumentNotFoundError) as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc


@router.post("/documents/bulk-delete", response_model=ChromaActionResponse)
async def bulk_delete_documents(
    payload: ChromaBulkDeleteRequest,
    admin: AdminUser,
    request: Request,
) -> ChromaActionResponse:
    """Delete vectors for one or more selected documents. Requires `confirm: true`."""
    try:
        res = await asyncio.to_thread(chroma_admin.delete_chroma_documents, payload.targets)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc

    await audit_log.record_security_event(
        event_type="chromadb_documents_deleted",
        user_id=admin.id,
        filename=None,
        reason=(
            f"Admin deleted {res.details.get('deleted_vectors', 0)} vector(s) "
            f"across {res.details.get('deleted_documents', 0)} document(s)"
        ),
        ip_address=request.client.host if request.client else None,
    )
    return res


@router.post("/documents/bulk-download")
async def bulk_download_documents(
    payload: ChromaBulkDownloadRequest,
    admin: AdminUser,
    db: DbSession,
    request: Request,
) -> Response:
    """Export one or more documents (metadata + all chunks) or download original source files."""
    users, docs = await _load_user_and_doc_lookups(db)
    try:
        result = await asyncio.to_thread(
            chroma_admin.export_chroma_documents,
            payload.targets,
            fmt=payload.format,
            user_lookup=users,
            doc_lookup=docs,
            requesting_user_id=str(admin.id),
        )
    except ChromaOriginalForbiddenError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
        ) from exc
    except ChromaOriginalNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"ChromaDB unavailable: {exc}",
        ) from exc

    await audit_log.record_security_event(
        event_type="chromadb_documents_downloaded",
        user_id=admin.id,
        filename=result.filename,
        reason=(
            f"Admin downloaded {result.document_count} document(s) "
            f"({result.chunk_count} chunk(s), {result.skipped_count} skipped) "
            f"in {result.fmt} format"
        ),
        ip_address=request.client.host if request.client else None,
    )

    return Response(
        content=result.content,
        media_type=result.media_type,
        headers={
            "Content-Disposition": _content_disposition(result.filename),
            "X-Export-Format": result.fmt,
            "X-Export-Document-Count": str(result.document_count),
            "X-Export-Chunk-Count": str(result.chunk_count),
            "X-Export-Skipped-Count": str(result.skipped_count),
        },
    )


@router.get("/integrity", response_model=ChromaIntegrityReportResponse)
async def get_integrity_report(_admin: AdminUser) -> ChromaIntegrityReportResponse:
    """Return the latest cross-layer integrity check JSON report, if available."""
    return await asyncio.to_thread(chroma_admin.get_latest_integrity_report)
