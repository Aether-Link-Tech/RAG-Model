"""Unit tests for the admin ChromaDB service and endpoints."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

from backend.app.core.config import settings
from backend.app.services import chroma_admin
from backend.app.schemas.chroma_admin import ChromaDocumentTarget


class FakeCollection:
    def __init__(self, name: str, metadata: dict, records: list[dict]):
        self.name = name
        self.metadata = metadata
        self._records = list(records)

    def count(self) -> int:
        return len(self._records)

    def get(self, *, limit=None, offset=0, where=None, include=None):
        rows = self._records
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
        payload, media_type, fname = chroma_admin.export_chroma_documents(
            [ChromaDocumentTarget(collection_name=sample_world["pub_col"], document_id=sample_world["pub_doc"])],
            fmt="json",
            user_lookup=sample_world["user_lookup"],
            doc_lookup=sample_world["doc_lookup"],
        )
        parsed = json.loads(payload)
        assert media_type == "application/json"
        assert fname.endswith(".json")
        assert parsed["document_count"] == 1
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
