import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from backend.app.core.config import settings
from backend.app.db.chroma import get_private_collection, get_public_collection
from backend.app.services import document_ingest
from backend.app.services.vector_store import (
    cleanup_stale_document_chunks,
    delete_document_chunks,
    upsert_chunks,
)
from backend.app.services.ocr_merge import Segment
from backend.tests.conftest import fake_embed


class FakeIndexSession:
    def __init__(self):
        self.chunks = []

    async def commit(self):
        pass

    async def refresh(self, instance):
        pass

    async def execute(self, statement):
        self.chunks.clear()

    def add_all(self, rows):
        self.chunks.extend(rows)


def _insert(user_id, document_id, index, text, *, visibility="private"):
    chunk_id = f"{document_id}:{index}"
    upsert_chunks(
        user_id=user_id,
        ids=[chunk_id],
        embeddings=[fake_embed(text)],
        documents=[text],
        metadatas=[
            {
                "document_id": str(document_id),
                "chunk_id": chunk_id,
                "chunk_index": index,
            }
        ],
        visibility=visibility,
    )
    return chunk_id


def test_upsert_overwrites_existing_chunk(chroma_client):
    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    chunk_id = _insert(user_id, document_id, 0, "old content")
    _insert(user_id, document_id, 0, "replacement content")

    stored = get_private_collection(user_id).get(ids=[chunk_id], include=["documents"])
    assert stored["documents"] == ["replacement content"]


async def test_reindex_with_fewer_chunks_removes_stale_chunks(
    chroma_client, monkeypatch
):
    from pathlib import Path
    from backend.app.services.storage_paths import build_storage_path

    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    file_path = build_storage_path(user_id, document_id, "document.txt")
    Path(file_path).write_bytes(b"content")
    document = SimpleNamespace(
        user_id=user_id,
        id=document_id,
        status="uploaded",
        error_message=None,
        file_path=file_path,
        mime_type="text/plain",
        filename="document.txt",
        visibility="private",
    )

    extracted_text = iter(("long version", "short version"))
    monkeypatch.setattr(
        document_ingest,
        "extract_text",
        lambda *args, **kwargs: next(extracted_text),
    )
    monkeypatch.setattr(
        document_ingest,
        "split_text",
        lambda text: (
            ["first chunk", "second chunk"]
            if text == "long version"
            else ["first chunk"]
        ),
    )

    async def fake_embed_texts(texts):
        return _fake_embeddings(texts)

    monkeypatch.setattr(document_ingest, "embed_texts", fake_embed_texts)
    monkeypatch.setattr(document_ingest.near_duplicate, "shingles", lambda text: set())
    monkeypatch.setattr(settings, "OCR_ENABLED", False)

    db = FakeIndexSession()
    await document_ingest.index_document(db, document)
    collection = get_private_collection(user_id)
    assert set(collection.get()["ids"]) == {
        f"{document_id}:0",
        f"{document_id}:1",
    }

    await document_ingest.index_document(db, document)
    stored = collection.get(include=["metadatas", "documents"])
    assert stored["ids"] == [f"{document_id}:0"]
    assert stored["metadatas"][0]["chunk_id"] == stored["ids"][0]
    assert [row.chunk_index for row in db.chunks] == [0]
    assert [row.content for row in db.chunks] == ["first chunk"]


def _fake_embeddings(texts):
    return [fake_embed(text) for text in texts]


async def test_inactive_user_is_rejected_before_document_processing(monkeypatch):
    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    document = SimpleNamespace(
        user_id=user_id,
        id=document_id,
        visibility="private",
        file_path="unused.txt",
        filename="unused.txt",
    )
    db = FakeIndexSession()
    active_check = AsyncMock(return_value=False)
    resolve_path = Mock()
    parse = Mock()
    embed = AsyncMock()
    chroma_upsert = Mock()
    monkeypatch.setattr(document_ingest, "is_user_active_for_indexing", active_check)
    monkeypatch.setattr(document_ingest, "resolve_document_file_path", resolve_path)
    monkeypatch.setattr(document_ingest, "extract_text", parse)
    monkeypatch.setattr(document_ingest, "embed_texts", embed)
    monkeypatch.setattr(document_ingest, "upsert_chunks", chroma_upsert)

    with pytest.raises(document_ingest.UserQuarantinedError):
        await document_ingest.index_document(db, document)

    active_check.assert_awaited_once_with(db, user_id)
    resolve_path.assert_not_called()
    parse.assert_not_called()
    embed.assert_not_awaited()
    chroma_upsert.assert_not_called()


