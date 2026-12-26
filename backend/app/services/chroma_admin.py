"""Service helpers for admin ChromaDB inspection, management, and exports.

All synchronous ChromaDB HttpClient calls should be invoked via `asyncio.to_thread`
from FastAPI route handlers so the event loop is never blocked.
"""
from __future__ import annotations

import csv
import io
import json
import logging
import re
import time
import uuid
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, time as dt_time, timezone
from pathlib import Path
from typing import Any

from backend.app.core.config import settings
from backend.app.db.chroma import get_chroma_client, reset_chroma_client
from backend.app.schemas.chroma_admin import (
    ChromaActionResponse,
    ChromaCollectionDetailResponse,
    ChromaCollectionKind,
    ChromaCollectionsResponse,
    ChromaCollectionSummary,
    ChromaDocumentDetailResponse,
    ChromaDocumentItem,
    ChromaDocumentTarget,
    ChromaExportFormat,
    ChromaIntegrityReportResponse,
    ChromaSampleChunkMeta,
    ChromaStatusResponse,
)
from backend.app.services.storage_paths import (
    StorageVisibility,
    UnsafeStoragePathError,
    is_staged_path,
    resolve_document_file_path,
)

logger = logging.getLogger(__name__)

_PRIVATE_NAME_RE = re.compile(r"^user_([0-9a-fA-F]{32})_private$")
_PREVIEW_MAX_CHARS = 320
_MISSING_DOC_ID = "__unknown__"
_RESTRICTED_PRIVATE_REASON = "Restricted: private document belongs to another user"
_ORIGINAL_UNAVAILABLE_REASON = "Original source file is not available on disk"
_XML_ILLEGAL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_UNSAFE_FILENAME_CHARS_RE = re.compile(r'[\x00-\x1f\x7f/\\:*?"<>|]+')
_CSV_HEADERS = [
    "document_id",
    "filename",
    "collection_name",
    "kind",
    "owner_email",
    "owner_name",
    "created_at",
    "chunk_index",
    "chunk_id",
    "content",
    "metadata_json",
]


@dataclass(frozen=True)
class ChromaExportResult:
    """Structured result for any ChromaDB document export or original-file download."""

    content: bytes | str
    media_type: str
    filename: str
    fmt: str
    document_count: int
    chunk_count: int
    skipped_count: int


@dataclass(frozen=True)
class _StructuredExportContext:
    exported_at: str
    stamp: str
    documents: list[dict[str, Any]]
    skipped: list[dict[str, Any]]
    chunk_count: int


class ChromaCollectionNotFoundError(LookupError):
    """Raised when a requested ChromaDB collection does not exist."""


class ChromaDocumentNotFoundError(LookupError):
    """Raised when a requested document is not found in a ChromaDB collection."""


class ChromaOriginalForbiddenError(Exception):
    """Raised when an admin requests the original file of another user's private document."""


