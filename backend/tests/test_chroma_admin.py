"""Unit tests for the admin ChromaDB service and endpoints."""
from __future__ import annotations

import csv
import io
import json
import uuid
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from backend.app.api.v1 import admin_chroma
from backend.app.core.config import settings
from backend.app.schemas.chroma_admin import ChromaBulkDownloadRequest, ChromaDocumentTarget
from backend.app.services import chroma_admin
from backend.app.services.storage_paths import (
    build_document_storage_path,
    build_upload_staging_path,
)


class FakeCollection:
    def __init__(self, name: str, metadata: dict, records: list[dict]):
        self.name = name
        self.metadata = metadata
        self._records = list(records)

    def count(self) -> int:
        return len(self._records)

    def get(self, *, ids=None, limit=None, offset=0, where=None, include=None):
        rows = self._records
        if ids is not None:
            id_set = set(ids)
            rows = [r for r in rows if r["id"] in id_set]
        if where and "document_id" in where:
            target = where["document_id"]
            rows = [r for r in rows if (r["metadata"] or {}).get("document_id") == target]
        if limit is not None:
            rows = rows[offset : offset + limit]
        elif offset:
            rows = rows[offset:]
        include = include or []
        return {
            "ids": [r["id"] for r in rows],
            "metadatas": [r["metadata"] for r in rows] if "metadatas" in include else None,
            "documents": [r["document"] for r in rows] if "documents" in include else None,
        }

    def delete(self, *, ids=None, where=None):
        if ids is not None:
            id_set = set(ids)
            self._records = [r for r in self._records if r["id"] not in id_set]
        elif where and "document_id" in where:
            target = where["document_id"]
            self._records = [
                r for r in self._records if (r["metadata"] or {}).get("document_id") != target
            ]


class FakeChromaClient:
    def __init__(self, collections: dict[str, FakeCollection], heartbeat_val: int = 123456):
        self._collections = dict(collections)
        self._heartbeat_val = heartbeat_val

    def heartbeat(self):
        return self._heartbeat_val

    def get_version(self):
        return "0.5.0"

    def list_collections(self):
        return list(self._collections.values())

    def get_collection(self, name: str):
        if name not in self._collections:
            raise ValueError(f"Collection {name} does not exist.")
        return self._collections[name]

    def delete_collection(self, name: str):
        if name not in self._collections:
            raise ValueError(f"Collection {name} does not exist.")
        del self._collections[name]


@pytest.fixture
def sample_world():
    user_id = uuid.UUID("11111111-1111-1111-1111-111111111111")
    pub_doc = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    priv_doc = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"

    pub_col = FakeCollection(
        name=settings.CHROMA_PUBLIC_COLLECTION,
        metadata={"visibility": "public", "hnsw:space": "cosine"},
        records=[
            {
                "id": "p-0",
                "metadata": {
                    "document_id": pub_doc,
                    "filename": "handbook.pdf",
                    "chunk_index": 0,
                    "visibility": "public",
                    "user_id": user_id.hex,
                },
                "document": "Public chunk zero content.",
            },
            {
                "id": "p-1",
                "metadata": {
                    "document_id": pub_doc,
                    "filename": "handbook.pdf",
                    "chunk_index": 1,
                    "visibility": "public",
                    "user_id": user_id.hex,
                },
                "document": "Public chunk one content.",
            },
        ],
    )
    priv_col = FakeCollection(
        name=f"user_{user_id.hex}_private",
        metadata={"visibility": "private", "user_id": user_id.hex},
        records=[
            {
                "id": "u-0",
                "metadata": {
                    "document_id": priv_doc,
                    "filename": "secret-notes.pdf",
                    "chunk_index": 0,
                    "visibility": "private",
                    "user_id": user_id.hex,
                },
                "document": "Private unredacted content.",
            }
        ],
    )
    client = FakeChromaClient({pub_col.name: pub_col, priv_col.name: priv_col})
    user_lookup = {
        user_id.hex: {
            "email": "alice@example.com",
            "full_name": "Alice Admin",
            "role": "admin",
        }
    }
    doc_lookup = {
        uuid.UUID(pub_doc).hex: {
            "user_id": str(user_id),
            "filename": "handbook.pdf",
            "mime_type": "application/pdf",
            "file_size": 1024,
            "status": "indexed",
            "created_at": "2026-12-20T10:00:00+00:00",
        },
        uuid.UUID(priv_doc).hex: {
            "user_id": str(user_id),
            "filename": "secret-notes.pdf",
            "mime_type": "application/pdf",
            "file_size": 2048,
            "status": "indexed",
            "created_at": "2026-12-23T12:00:00+00:00",
        },
    }
    return {
        "client": client,
        "user_id": user_id,
        "pub_doc": pub_doc,
        "priv_doc": priv_doc,
        "pub_col": pub_col.name,
        "priv_col": priv_col.name,
        "user_lookup": user_lookup,
        "doc_lookup": doc_lookup,
    }