@pytest.mark.parametrize("visibility", ["private", "public"])
def test_stale_cleanup_is_scoped_to_owner_document_and_visibility(
    chroma_client, visibility
):
    user_id, other_user_id = uuid.uuid4(), uuid.uuid4()
    document_id, other_document_id, other_user_document_id = (
        uuid.uuid4(),
        uuid.uuid4(),
        uuid.uuid4(),
    )
    kept_id = _insert(user_id, document_id, 0, "kept", visibility=visibility)
    _insert(user_id, document_id, 1, "stale", visibility=visibility)
    other_document_chunk = _insert(
        user_id, other_document_id, 0, "other document", visibility=visibility
    )
    other_user_chunk = _insert(
        other_user_id,
        other_user_document_id,
        0,
        "other owner",
        visibility=visibility,
    )

    cleanup_stale_document_chunks(
        user_id=user_id,
        document_id=document_id,
        chunk_ids=[kept_id],
        visibility=visibility,
    )

    collection = (
        get_private_collection(user_id)
        if visibility == "private"
        else get_public_collection()
    )
    remaining = set(collection.get()["ids"])
    expected_ids = {kept_id, other_document_chunk}
    if visibility == "public":
        expected_ids.add(other_user_chunk)
    assert remaining == expected_ids
    kept = collection.get(ids=[kept_id], include=["metadatas"])
    assert kept["metadatas"][0]["user_id"] == user_id.hex

    if visibility == "private":
        assert get_private_collection(other_user_id).get()["ids"] == [other_user_chunk]


@pytest.mark.parametrize("visibility", ["private", "public"])
def test_delete_document_chunks_removes_all_document_chunks(
    chroma_client, visibility
):
    user_id = uuid.uuid4()
    document_id, other_document_id = uuid.uuid4(), uuid.uuid4()
    target_ids = {
        _insert(user_id, document_id, 0, "first", visibility=visibility),
        _insert(user_id, document_id, 1, "second", visibility=visibility),
    }
    other_id = _insert(user_id, other_document_id, 0, "keep", visibility=visibility)

    delete_document_chunks(
        user_id=user_id,
        document_id=document_id,
        visibility=visibility,
    )

    collection = (
        get_private_collection(user_id)
        if visibility == "private"
        else get_public_collection()
    )
    assert set(collection.get()["ids"]) == {other_id}
    assert not (target_ids & set(collection.get()["ids"]))


async def test_ingested_chunk_id_metadata_matches_chroma_id(chroma_client, monkeypatch):
    from pathlib import Path
    from backend.app.services.storage_paths import build_storage_path

    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    file_path = build_storage_path(user_id, document_id, "document.txt")
    Path(file_path).write_bytes(b"content")
    document = SimpleNamespace(
        user_id=user_id,
        id=document_id,
        status="uploaded",
        error_message=None,
        file_path=file_path,
        mime_type="text/plain",
        filename="document.txt",
        visibility="private",
    )
    monkeypatch.setattr(document_ingest, "extract_text", lambda *args, **kwargs: "content")
    monkeypatch.setattr(document_ingest, "split_text", lambda text: ["chunk"])

    async def fake_embed_texts(texts):
        return _fake_embeddings(texts)

    monkeypatch.setattr(document_ingest, "embed_texts", fake_embed_texts)
    monkeypatch.setattr(document_ingest.near_duplicate, "shingles", lambda text: set())
    monkeypatch.setattr(settings, "OCR_ENABLED", False)

    db = FakeIndexSession()
    await document_ingest.index_document(db, document)

    stored = get_private_collection(user_id).get(include=["metadatas"])
    assert stored["metadatas"][0]["chunk_id"] == stored["ids"][0]
    assert stored["metadatas"][0]["document_id"] == str(document_id)
    assert stored["metadatas"][0]["chunk_index"] == 0
    assert stored["metadatas"][0]["position"] == 0
    assert stored["metadatas"][0]["page"] == 0
    assert stored["metadatas"][0]["section"] == ""
    assert stored["metadatas"][0]["context_summary"] == "document.txt — page 0"
    assert db.chunks[0].section is None
    assert db.chunks[0].context_summary == "document.txt — page 0"