class ChromaOriginalNotFoundError(Exception):
    """Raised when a single-target original source file is missing or unavailable on disk."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def try_parse_uuid(value: str | None) -> uuid.UUID | None:
    if not value:
        return None
    try:
        return uuid.UUID(str(value).strip())
    except (ValueError, TypeError, AttributeError):
        return None


def _normalize_id_key(value: str | None) -> str | None:
    parsed = try_parse_uuid(value)
    return parsed.hex if parsed else (str(value).strip().lower() if value else None)


def _collection_name(obj: Any) -> str:
    return obj if isinstance(obj, str) else getattr(obj, "name", str(obj))


def _classify_collection(name: str, metadata: dict[str, Any] | None) -> tuple[ChromaCollectionKind, str | None, bool]:
    meta = metadata or {}
    if name == settings.CHROMA_PUBLIC_COLLECTION:
        return "public", None, True
    match = _PRIVATE_NAME_RE.match(name)
    if match:
        owner = str(meta.get("user_id") or match.group(1))
        return "private", owner, True
    vis = meta.get("visibility")
    if vis == "public":
        return "public", None, False
    if vis == "private":
        return "private", str(meta.get("user_id")) if meta.get("user_id") else None, False
    return "unknown", str(meta.get("user_id")) if meta.get("user_id") else None, False


def _safe_int(value: Any) -> int | None:
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _make_preview(text: str | None) -> str | None:
    if not text:
        return None
    cleaned = " ".join(text.split())
    if len(cleaned) <= _PREVIEW_MAX_CHARS:
        return cleaned
    return cleaned[: _PREVIEW_MAX_CHARS - 1].rstrip() + "…"


def _parse_iso_datetime(raw: str | None) -> datetime | None:
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        try:
            d = date.fromisoformat(s)
            return datetime.combine(d, dt_time.min, tzinfo=timezone.utc)
        except ValueError:
            return None


def parse_date_bound(raw: str | None, *, end_of_day: bool = False) -> datetime | None:
    """Parse an ISO date (`YYYY-MM-DD`) or datetime string into UTC datetime."""
    if not raw:
        return None
    s = raw.strip()
    if not s:
        return None
    if len(s) == 10 and s[4] == "-" and s[7] == "-":
        try:
            d = date.fromisoformat(s)
            t = dt_time.max if end_of_day else dt_time.min
            return datetime.combine(d, t, tzinfo=timezone.utc)
        except ValueError:
            return None
    return _parse_iso_datetime(s)


def _matches_date_filters(
    created_at_iso: str | None,
    *,
    since: datetime | None = None,
    until: datetime | None = None,
    before: datetime | None = None,
    after: datetime | None = None,
) -> bool:
    if not any((since, until, before, after)):
        return True
    dt = _parse_iso_datetime(created_at_iso)
    if dt is None:
        return False
    if since is not None and dt < since:
        return False
    if until is not None and dt > until:
        return False
    if after is not None and dt <= after:
        return False
    if before is not None and dt >= before:
        return False
    return True


def _get_collection_or_raise(client: Any, name: str) -> Any:
    try:
        return client.get_collection(name=name)
    except Exception as exc:
        msg = str(exc).lower()
        if "not found" in msg or "does not exist" in msg:
            raise ChromaCollectionNotFoundError(f"Collection '{name}' not found.") from exc
        raise


def _base_status(status: str, *, error: str | None = None) -> ChromaStatusResponse:
    return ChromaStatusResponse(
        status=status,  # type: ignore[arg-type]
        host=settings.CHROMA_HOST,
        port=settings.CHROMA_PORT,
        public_collection=settings.CHROMA_PUBLIC_COLLECTION,
        private_collection_template=settings.CHROMA_PRIVATE_COLLECTION_TEMPLATE,
        embedding_model=settings.EMBEDDING_MODEL,
        embedding_model_version=settings.EMBEDDING_MODEL_VERSION,
        embedding_dim=settings.CHROMA_EMBEDDING_DIM,
        embedding_batch_size=settings.EMBEDDING_BATCH_SIZE,
        error=error,
        checked_at=_now_iso(),
    )


def get_chroma_status() -> ChromaStatusResponse:
    """Probe ChromaDB connectivity, version, latency, and aggregate vector counts."""
    started = time.perf_counter()
    try:
        client = get_chroma_client()
        heartbeat = client.heartbeat()
        latency_ms = round((time.perf_counter() - started) * 1000, 1)
    except Exception as exc:
        return _base_status("not_reachable", error=str(exc))

    try:
        version = client.get_version()
    except Exception:
        version = None

    try:
        raw_collections = client.list_collections() or []
        total_vectors = 0
        public_vectors = 0
        private_vectors = 0
        unknown_collections = 0

        for entry in raw_collections:
            name = _collection_name(entry)
            try:
                col = client.get_collection(name=name)
                meta = getattr(col, "metadata", None) or {}
                count = int(col.count() or 0)
            except Exception:
                meta = getattr(entry, "metadata", None) or {}
                count = 0
            kind, _, _ = _classify_collection(name, meta)
            total_vectors += count
            if kind == "public":
                public_vectors += count
            elif kind == "private":
                private_vectors += count
            else:
                unknown_collections += 1

        return ChromaStatusResponse(
            status="connected",
            host=settings.CHROMA_HOST,
            port=settings.CHROMA_PORT,
            latency_ms=latency_ms,
            heartbeat=heartbeat,
            version=str(version) if version is not None else None,
            public_collection=settings.CHROMA_PUBLIC_COLLECTION,
            private_collection_template=settings.CHROMA_PRIVATE_COLLECTION_TEMPLATE,
            embedding_model=settings.EMBEDDING_MODEL,
            embedding_model_version=settings.EMBEDDING_MODEL_VERSION,
            embedding_dim=settings.CHROMA_EMBEDDING_DIM,
            embedding_batch_size=settings.EMBEDDING_BATCH_SIZE,
            collection_count=len(raw_collections),
            total_vectors=total_vectors,
            public_vectors=public_vectors,
            private_vectors=private_vectors,
            unknown_collections=unknown_collections,
            checked_at=_now_iso(),
        )
    except Exception as exc:
        resp = _base_status("unhealthy", error=str(exc))
        resp.latency_ms = latency_ms
        resp.heartbeat = heartbeat
        resp.version = str(version) if version is not None else None
        return resp


def reconnect_chroma() -> ChromaStatusResponse:
    """Clear the cached ChromaDB HttpClient and re-probe connectivity."""
    try:
        reset_chroma_client()
    except Exception as exc:
        return _base_status("not_reachable", error=str(exc))
    return get_chroma_status()


def list_chroma_collections(
    kind: ChromaCollectionKind | None = None,
    q: str | None = None,
    user_lookup: dict[str, dict[str, str | None]] | None = None,
) -> ChromaCollectionsResponse:
    """List ChromaDB collections classified into public, private, and unknown."""
    client = get_chroma_client()
    raw_collections = client.list_collections() or []
    users = user_lookup or {}
    term = (q or "").strip().lower()
    items: list[ChromaCollectionSummary] = []

    for entry in raw_collections:
        name = _collection_name(entry)
        try:
            col = client.get_collection(name=name)
            meta = dict(getattr(col, "metadata", None) or {})
            count = int(col.count() or 0)
        except Exception:
            meta = dict(getattr(entry, "metadata", None) or {})
            count = 0
        col_kind, owner_id, is_expected = _classify_collection(name, meta)
        if kind and col_kind != kind:
            continue

        owner_info = users.get(_normalize_id_key(owner_id) or "", {})
        owner_email = owner_info.get("email")
        owner_name = owner_info.get("full_name")

        if term:
            haystack = " ".join(
                filter(None, [name, owner_id, owner_email, owner_name])
            ).lower()
            if term not in haystack:
                continue

        items.append(
            ChromaCollectionSummary(
                name=name,
                kind=col_kind,
                owner_user_id=owner_id,
                owner_email=owner_email,
                owner_name=owner_name,
                vector_count=count,
                metadata=meta,
                is_expected=is_expected,
            )
        )

    order = {"public": 0, "private": 1, "unknown": 2}
    items.sort(key=lambda c: (order.get(c.kind, 9), c.name.lower()))
    return ChromaCollectionsResponse(items=items, total=len(items))


def get_chroma_collection_detail(
    collection_name: str,
    sample_limit: int = 10,
    user_lookup: dict[str, dict[str, str | None]] | None = None,
) -> ChromaCollectionDetailResponse:
    """Return collection metadata and unredacted sample chunks with owner info."""
    client = get_chroma_client()
    col = _get_collection_or_raise(client, collection_name)
    meta = dict(getattr(col, "metadata", None) or {})
    col_kind, owner_id, is_expected = _classify_collection(collection_name, meta)
    count = int(col.count() or 0)
    users = user_lookup or {}

    owner_info = users.get(_normalize_id_key(owner_id) or "", {})
    sample_chunks: list[ChromaSampleChunkMeta] = []

    if count > 0 and sample_limit > 0:
        data = col.get(limit=min(sample_limit, count), include=["metadatas", "documents"])
        ids = data.get("ids") or []
        metas = data.get("metadatas") or []
        docs = data.get("documents") or []
        for idx, chunk_id in enumerate(ids):
            cmeta = dict(metas[idx]) if idx < len(metas) and metas[idx] else {}
            content = docs[idx] if idx < len(docs) and docs[idx] is not None else None
            c_user_id = str(cmeta.get("user_id")) if cmeta.get("user_id") else owner_id
            c_owner = users.get(_normalize_id_key(c_user_id) or "", {})
            sample_chunks.append(
                ChromaSampleChunkMeta(
                    chunk_id=str(chunk_id),
                    document_id=str(cmeta.get("document_id")) if cmeta.get("document_id") else None,
                    filename=str(cmeta.get("filename")) if cmeta.get("filename") else None,
                    chunk_index=_safe_int(cmeta.get("chunk_index")),
                    visibility=str(cmeta.get("visibility")) if cmeta.get("visibility") else col_kind,
                    user_id=c_user_id,
                    owner_email=c_owner.get("email"),
                    owner_name=c_owner.get("full_name"),
                    created_at=str(cmeta.get("created_at") or cmeta.get("uploaded_at"))
                    if (cmeta.get("created_at") or cmeta.get("uploaded_at"))
                    else None,
                    preview=_make_preview(content),
                    content=content,
                    metadata=cmeta,
                )
            )

    return ChromaCollectionDetailResponse(
        name=collection_name,
        kind=col_kind,
        owner_user_id=owner_id,
        owner_email=owner_info.get("email"),
        owner_name=owner_info.get("full_name"),
        vector_count=count,
        metadata=meta,
        is_expected=is_expected,
        text_redacted=False,
        sample_chunks=sample_chunks,
    )


def _fetch_all_collection_entries(col: Any, *, include_documents: bool = False) -> tuple[list[str], list[dict[str, Any]], list[str | None]]:
    """Fetch all records from a ChromaDB collection in safe batches."""
    total = int(col.count() or 0)
    if total == 0:
        return [], [], []
    include = ["metadatas", "documents"] if include_documents else ["metadatas"]
    batch_size = 500
    all_ids: list[str] = []
    all_metas: list[dict[str, Any]] = []
    all_docs: list[str | None] = []
    for offset in range(0, total, batch_size):
        res = col.get(limit=batch_size, offset=offset, include=include)
        ids = res.get("ids") or []
        metas = res.get("metadatas") or []
        docs = res.get("documents") or []
        for i, cid in enumerate(ids):
            all_ids.append(str(cid))
            all_metas.append(dict(metas[i]) if i < len(metas) and metas[i] else {})
            if include_documents:
                all_docs.append(docs[i] if i < len(docs) else None)
        if len(ids) < batch_size:
            break
    return all_ids, all_metas, all_docs


def _resolve_original_file_status(
    kind: ChromaCollectionKind | str,
    owner_user_id: str | None,
    requesting_user_id: str | None,
    db_doc: dict[str, Any] | None,
) -> tuple[bool, str | None, Path | None]:
    """Check whether the original source file is accessible to `requesting_user_id`.

    Enforces strict privacy for private documents: an admin may only download the
    original file of public documents or their own private documents.
    """
    doc_record = db_doc or {}
    is_private = kind == "private" or doc_record.get("visibility") == "private"
    if is_private:
        norm_owner = _normalize_id_key(owner_user_id)
        norm_requester = _normalize_id_key(requesting_user_id)
        if not norm_owner or not norm_requester or norm_owner != norm_requester:
            return False, _RESTRICTED_PRIVATE_REASON, None

    file_path = doc_record.get("file_path")
    if not file_path or is_staged_path(file_path):
        return False, _ORIGINAL_UNAVAILABLE_REASON, None

    raw_visibility = doc_record.get("visibility") or ("public" if kind == "public" else "private")
    visibility: StorageVisibility = "public" if raw_visibility == "public" else "private"
    resolved_owner = doc_record.get("user_id") or owner_user_id or ""

    try:
        resolved_path = resolve_document_file_path(
            resolved_owner,
            file_path,
            visibility=visibility,
            must_exist=True,
        )
    except (UnsafeStoragePathError, FileNotFoundError, ValueError, OSError):
        return False, _ORIGINAL_UNAVAILABLE_REASON, None

    return True, None, resolved_path


def list_chroma_documents(
    *,
    kind: ChromaCollectionKind | None = None,
    q: str | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    before: datetime | None = None,
    after: datetime | None = None,
    user_lookup: dict[str, dict[str, str | None]] | None = None,
    doc_lookup: dict[str, dict[str, Any]] | None = None,
    requesting_user_id: str | None = None,
) -> tuple[list[ChromaDocumentItem], int, int]:
    """Aggregate chunks into documents across public/private collections.

    Returns (filtered_items, public_total, private_total) where totals reflect
    all documents before applying the tab/search/date filters.
    """
    client = get_chroma_client()
    raw_collections = client.list_collections() or []
    users = user_lookup or {}
    db_docs = doc_lookup or {}
    term = (q or "").strip().lower()

    public_total = 0
    private_total = 0
    items: list[ChromaDocumentItem] = []

    for entry in raw_collections:
        col_name = _collection_name(entry)
        try:
            col = client.get_collection(name=col_name)
            col_meta = dict(getattr(col, "metadata", None) or {})
        except Exception:
            continue

        col_kind, col_owner_id, _ = _classify_collection(col_name, col_meta)
        _, metas, _ = _fetch_all_collection_entries(col, include_documents=False)
        grouped: dict[str, dict[str, Any]] = {}

        for meta in metas:
            doc_id = str(meta.get("document_id") or _MISSING_DOC_ID)
            bucket = grouped.get(doc_id)
            if bucket is None:
                bucket = {
                    "count": 0,
                    "filename": meta.get("filename"),
                    "user_id": meta.get("user_id") or col_owner_id,
                    "created_at": meta.get("created_at") or meta.get("uploaded_at"),
                    "metadata": dict(meta),
                }
                grouped[doc_id] = bucket
            bucket["count"] += 1
            if not bucket["filename"] and meta.get("filename"):
                bucket["filename"] = meta.get("filename")
            if not bucket["user_id"] and meta.get("user_id"):
                bucket["user_id"] = meta.get("user_id")
            if not bucket["created_at"] and (meta.get("created_at") or meta.get("uploaded_at")):
                bucket["created_at"] = meta.get("created_at") or meta.get("uploaded_at")

        if col_kind == "public":
            public_total += len(grouped)
        elif col_kind == "private":
            private_total += len(grouped)

        if kind and col_kind != kind:
            continue

        for doc_id, bucket in grouped.items():
            db_doc = db_docs.get(_normalize_id_key(doc_id) or "", {})
            owner_id = str(db_doc.get("user_id") or bucket["user_id"] or col_owner_id or "") or None
            owner_info = users.get(_normalize_id_key(owner_id) or "", {})
            owner_email = owner_info.get("email")
            owner_name = owner_info.get("full_name")
            owner_role = owner_info.get("role")
            filename = db_doc.get("filename") or (str(bucket["filename"]) if bucket["filename"] else None)
            created_at = db_doc.get("created_at") or (
                str(bucket["created_at"]) if bucket["created_at"] else None
            )

            if not _matches_date_filters(
                created_at,
                since=since,
                until=until,
                before=before,
                after=after,
            ):
                continue

            if term:
                haystack = " ".join(
                    filter(
                        None,
                        [
                            doc_id,
                            filename,
                            col_name,
                            owner_id,
                            owner_email,
                            owner_name,
                        ],
                    )
                ).lower()
                if term not in haystack:
                    continue

            merged_meta = dict(bucket["metadata"])
            if db_doc.get("mime_type"):
                merged_meta.setdefault("mime_type", db_doc["mime_type"])
            if db_doc.get("file_size") is not None:
                merged_meta.setdefault("file_size", db_doc["file_size"])
            if db_doc.get("status"):
                merged_meta.setdefault("status", db_doc["status"])

            original_available, original_unavailable_reason, _ = _resolve_original_file_status(
                col_kind,
                owner_id,
                requesting_user_id,
                db_doc,
            )

            items.append(
                ChromaDocumentItem(
                    document_id=doc_id,
                    filename=filename,
                    collection_name=col_name,
                    kind=col_kind,
                    owner_user_id=owner_id,
                    owner_email=owner_email,
                    owner_name=owner_name,
                    owner_role=owner_role,
                    chunk_count=bucket["count"],
                    created_at=created_at,
                    metadata=merged_meta,
                    original_available=original_available,
                    original_unavailable_reason=original_unavailable_reason,
                )
            )

    items.sort(
        key=lambda d: (
            _parse_iso_datetime(d.created_at) or datetime.min.replace(tzinfo=timezone.utc),
            d.filename or d.document_id,
        ),
        reverse=True,
    )
    return items, public_total, private_total


def get_chroma_document_detail(
    collection_name: str,
    document_id: str,
    *,
    user_lookup: dict[str, dict[str, str | None]] | None = None,
    doc_lookup: dict[str, dict[str, Any]] | None = None,
    requesting_user_id: str | None = None,
) -> ChromaDocumentDetailResponse:
    """Return every chunk (full unredacted text + metadata) for a single document."""
    client = get_chroma_client()
    col = _get_collection_or_raise(client, collection_name)
    col_meta = dict(getattr(col, "metadata", None) or {})
    col_kind, col_owner_id, _ = _classify_collection(collection_name, col_meta)
    users = user_lookup or {}
    db_docs = doc_lookup or {}

    if document_id == _MISSING_DOC_ID:
        ids, metas, docs = _fetch_all_collection_entries(col, include_documents=True)
        matched = [
            (cid, m, d)
            for cid, m, d in zip(ids, metas, docs)
            if not m.get("document_id")
        ]
    else:
        res = col.get(where={"document_id": document_id}, include=["metadatas", "documents"])
        ids = res.get("ids") or []
        metas = res.get("metadatas") or []
        docs = res.get("documents") or []
        matched = [
            (
                str(cid),
                dict(metas[i]) if i < len(metas) and metas[i] else {},
                docs[i] if i < len(docs) else None,
            )
            for i, cid in enumerate(ids)
        ]

    if not matched:
        raise ChromaDocumentNotFoundError(
            f"Document '{document_id}' not found in collection '{collection_name}'."
        )

    db_doc = db_docs.get(_normalize_id_key(document_id) or "", {})
    first_meta = matched[0][1]
    owner_id = str(db_doc.get("user_id") or first_meta.get("user_id") or col_owner_id or "") or None
    owner_info = users.get(_normalize_id_key(owner_id) or "", {})
    filename = db_doc.get("filename") or (str(first_meta.get("filename")) if first_meta.get("filename") else None)
    created_at = db_doc.get("created_at") or (
        str(first_meta.get("created_at") or first_meta.get("uploaded_at"))
        if (first_meta.get("created_at") or first_meta.get("uploaded_at"))
        else None
    )

    chunks: list[ChromaSampleChunkMeta] = []
    for cid, cmeta, content in matched:
        c_uid = str(cmeta.get("user_id") or owner_id or "") or None
        c_owner = users.get(_normalize_id_key(c_uid) or "", {})
        chunks.append(
            ChromaSampleChunkMeta(
                chunk_id=cid,
                document_id=str(cmeta.get("document_id")) if cmeta.get("document_id") else document_id,
                filename=str(cmeta.get("filename")) if cmeta.get("filename") else filename,
                chunk_index=_safe_int(cmeta.get("chunk_index")),
                visibility=str(cmeta.get("visibility")) if cmeta.get("visibility") else col_kind,
                user_id=c_uid,
                owner_email=c_owner.get("email"),
                owner_name=c_owner.get("full_name"),
                created_at=str(cmeta.get("created_at") or cmeta.get("uploaded_at") or created_at or "") or None,
                preview=_make_preview(content),
                content=content,
                metadata=cmeta,
            )
        )

    chunks.sort(key=lambda c: (c.chunk_index if c.chunk_index is not None else 10**9, c.chunk_id))

    merged_meta = dict(first_meta)
    if db_doc.get("mime_type"):
        merged_meta.setdefault("mime_type", db_doc["mime_type"])
    if db_doc.get("file_size") is not None:
        merged_meta.setdefault("file_size", db_doc["file_size"])
    if db_doc.get("status"):
        merged_meta.setdefault("status", db_doc["status"])

    original_available, original_unavailable_reason, _ = _resolve_original_file_status(
        col_kind,
        owner_id,
        requesting_user_id,
        db_doc,
    )

    return ChromaDocumentDetailResponse(
        document_id=document_id,
        filename=filename,
        collection_name=collection_name,
        kind=col_kind,
        owner_user_id=owner_id,
        owner_email=owner_info.get("email"),
        owner_name=owner_info.get("full_name"),
        owner_role=owner_info.get("role"),
        chunk_count=len(chunks),
        created_at=created_at,
        metadata=merged_meta,
        original_available=original_available,
        original_unavailable_reason=original_unavailable_reason,
        chunks=chunks,
    )


def delete_chroma_collection(collection_name: str) -> ChromaActionResponse:
    """Delete a ChromaDB collection by name."""
    client = get_chroma_client()
    _get_collection_or_raise(client, collection_name)
    client.delete_collection(name=collection_name)
    return ChromaActionResponse(
        action="delete_collection",
        target=collection_name,
        success=True,
        message=f"Deleted collection '{collection_name}'.",
    )


def delete_chroma_documents(targets: list[ChromaDocumentTarget]) -> ChromaActionResponse:
    """Delete all vectors belonging to the specified (collection_name, document_id) targets."""
    client = get_chroma_client()
    deleted_docs = 0
    deleted_chunks = 0
    errors: list[dict[str, str]] = []

    for target in targets:
        try:
            col = _get_collection_or_raise(client, target.collection_name)
            if target.chunk_ids is not None:
                raw = col.get(ids=target.chunk_ids, include=[])
                existing_ids = [str(cid) for cid in (raw.get("ids") or [])]
                if existing_ids:
                    col.delete(ids=existing_ids)
                    deleted_chunks += len(existing_ids)
                    deleted_docs += 1
                else:
                    errors.append(
                        {
                            "collection_name": target.collection_name,
                            "document_id": target.document_id,
                            "error": "No matching chunks found.",
                        }
                    )
            elif target.document_id == _MISSING_DOC_ID:
                ids, metas, _ = _fetch_all_collection_entries(col, include_documents=False)
                match_ids = [cid for cid, m in zip(ids, metas) if not m.get("document_id")]
                if match_ids:
                    col.delete(ids=match_ids)
                    deleted_chunks += len(match_ids)
                    deleted_docs += 1
            else:
                res = col.get(where={"document_id": target.document_id}, include=[])
                match_ids = [str(cid) for cid in (res.get("ids") or [])]
                if match_ids:
                    col.delete(ids=match_ids)
                    deleted_chunks += len(match_ids)
                    deleted_docs += 1
                else:
                    errors.append(
                        {
                            "collection_name": target.collection_name,
                            "document_id": target.document_id,
                            "error": "No matching vectors found.",
                        }
                    )
        except Exception as exc:
            errors.append(
                {
                    "collection_name": target.collection_name,
                    "document_id": target.document_id,
                    "error": str(exc),
                }
            )

    return ChromaActionResponse(
        action="bulk_delete_documents",
        target=f"{len(targets)} document(s)",
        success=len(errors) == 0,
        message=(
            f"Deleted {deleted_chunks} vector(s) across {deleted_docs} document(s)."
            if not errors
            else f"Deleted {deleted_chunks} vector(s) across {deleted_docs} document(s); {len(errors)} failed."
        ),
        details={
            "deleted_documents": deleted_docs,
            "deleted_vectors": deleted_chunks,
            "failed_count": len(errors),
            "errors": errors,
        },
    )


def _sanitize_download_filename(raw: str | None, *, fallback: str) -> str:
    """Produce a safe single-segment filename suitable for downloads and ZIP entries."""
    candidate = Path(str(raw or "")).name.strip()
    candidate = _UNSAFE_FILENAME_CHARS_RE.sub("_", candidate).strip(" .")
    if not candidate or candidate in {".", ".."}:
        return fallback
    return candidate[:200]


def _allocate_unique_archive_name(desired: str, used_lower: set[str]) -> str:
    """Return a case-insensitively unique filename for a ZIP archive entry."""
    if desired.lower() not in used_lower:
        used_lower.add(desired.lower())
        return desired
    path = Path(desired)
    stem = path.stem or "document"
    suffix = path.suffix
    counter = 2
    while True:
        candidate = f"{stem}_{counter}{suffix}"
        if candidate.lower() not in used_lower:
            used_lower.add(candidate.lower())
            return candidate
        counter += 1


def _clean_xml_text(value: Any) -> str:
    if value is None:
        return ""
    return _XML_ILLEGAL_CHARS_RE.sub("", str(value))


def _format_json_export(ctx: _StructuredExportContext) -> ChromaExportResult:
    payload = json.dumps(
        {
            "exported_at": ctx.exported_at,
            "format": "json",
            "embeddings_included": False,
            "document_count": len(ctx.documents),
            "chunk_count": ctx.chunk_count,
            "skipped_count": len(ctx.skipped),
            "skipped": ctx.skipped,
            "documents": ctx.documents,
        },
        ensure_ascii=False,
        indent=2,
    )
    return ChromaExportResult(
        content=payload,
        media_type="application/json",
        filename=f"chromadb-export-{ctx.stamp}.json",
        fmt="json",
        document_count=len(ctx.documents),
        chunk_count=ctx.chunk_count,
        skipped_count=len(ctx.skipped),
    )


def _format_jsonl_export(ctx: _StructuredExportContext) -> ChromaExportResult:
    lines = [
        json.dumps({**item, "embeddings_included": False}, ensure_ascii=False)
        for item in ctx.documents
    ]
    return ChromaExportResult(
        content="\n".join(lines),
        media_type="application/x-ndjson",
        filename=f"chromadb-export-{ctx.stamp}.jsonl",
        fmt="jsonl",
        document_count=len(ctx.documents),
        chunk_count=ctx.chunk_count,
        skipped_count=len(ctx.skipped),
    )


def _format_csv_export(ctx: _StructuredExportContext) -> ChromaExportResult:
    buf = io.StringIO(newline="")
    writer = csv.writer(buf)
    writer.writerow(_CSV_HEADERS)
    for doc in ctx.documents:
        for chunk in doc.get("chunks") or []:
            writer.writerow(
                [
                    doc.get("document_id") or "",
                    doc.get("filename") or "",
                    doc.get("collection_name") or "",
                    doc.get("kind") or "",
                    doc.get("owner_email") or "",
                    doc.get("owner_name") or "",
                    doc.get("created_at") or "",
                    "" if chunk.get("chunk_index") is None else chunk.get("chunk_index"),
                    chunk.get("chunk_id") or "",
                    chunk.get("content") or "",
                    json.dumps(chunk.get("metadata") or {}, ensure_ascii=False, sort_keys=True),
                ]
            )
    return ChromaExportResult(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        filename=f"chromadb-export-{ctx.stamp}.csv",
        fmt="csv",
        document_count=len(ctx.documents),
        chunk_count=ctx.chunk_count,
        skipped_count=len(ctx.skipped),
    )


def _format_markdown_export(ctx: _StructuredExportContext) -> ChromaExportResult:
    lines: list[str] = [
        "# ChromaDB Export",
        "",
        f"- **Exported at:** {ctx.exported_at}",
        f"- **Documents:** {len(ctx.documents)}",
        f"- **Chunks:** {ctx.chunk_count}",
        f"- **Skipped:** {len(ctx.skipped)}",
        "- **Embeddings:** Omitted (raw vector embeddings are not included in structured exports)",
        "",
    ]

    if ctx.skipped:
        lines.append("## Skipped Targets")
        lines.append("")
        for item in ctx.skipped:
            lines.append(
                f"- `{item.get('collection_name')}` / `{item.get('document_id')}`: {item.get('reason')}"
            )
        lines.append("")

    for doc in ctx.documents:
        title = doc.get("filename") or doc.get("document_id") or "Untitled Document"
        owner_parts = [p for p in (doc.get("owner_name"), doc.get("owner_email")) if p]
        owner_display = " / ".join(owner_parts) if owner_parts else (doc.get("owner_user_id") or "Unknown")
        lines.extend(
            [
                f"## {title}",
                "",
                f"- **Document ID:** `{doc.get('document_id')}`",
                f"- **Collection:** `{doc.get('collection_name')}` ({doc.get('kind')})",
                f"- **Owner:** {owner_display}",
                f"- **Created at:** {doc.get('created_at') or 'Unknown'}",
                f"- **Chunk count:** {doc.get('chunk_count', 0)}",
                "",
            ]
        )
        for idx, chunk in enumerate(doc.get("chunks") or []):
            chunk_idx = chunk.get("chunk_index")
            label = chunk_idx if chunk_idx is not None else idx
            lines.append(f"### Chunk {label} (`{chunk.get('chunk_id')}`)")
            lines.append("")
            lines.append(chunk.get("content") or "")
            lines.append("")

    return ChromaExportResult(
        content="\n".join(lines).rstrip() + "\n",
        media_type="text/markdown; charset=utf-8",
        filename=f"chromadb-export-{ctx.stamp}.md",
        fmt="markdown",
        document_count=len(ctx.documents),
        chunk_count=ctx.chunk_count,
        skipped_count=len(ctx.skipped),
    )


def _format_xml_export(ctx: _StructuredExportContext) -> ChromaExportResult:
    root = ET.Element(
        "chromadb_export",
        {
            "exported_at": ctx.exported_at,
            "embeddings_included": "false",
            "document_count": str(len(ctx.documents)),
            "chunk_count": str(ctx.chunk_count),
            "skipped_count": str(len(ctx.skipped)),
        },
    )

    docs_el = ET.SubElement(root, "documents")
    for doc in ctx.documents:
        doc_el = ET.SubElement(
            docs_el,
            "document",
            {
                "document_id": _clean_xml_text(doc.get("document_id")),
                "collection_name": _clean_xml_text(doc.get("collection_name")),
                "kind": _clean_xml_text(doc.get("kind")),
            },
        )
        for field_name in ("filename", "owner_user_id", "owner_email", "owner_name", "created_at"):
            field_el = ET.SubElement(doc_el, field_name)
            field_el.text = _clean_xml_text(doc.get(field_name))
        chunks_el = ET.SubElement(doc_el, "chunks", {"count": str(len(doc.get("chunks") or []))})
        for chunk in doc.get("chunks") or []:
            attrs = {"chunk_id": _clean_xml_text(chunk.get("chunk_id"))}
            if chunk.get("chunk_index") is not None:
                attrs["chunk_index"] = str(chunk["chunk_index"])
            chunk_el = ET.SubElement(chunks_el, "chunk", attrs)
            content_el = ET.SubElement(chunk_el, "content")
            content_el.text = _clean_xml_text(chunk.get("content"))
            meta_el = ET.SubElement(chunk_el, "metadata")
            meta_el.text = _clean_xml_text(
                json.dumps(chunk.get("metadata") or {}, ensure_ascii=False, sort_keys=True)
            )

    skipped_el = ET.SubElement(root, "skipped")
    for item in ctx.skipped:
        skip_item = ET.SubElement(
            skipped_el,
            "item",
            {
                "collection_name": _clean_xml_text(item.get("collection_name")),
                "document_id": _clean_xml_text(item.get("document_id")),
            },
        )
        reason_el = ET.SubElement(skip_item, "reason")
        reason_el.text = _clean_xml_text(item.get("reason"))

    ET.indent(root, space="  ")
    xml_payload = ET.tostring(root, encoding="unicode", xml_declaration=True)
    return ChromaExportResult(
        content=xml_payload,
        media_type="application/xml; charset=utf-8",
        filename=f"chromadb-export-{ctx.stamp}.xml",
        fmt="xml",
        document_count=len(ctx.documents),
        chunk_count=ctx.chunk_count,
        skipped_count=len(ctx.skipped),
    )


_STRUCTURED_FORMATTERS: dict[str, Callable[[_StructuredExportContext], ChromaExportResult]] = {
    "json": _format_json_export,
    "jsonl": _format_jsonl_export,
    "csv": _format_csv_export,
    "markdown": _format_markdown_export,
    "xml": _format_xml_export,
}


def _export_original_files(
    targets: list[ChromaDocumentTarget],
    *,
    user_lookup: dict[str, dict[str, str | None]] | None,
    doc_lookup: dict[str, dict[str, Any]] | None,
    requesting_user_id: str | None,
    exported_at: str,
    stamp: str,
) -> ChromaExportResult:
    db_docs = doc_lookup or {}
    single_target = len(targets) == 1

    if single_target:
        target = targets[0]
        try:
            detail = get_chroma_document_detail(
                target.collection_name,
                target.document_id,
                user_lookup=user_lookup,
                doc_lookup=doc_lookup,
                requesting_user_id=requesting_user_id,
            )
        except (ChromaCollectionNotFoundError, ChromaDocumentNotFoundError) as exc:
            raise ChromaOriginalNotFoundError(str(exc)) from exc

        db_doc = db_docs.get(_normalize_id_key(target.document_id) or "", {})
        available, reason, resolved_path = _resolve_original_file_status(
            detail.kind,
            detail.owner_user_id,
            requesting_user_id,
            db_doc,
        )
        if not available or resolved_path is None:
            if reason == _RESTRICTED_PRIVATE_REASON:
                raise ChromaOriginalForbiddenError(reason)
            raise ChromaOriginalNotFoundError(reason or _ORIGINAL_UNAVAILABLE_REASON)

        try:
            file_bytes = resolved_path.read_bytes()
        except OSError as exc:
            raise ChromaOriginalNotFoundError(_ORIGINAL_UNAVAILABLE_REASON) from exc

        safe_name = _sanitize_download_filename(
            detail.filename or resolved_path.name,
            fallback=f"{target.document_id}.bin",
        )
        mime_type = str(db_doc.get("mime_type") or "application/octet-stream")
        return ChromaExportResult(
            content=file_bytes,
            media_type=mime_type,
            filename=safe_name,
            fmt="original",
            document_count=1,
            chunk_count=0,
            skipped_count=0,
        )

    included: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    used_names: set[str] = set()
    zip_buffer = io.BytesIO()

    with zipfile.ZipFile(zip_buffer, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for target in targets:
            db_doc = db_docs.get(_normalize_id_key(target.document_id) or "", {})
            try:
                detail = get_chroma_document_detail(
                    target.collection_name,
                    target.document_id,
                    user_lookup=user_lookup,
                    doc_lookup=doc_lookup,
                    requesting_user_id=requesting_user_id,
                )
            except (ChromaCollectionNotFoundError, ChromaDocumentNotFoundError) as exc:
                skipped.append(
                    {
                        "document_id": target.document_id,
                        "collection_name": target.collection_name,
                        "filename": db_doc.get("filename"),
                        "reason": str(exc),
                    }
                )
                continue

            available, reason, resolved_path = _resolve_original_file_status(
                detail.kind,
                detail.owner_user_id,
                requesting_user_id,
                db_doc,
            )
            if not available or resolved_path is None:
                skipped.append(
                    {
                        "document_id": target.document_id,
                        "collection_name": target.collection_name,
                        "filename": detail.filename,
                        "reason": reason or _ORIGINAL_UNAVAILABLE_REASON,
                    }
                )
                continue

            try:
                file_bytes = resolved_path.read_bytes()
            except OSError:
                skipped.append(
                    {
                        "document_id": target.document_id,
                        "collection_name": target.collection_name,
                        "filename": detail.filename,
                        "reason": _ORIGINAL_UNAVAILABLE_REASON,
                    }
                )
                continue

            safe_name = _sanitize_download_filename(
                detail.filename or resolved_path.name,
                fallback=f"{target.document_id}.bin",
            )
            unique_name = _allocate_unique_archive_name(safe_name, used_names)
            archive_path = f"files/{unique_name}"
            archive.writestr(archive_path, file_bytes)
            included.append(
                {
                    "document_id": target.document_id,
                    "collection_name": target.collection_name,
                    "filename": detail.filename or safe_name,
                    "archive_path": archive_path,
                    "size_bytes": len(file_bytes),
                    "mime_type": str(db_doc.get("mime_type") or "application/octet-stream"),
                }
            )

        manifest = {
            "exported_at": exported_at,
            "format": "original",
            "requested_count": len(targets),
            "included_count": len(included),
            "skipped_count": len(skipped),
            "included": included,
            "skipped": skipped,
        }
        archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))

    return ChromaExportResult(
        content=zip_buffer.getvalue(),
        media_type="application/zip",
        filename=f"chromadb-originals-{stamp}.zip",
        fmt="original",
        document_count=len(included),
        chunk_count=0,
        skipped_count=len(skipped),
    )


def export_chroma_documents(
    targets: list[ChromaDocumentTarget],
    *,
    fmt: ChromaExportFormat | str = "json",
    user_lookup: dict[str, dict[str, str | None]] | None = None,
    doc_lookup: dict[str, dict[str, Any]] | None = None,
    requesting_user_id: str | None = None,
) -> ChromaExportResult:
    """Export one or more documents in structured formats or as original source files."""
    exported_at = _now_iso()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")

    if fmt == "original":
        return _export_original_files(
            targets,
            user_lookup=user_lookup,
            doc_lookup=doc_lookup,
            requesting_user_id=requesting_user_id,
            exported_at=exported_at,
            stamp=stamp,
        )

    formatter = _STRUCTURED_FORMATTERS.get(fmt)
    if formatter is None:
        raise ValueError(f"Unsupported export format: {fmt!r}")

    exported: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for target in targets:
        try:
            detail = get_chroma_document_detail(
                target.collection_name,
                target.document_id,
                user_lookup=user_lookup,
                doc_lookup=doc_lookup,
                requesting_user_id=requesting_user_id,
            )
            if target.chunk_ids is not None:
                wanted = set(target.chunk_ids)
                filtered_chunks = [c for c in detail.chunks if c.chunk_id in wanted]
                if not filtered_chunks:
                    skipped.append(
                        {
                            "collection_name": target.collection_name,
                            "document_id": target.document_id,
                            "reason": "No matching chunks found",
                        }
                    )
                    continue
                detail = detail.model_copy(
                    update={"chunks": filtered_chunks, "chunk_count": len(filtered_chunks)}
                )
            exported.append(detail.model_dump())
        except (ChromaDocumentNotFoundError, ChromaCollectionNotFoundError) as exc:
            skipped.append(
                {
                    "collection_name": target.collection_name,
                    "document_id": target.document_id,
                    "reason": str(exc),
                }
            )

    total_chunks = sum(len(doc.get("chunks") or []) for doc in exported)
    ctx = _StructuredExportContext(
        exported_at=exported_at,
        stamp=stamp,
        documents=exported,
        skipped=skipped,
        chunk_count=total_chunks,
    )
    return formatter(ctx)


def get_latest_integrity_report() -> ChromaIntegrityReportResponse:
    """Read the latest integrity check JSON report if it exists on disk."""
    path = Path(settings.INTEGRITY_REPORT_PATH)
    if not path.is_file():
        return ChromaIntegrityReportResponse(available=False, source=str(path))
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("Could not parse integrity report at %s: %s", path, exc)
        return ChromaIntegrityReportResponse(
            available=False,
            source=str(path),
            summary={"error": str(exc)},
        )
    issues = raw.get("issues") if isinstance(raw.get("issues"), list) else []
    critical = sum(
        1
        for issue in issues
        if isinstance(issue, dict) and str(issue.get("severity", "")).lower() in ("critical", "high", "error")
    )
    return ChromaIntegrityReportResponse(
        available=True,
        generated_at=raw.get("generated_at") or raw.get("timestamp"),
        source=str(path),
        issues_count=int(raw.get("issues_count", len(issues))),
        critical_count=int(raw.get("critical_count", critical)),
        summary=raw.get("summary") if isinstance(raw.get("summary"), dict) else None,
        issues=issues,
    )