def test_status_connected_and_unreachable(sample_world):
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        status = chroma_admin.get_chroma_status()
    assert status.status == "connected"
    assert status.total_vectors == 3
    assert status.public_vectors == 2
    assert status.private_vectors == 1
    assert status.collection_count == 2
    assert status.version == "0.5.0"

    with patch.object(chroma_admin, "get_chroma_client", side_effect=ConnectionError("boom")):
        bad = chroma_admin.get_chroma_status()
    assert bad.status == "not_reachable"
    assert "boom" in (bad.error or "")


def test_reconnect_resets_client(sample_world):
    with (
        patch.object(chroma_admin, "reset_chroma_client") as mock_reset,
        patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]),
    ):
        res = chroma_admin.reconnect_chroma()
    mock_reset.assert_called_once()
    assert res.status == "connected"


def test_list_documents_separates_public_and_private_with_owners(sample_world):
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        pub_items, pub_total, priv_total = chroma_admin.list_chroma_documents(
            kind="public",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        priv_items, _, _ = chroma_admin.list_chroma_documents(
            kind="private",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
    assert pub_total == 1
    assert priv_total == 1
    assert len(pub_items) == 1
    assert pub_items[0].filename == "handbook.pdf"
    assert pub_items[0].chunk_count == 2
    assert pub_items[0].owner_email == "alice@example.com"
    assert len(priv_items) == 1
    assert priv_items[0].filename == "secret-notes.pdf"
    assert priv_items[0].owner_name == "Alice Admin"


def test_list_documents_date_filters(sample_world):
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        after_items, _, _ = chroma_admin.list_chroma_documents(
            after=datetime(2026, 12, 21, tzinfo=timezone.utc),
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        before_items, _, _ = chroma_admin.list_chroma_documents(
            before=datetime(2026, 12, 22, tzinfo=timezone.utc),
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
    assert [i.filename for i in after_items] == ["secret-notes.pdf"]
    assert [i.filename for i in before_items] == ["handbook.pdf"]


def test_document_detail_returns_unredacted_chunks_for_private(sample_world):
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        detail = chroma_admin.get_chroma_document_detail(
            sample_world["priv_col"],
            sample_world["priv_doc"],
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
    assert detail.owner_email == "alice@example.com"
    assert len(detail.chunks) == 1
    assert detail.chunks[0].content == "Private unredacted content."


def test_bulk_delete_and_export_documents(sample_world):
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        result = chroma_admin.export_chroma_documents(
            [ChromaDocumentTarget(collection_name=sample_world["pub_col"], document_id=sample_world["pub_doc"])],
            fmt="json",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert isinstance(result, chroma_admin.ChromaExportResult)
        parsed = json.loads(result.content)
        assert result.media_type == "application/json"
        assert result.filename.endswith(".json")
        assert result.fmt == "json"
        assert result.document_count == 1
        assert result.chunk_count == 2
        assert result.skipped_count == 0
        assert parsed["format"] == "json"
        assert parsed["embeddings_included"] is False
        assert parsed["document_count"] == 1
        assert parsed["chunk_count"] == 2
        assert parsed["skipped_count"] == 0
        assert len(parsed["documents"][0]["chunks"]) == 2

        res = chroma_admin.delete_chroma_documents(
            [
                ChromaDocumentTarget(collection_name=sample_world["pub_col"], document_id=sample_world["pub_doc"]),
                ChromaDocumentTarget(collection_name=sample_world["priv_col"], document_id=sample_world["priv_doc"]),
            ]
        )
    assert res.success is True
    assert res.details["deleted_documents"] == 2
    assert res.details["deleted_vectors"] == 3


def test_structured_export_formats_and_skipped(sample_world):
    targets = [
        ChromaDocumentTarget(collection_name=sample_world["pub_col"], document_id=sample_world["pub_doc"]),
        ChromaDocumentTarget(collection_name=sample_world["priv_col"], document_id=sample_world["priv_doc"]),
        ChromaDocumentTarget(collection_name=sample_world["pub_col"], document_id="missing-doc"),
    ]
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        # JSON
        json_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="json",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        json_payload = json.loads(json_res.content)
        assert json_res.document_count == 2
        assert json_res.chunk_count == 3
        assert json_res.skipped_count == 1
        assert json_payload["embeddings_included"] is False
        assert len(json_payload["skipped"]) == 1
        assert json_payload["skipped"][0]["document_id"] == "missing-doc"

        # JSONL
        jsonl_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="jsonl",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert jsonl_res.media_type == "application/x-ndjson"
        assert jsonl_res.filename.endswith(".jsonl")
        jsonl_lines = [json.loads(line) for line in jsonl_res.content.splitlines()]
        assert len(jsonl_lines) == 2
        assert all(line["embeddings_included"] is False for line in jsonl_lines)
        assert jsonl_res.skipped_count == 1

        # CSV
        csv_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="csv",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert csv_res.media_type == "text/csv; charset=utf-8"
        assert csv_res.filename.endswith(".csv")
        rows = list(csv.reader(io.StringIO(csv_res.content)))
        assert rows[0] == [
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
        assert len(rows) == 4  # header + 3 chunks
        assert rows[1][1] == "handbook.pdf"
        assert json.loads(rows[1][10])["chunk_index"] == 0

        # Markdown
        md_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="markdown",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert md_res.media_type == "text/markdown; charset=utf-8"
        assert md_res.filename.endswith(".md")
        assert "# ChromaDB Export" in md_res.content
        assert "raw vector embeddings" in md_res.content.lower()
        assert "## Skipped Targets" in md_res.content
        assert "## handbook.pdf" in md_res.content
        assert "Public chunk zero content." in md_res.content

        # XML
        xml_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="xml",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert xml_res.media_type == "application/xml; charset=utf-8"
        assert xml_res.filename.endswith(".xml")
        root = ET.fromstring(xml_res.content)
        assert root.tag == "chromadb_export"
        assert root.attrib["embeddings_included"] == "false"
        assert root.attrib["document_count"] == "2"
        assert root.attrib["chunk_count"] == "3"
        assert root.attrib["skipped_count"] == "1"
        assert len(root.findall("./documents/document")) == 2
        assert len(root.findall("./documents/document/chunks/chunk")) == 3
        assert len(root.findall("./skipped/item")) == 1


@pytest.fixture
def original_files_world(tmp_path: Path):
    admin_id = uuid.UUID("11111111-1111-1111-1111-111111111111")
    other_user_id = uuid.UUID("22222222-2222-2222-2222-222222222222")

    pub_doc = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    pub_dup_doc = "dddddddd-dddd-dddd-dddd-dddddddddddd"
    admin_priv_doc = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
    other_priv_doc = "cccccccc-cccc-cccc-cccc-cccccccccccc"
    staged_doc = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee"
    missing_disk_doc = "ffffffff-ffff-ffff-ffff-ffffffffffff"

    with patch.object(settings, "UPLOAD_DIR", str(tmp_path)):
        pub_path = build_document_storage_path(admin_id, pub_doc, "handbook.pdf", visibility="public")
        Path(pub_path).write_bytes(b"%PDF-1.4 public handbook")

        pub_dup_path = build_document_storage_path(admin_id, pub_dup_doc, "handbook.pdf", visibility="public")
        Path(pub_dup_path).write_bytes(b"%PDF-1.4 second handbook")

        admin_priv_path = build_document_storage_path(admin_id, admin_priv_doc, "admin-notes.txt", visibility="private")
        Path(admin_priv_path).write_bytes(b"Admin private notes")

        other_priv_path = build_document_storage_path(other_user_id, other_priv_doc, "bob-secret.txt", visibility="private")
        Path(other_priv_path).write_bytes(b"Bob secret notes")

        staged_path = build_upload_staging_path(admin_id, staged_doc, "staged.pdf", visibility="public")
        Path(staged_path).write_bytes(b"%PDF-1.4 staged")

        missing_path = build_document_storage_path(admin_id, missing_disk_doc, "gone.pdf", visibility="public")
        # Intentionally do not create missing_path on disk.

    pub_col = FakeCollection(
        name=settings.CHROMA_PUBLIC_COLLECTION,
        metadata={"visibility": "public"},
        records=[
            {"id": "p1", "metadata": {"document_id": pub_doc, "filename": "handbook.pdf", "chunk_index": 0, "user_id": admin_id.hex}, "document": "pub 1"},
            {"id": "p2", "metadata": {"document_id": pub_dup_doc, "filename": "handbook.pdf", "chunk_index": 0, "user_id": admin_id.hex}, "document": "pub 2"},
            {"id": "p3", "metadata": {"document_id": staged_doc, "filename": "staged.pdf", "chunk_index": 0, "user_id": admin_id.hex}, "document": "staged"},
            {"id": "p4", "metadata": {"document_id": missing_disk_doc, "filename": "gone.pdf", "chunk_index": 0, "user_id": admin_id.hex}, "document": "gone"},
        ],
    )
    admin_priv_col = FakeCollection(
        name=f"user_{admin_id.hex}_private",
        metadata={"visibility": "private", "user_id": admin_id.hex},
        records=[
            {"id": "a1", "metadata": {"document_id": admin_priv_doc, "filename": "admin-notes.txt", "chunk_index": 0, "user_id": admin_id.hex}, "document": "admin private"},
        ],
    )
    other_priv_col = FakeCollection(
        name=f"user_{other_user_id.hex}_private",
        metadata={"visibility": "private", "user_id": other_user_id.hex},
        records=[
            {"id": "o1", "metadata": {"document_id": other_priv_doc, "filename": "bob-secret.txt", "chunk_index": 0, "user_id": other_user_id.hex}, "document": "bob secret"},
        ],
    )

    client = FakeChromaClient(
        {
            pub_col.name: pub_col,
            admin_priv_col.name: admin_priv_col,
            other_priv_col.name: other_priv_col,
        }
    )
    user_lookup = {
        admin_id.hex: {"email": "alice@example.com", "full_name": "Alice Admin", "role": "admin"},
        other_user_id.hex: {"email": "bob@example.com", "full_name": "Bob User", "role": "user"},
    }
    doc_lookup = {
        uuid.UUID(pub_doc).hex: {
            "user_id": str(admin_id),
            "filename": "handbook.pdf",
            "file_path": pub_path,
            "visibility": "public",
            "mime_type": "application/pdf",
            "file_size": 24,
            "status": "indexed",
            "created_at": "2026-12-20T10:00:00+00:00",
        },
        uuid.UUID(pub_dup_doc).hex: {
            "user_id": str(admin_id),
            "filename": "handbook.pdf",
            "file_path": pub_dup_path,
            "visibility": "public",
            "mime_type": "application/pdf",
            "file_size": 24,
            "status": "indexed",
            "created_at": "2026-12-21T10:00:00+00:00",
        },
        uuid.UUID(admin_priv_doc).hex: {
            "user_id": str(admin_id),
            "filename": "admin-notes.txt",
            "file_path": admin_priv_path,
            "visibility": "private",
            "mime_type": "text/plain",
            "file_size": 19,
            "status": "indexed",
            "created_at": "2026-12-22T10:00:00+00:00",
        },
        uuid.UUID(other_priv_doc).hex: {
            "user_id": str(other_user_id),
            "filename": "bob-secret.txt",
            "file_path": other_priv_path,
            "visibility": "private",
            "mime_type": "text/plain",
            "file_size": 16,
            "status": "indexed",
            "created_at": "2026-12-23T10:00:00+00:00",
        },
        uuid.UUID(staged_doc).hex: {
            "user_id": str(admin_id),
            "filename": "staged.pdf",
            "file_path": staged_path,
            "visibility": "public",
            "mime_type": "application/pdf",
            "file_size": 15,
            "status": "queued",
            "created_at": "2026-12-24T10:00:00+00:00",
        },
        uuid.UUID(missing_disk_doc).hex: {
            "user_id": str(admin_id),
            "filename": "gone.pdf",
            "file_path": missing_path,
            "visibility": "public",
            "mime_type": "application/pdf",
            "file_size": 10,
            "status": "indexed",
            "created_at": "2026-12-25T10:00:00+00:00",
        },
    }
    return {
        "upload_dir": str(tmp_path),
        "client": client,
        "admin_id": admin_id,
        "other_user_id": other_user_id,
        "pub_col": pub_col.name,
        "admin_priv_col": admin_priv_col.name,
        "other_priv_col": other_priv_col.name,
        "pub_doc": pub_doc,
        "pub_dup_doc": pub_dup_doc,
        "admin_priv_doc": admin_priv_doc,
        "other_priv_doc": other_priv_doc,
        "staged_doc": staged_doc,
        "missing_disk_doc": missing_disk_doc,
        "user_lookup": user_lookup,
        "doc_lookup": doc_lookup,
    }


def test_original_availability_and_privacy_in_list_and_detail(original_files_world):
    w = original_files_world
    with (
        patch.object(settings, "UPLOAD_DIR", w["upload_dir"]),
        patch.object(chroma_admin, "get_chroma_client", return_value=w["client"]),
    ):
        items, _, _ = chroma_admin.list_chroma_documents(
            user_lookup=w["user_lookup"],
            doc_lookup=w["doc_lookup"],
            requesting_user_id=str(w["admin_id"]),
        )
        by_id = {item.document_id: item for item in items}

        assert by_id[w["pub_doc"]].original_available is True
        assert by_id[w["pub_doc"]].original_unavailable_reason is None

        assert by_id[w["admin_priv_doc"]].original_available is True
        assert by_id[w["admin_priv_doc"]].original_unavailable_reason is None

        assert by_id[w["other_priv_doc"]].original_available is False
        assert by_id[w["other_priv_doc"]].original_unavailable_reason == (
            "Restricted: private document belongs to another user"
        )

        assert by_id[w["staged_doc"]].original_available is False
        assert by_id[w["missing_disk_doc"]].original_available is False

        detail_other = chroma_admin.get_chroma_document_detail(
            w["other_priv_col"],
            w["other_priv_doc"],
            user_lookup=w["user_lookup"],
            doc_lookup=w["doc_lookup"],
            requesting_user_id=str(w["admin_id"]),
        )
        assert detail_other.original_available is False
        assert "Restricted" in (detail_other.original_unavailable_reason or "")


def test_original_single_download_privacy_and_errors(original_files_world):
    w = original_files_world
    with (
        patch.object(settings, "UPLOAD_DIR", w["upload_dir"]),
        patch.object(chroma_admin, "get_chroma_client", return_value=w["client"]),
    ):
        # Public document succeeds
        pub_res = chroma_admin.export_chroma_documents(
            [ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["pub_doc"])],
            fmt="original",
            user_lookup=w["user_lookup"],
            doc_lookup=w["doc_lookup"],
            requesting_user_id=str(w["admin_id"]),
        )
        assert pub_res.content == b"%PDF-1.4 public handbook"
        assert pub_res.media_type == "application/pdf"
        assert pub_res.filename == "handbook.pdf"
        assert pub_res.document_count == 1
        assert pub_res.chunk_count == 0
        assert pub_res.skipped_count == 0

        # Admin's own private document succeeds
        own_res = chroma_admin.export_chroma_documents(
            [ChromaDocumentTarget(collection_name=w["admin_priv_col"], document_id=w["admin_priv_doc"])],
            fmt="original",
            user_lookup=w["user_lookup"],
            doc_lookup=w["doc_lookup"],
            requesting_user_id=str(w["admin_id"]),
        )
        assert own_res.content == b"Admin private notes"
        assert own_res.media_type == "text/plain"
        assert own_res.filename == "admin-notes.txt"

        # Another user's private document raises Forbidden
        with pytest.raises(chroma_admin.ChromaOriginalForbiddenError, match="Restricted"):
            chroma_admin.export_chroma_documents(
                [ChromaDocumentTarget(collection_name=w["other_priv_col"], document_id=w["other_priv_doc"])],
                fmt="original",
                user_lookup=w["user_lookup"],
                doc_lookup=w["doc_lookup"],
                requesting_user_id=str(w["admin_id"]),
            )

        # Missing on disk raises NotFound
        with pytest.raises(chroma_admin.ChromaOriginalNotFoundError):
            chroma_admin.export_chroma_documents(
                [ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["missing_disk_doc"])],
                fmt="original",
                user_lookup=w["user_lookup"],
                doc_lookup=w["doc_lookup"],
                requesting_user_id=str(w["admin_id"]),
            )

        # Staged file raises NotFound
        with pytest.raises(chroma_admin.ChromaOriginalNotFoundError):
            chroma_admin.export_chroma_documents(
                [ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["staged_doc"])],
                fmt="original",
                user_lookup=w["user_lookup"],
                doc_lookup=w["doc_lookup"],
                requesting_user_id=str(w["admin_id"]),
            )


def test_original_bulk_download_zip_with_manifest_and_dedup(original_files_world):
    w = original_files_world
    targets = [
        ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["pub_doc"]),
        ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["pub_dup_doc"]),
        ChromaDocumentTarget(collection_name=w["admin_priv_col"], document_id=w["admin_priv_doc"]),
        ChromaDocumentTarget(collection_name=w["other_priv_col"], document_id=w["other_priv_doc"]),
        ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["missing_disk_doc"]),
    ]
    with (
        patch.object(settings, "UPLOAD_DIR", w["upload_dir"]),
        patch.object(chroma_admin, "get_chroma_client", return_value=w["client"]),
    ):
        res = chroma_admin.export_chroma_documents(
            targets,
            fmt="original",
            user_lookup=w["user_lookup"],
            doc_lookup=w["doc_lookup"],
            requesting_user_id=str(w["admin_id"]),
        )

    assert res.media_type == "application/zip"
    assert res.filename.startswith("chromadb-originals-")
    assert res.filename.endswith(".zip")
    assert res.document_count == 3
    assert res.chunk_count == 0
    assert res.skipped_count == 2

    with zipfile.ZipFile(io.BytesIO(res.content), "r") as zf:
        names = set(zf.namelist())
        assert "manifest.json" in names
        assert "files/handbook.pdf" in names
        assert "files/handbook_2.pdf" in names
        assert "files/admin-notes.txt" in names
        assert "files/bob-secret.txt" not in names

        assert zf.read("files/handbook.pdf") == b"%PDF-1.4 public handbook"
        assert zf.read("files/handbook_2.pdf") == b"%PDF-1.4 second handbook"
        assert zf.read("files/admin-notes.txt") == b"Admin private notes"

        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert manifest["format"] == "original"
        assert manifest["requested_count"] == 5
        assert manifest["included_count"] == 3
        assert manifest["skipped_count"] == 2
        assert len(manifest["included"]) == 3
        assert len(manifest["skipped"]) == 2
        skipped_by_id = {s["document_id"]: s for s in manifest["skipped"]}
        assert "Restricted" in skipped_by_id[w["other_priv_doc"]]["reason"]
        assert "not available" in skipped_by_id[w["missing_disk_doc"]]["reason"]


@pytest.mark.asyncio
async def test_bulk_download_endpoint_headers_audit_and_error_mapping(original_files_world):
    w = original_files_world
    fake_admin = SimpleNamespace(id=w["admin_id"])
    fake_request = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"))
    fake_db = object()

    with (
        patch.object(settings, "UPLOAD_DIR", w["upload_dir"]),
        patch.object(chroma_admin, "get_chroma_client", return_value=w["client"]),
        patch.object(
            admin_chroma,
            "_load_user_and_doc_lookups",
            new=AsyncMock(return_value=(w["user_lookup"], w["doc_lookup"])),
        ),
        patch.object(admin_chroma.audit_log, "record_security_event", new=AsyncMock()) as mock_audit,
    ):
        # Successful CSV download
        resp = await admin_chroma.bulk_download_documents(
            ChromaBulkDownloadRequest(
                targets=[ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["pub_doc"])],
                format="csv",
            ),
            admin=fake_admin,
            db=fake_db,
            request=fake_request,
        )
        assert resp.headers["X-Export-Format"] == "csv"
        assert resp.headers["X-Export-Document-Count"] == "1"
        assert resp.headers["X-Export-Chunk-Count"] == "1"
        assert resp.headers["X-Export-Skipped-Count"] == "0"
        assert resp.headers["Content-Disposition"].startswith('attachment; filename="chromadb-export-')
        mock_audit.assert_awaited_once()
        assert mock_audit.await_args.kwargs["event_type"] == "chromadb_documents_downloaded"

        # Forbidden single-target private doc -> 403
        with pytest.raises(HTTPException) as exc_403:
            await admin_chroma.bulk_download_documents(
                ChromaBulkDownloadRequest(
                    targets=[ChromaDocumentTarget(collection_name=w["other_priv_col"], document_id=w["other_priv_doc"])],
                    format="original",
                ),
                admin=fake_admin,
                db=fake_db,
                request=fake_request,
            )
        assert exc_403.value.status_code == 403

        # Missing single-target original file -> 404
        with pytest.raises(HTTPException) as exc_404:
            await admin_chroma.bulk_download_documents(
                ChromaBulkDownloadRequest(
                    targets=[ChromaDocumentTarget(collection_name=w["pub_col"], document_id=w["missing_disk_doc"])],
                    format="original",
                ),
                admin=fake_admin,
                db=fake_db,
                request=fake_request,
            )
        assert exc_404.value.status_code == 404