@pytest.mark.parametrize(
    "section,parent_heading,chroma_section,context_summary",
    [
        ("Results", "Chapter 1", "Results", "Chapter 1 > Results"),
        (None, None, "", "guide.pdf — page 2"),
    ],
)
async def test_ingested_heading_and_missing_heading_metadata_match_database_and_chroma(
    chroma_client, monkeypatch, section, parent_heading, chroma_section, context_summary
):
    from pathlib import Path
    from backend.app.services.storage_paths import build_storage_path

    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    file_path = build_storage_path(user_id, document_id, "guide.pdf")
    Path(file_path).write_bytes(b"pdf")
    document = SimpleNamespace(
        user_id=user_id,
        id=document_id,
        status="uploaded",
        error_message=None,
        file_path=file_path,
        mime_type="application/pdf",
        filename="guide.pdf",
        visibility="private",
    )

    async def extract_content(*args):
        return "Results content", [
            Segment(
                "text",
                "Results content",
                page=2,
                section=section,
                parent_heading=parent_heading,
            )
        ]

    async def embed_texts(texts):
        return _fake_embeddings(texts)

    monkeypatch.setattr(document_ingest, "_extract_document_content", extract_content)
    monkeypatch.setattr(document_ingest, "embed_texts", embed_texts)
    monkeypatch.setattr(document_ingest.near_duplicate, "shingles", lambda text: set())

    db = FakeIndexSession()
    await document_ingest.index_document(db, document)

    stored = get_private_collection(user_id).get(
        ids=[f"{document_id}:0"], include=["metadatas"]
    )
    metadata = stored["metadatas"][0]
    assert metadata["section"] == chroma_section
    assert metadata["page"] == 2
    assert metadata["position"] == 0
    assert metadata["context_summary"] == context_summary
    row = db.chunks[0]
    assert (row.document_id, row.chunk_index, row.page, row.section, row.context_summary) == (
        document_id,
        0,
        2,
        section,
        context_summary,
    )


def test_rename_document_chunks_scopes_by_owner_visibility_and_document(chroma_client):
    from backend.app.services.vector_store import rename_document_chunks

    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    doc_id, other_doc_id = uuid.uuid4(), uuid.uuid4()

    priv_id = _insert(user_a, doc_id, 0, "private text", visibility="private")
    pub_id = _insert(user_a, doc_id, 0, "public text", visibility="public")
    other_pub_id = _insert(user_b, other_doc_id, 0, "other public text", visibility="public")

    # Seed a mis-tagged chunk (same owner + doc_id, wrong visibility) directly in the
    # private collection to prove the `where` clause itself enforces `visibility`.
    mis_tagged_id = f"{doc_id}:99"
    get_private_collection(user_a).upsert(
        ids=[mis_tagged_id],
        embeddings=[fake_embed("mis-tagged")],
        documents=["mis-tagged"],
        metadatas=[{
            "user_id": user_a.hex,
            "visibility": "public",
            "document_id": str(doc_id),
            "filename": "original.txt",
        }],
    )

    rename_document_chunks(
        user_id=user_a,
        document_id=doc_id,
        filename="renamed.txt",
        visibility="private",
    )

    priv_col = get_private_collection(user_a)
    assert priv_col.get(ids=[priv_id], include=["metadatas"])["metadatas"][0]["filename"] == "renamed.txt"
    assert priv_col.get(ids=[mis_tagged_id], include=["metadatas"])["metadatas"][0]["filename"] == "original.txt"

    pub_stored = get_public_collection().get(ids=[pub_id, other_pub_id], include=["metadatas"])
    for meta in pub_stored["metadatas"]:
        assert meta.get("filename") != "renamed.txt"