def test_content_disposition_handles_non_ascii():
    header = admin_chroma._content_disposition("تقرير-2026.pdf")
    assert header.startswith('attachment; filename="')
    assert "filename*=UTF-8''" in header


def test_integrity_report_missing_and_present(tmp_path: Path):
    missing = tmp_path / "does-not-exist.json"
    with patch.object(settings, "INTEGRITY_REPORT_PATH", str(missing)):
        assert chroma_admin.get_latest_integrity_report().available is False

    present = tmp_path / "integrity.json"
    present.write_text(
        json.dumps({"generated_at": "2026-12-24T10:00:00Z", "issues": [{"severity": "critical"}]}),
        encoding="utf-8",
    )
    with patch.object(settings, "INTEGRITY_REPORT_PATH", str(present)):
        report = chroma_admin.get_latest_integrity_report()
    assert report.available is True
    assert report.issues_count == 1
    assert report.critical_count == 1


def test_export_documents_with_chunk_ids_filters_and_skips(sample_world):
    targets = [
        ChromaDocumentTarget(
            collection_name=sample_world["pub_col"],
            document_id=sample_world["pub_doc"],
            chunk_ids=["p-1"],
        ),
        ChromaDocumentTarget(
            collection_name=sample_world["priv_col"],
            document_id=sample_world["priv_doc"],
            chunk_ids=["nonexistent-chunk"],
        ),
    ]
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        # JSON
        json_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="json",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        json_payload = json.loads(json_res.content)
        assert json_res.document_count == 1
        assert json_res.chunk_count == 1
        assert json_res.skipped_count == 1
        assert len(json_payload["documents"]) == 1
        assert json_payload["documents"][0]["chunk_count"] == 1
        assert [c["chunk_id"] for c in json_payload["documents"][0]["chunks"]] == ["p-1"]
        assert json_payload["skipped"] == [
            {
                "collection_name": sample_world["priv_col"],
                "document_id": sample_world["priv_doc"],
                "reason": "No matching chunks found",
            }
        ]

        # CSV
        csv_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="csv",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert csv_res.document_count == 1
        assert csv_res.chunk_count == 1
        assert csv_res.skipped_count == 1
        rows = list(csv.reader(io.StringIO(csv_res.content)))
        assert len(rows) == 2  # header + 1 matched chunk
        assert rows[1][8] == "p-1"
        assert rows[1][9] == "Public chunk one content."

        # Markdown
        md_res = chroma_admin.export_chroma_documents(
            targets,
            fmt="markdown",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert md_res.document_count == 1
        assert md_res.chunk_count == 1
        assert md_res.skipped_count == 1
        assert "- **Chunk count:** 1" in md_res.content
        assert "Public chunk one content." in md_res.content
        assert "Public chunk zero content." not in md_res.content
        assert "No matching chunks found" in md_res.content


def test_delete_documents_with_chunk_ids_deletes_only_targeted_chunks(sample_world):
    with patch.object(chroma_admin, "get_chroma_client", return_value=sample_world["client"]):
        res = chroma_admin.delete_chroma_documents(
            [
                ChromaDocumentTarget(
                    collection_name=sample_world["pub_col"],
                    document_id=sample_world["pub_doc"],
                    chunk_ids=["p-0", "missing-id"],
                ),
            ]
        )
        assert res.success is True
        assert res.details["deleted_documents"] == 1
        assert res.details["deleted_vectors"] == 1
        assert res.details["failed_count"] == 0

        # Verify p-1 of the same document is untouched
        detail = chroma_admin.get_chroma_document_detail(
            sample_world["pub_col"],
            sample_world["pub_doc"],
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        assert detail.chunk_count == 1
        assert [c.chunk_id for c in detail.chunks] == ["p-1"]

        # Verify error when no chunk_ids match
        miss = chroma_admin.delete_chroma_documents(
            [
                ChromaDocumentTarget(
                    collection_name=sample_world["pub_col"],
                    document_id=sample_world["pub_doc"],
                    chunk_ids=["p-0", "does-not-exist"],
                ),
            ]
        )
        assert miss.success is False
        assert miss.details["deleted_documents"] == 0
        assert miss.details["deleted_vectors"] == 0
        assert miss.details["failed_count"] == 1
        assert miss.details["errors"] == [
            {
                "collection_name": sample_world["pub_col"],
                "document_id": sample_world["pub_doc"],
                "error": "No matching chunks found.",
            }
        ]
