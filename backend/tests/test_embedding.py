from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.app.core.config import settings
from backend.app.services import document_ingest, embedding
from backend.app.services.embedding import EmbeddingError, embed_texts
from backend.app.services.ocr_merge import Segment


def _vector(value: float = 1.0, size: int | None = None) -> list[float]:
    return [value] * (settings.CHROMA_EMBEDDING_DIM if size is None else size)


def _mock_client(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    async_client = httpx.AsyncClient
    monkeypatch.setattr(
        embedding.httpx,
        "AsyncClient",
        lambda **kwargs: async_client(transport=transport, **kwargs),
    )


@pytest.fixture(autouse=True)
def embedding_settings(monkeypatch):
    monkeypatch.setattr(settings, "EMBEDDING_BATCH_SIZE", 32)
    monkeypatch.setattr(settings, "EMBEDDING_MAX_RETRIES", 3)
    monkeypatch.setattr(settings, "EMBEDDING_RETRY_BASE_DELAY", 0.5)
    monkeypatch.setattr(settings, "CHROMA_EMBEDDING_DIM", 768)
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test")


@pytest.mark.asyncio
async def test_seventy_five_texts_use_three_batches_and_preserve_order(monkeypatch) -> None:
    batch_sizes = []

    def handler(request: httpx.Request) -> httpx.Response:
        inputs = request.read()
        import json

        payload = json.loads(inputs)
        batch_sizes.append(len(payload["input"]))
        return httpx.Response(
            200,
            json={
                "embeddings": [
                    _vector(float(int(text.removeprefix("text-"))))
                    for text in payload["input"]
                ]
            },
        )

    _mock_client(monkeypatch, handler)
    texts = [f"text-{index}" for index in range(75)]

    result = await embed_texts(texts)

    assert batch_sizes == [32, 32, 11]
    assert [vector[0] for vector in result] == [float(i) for i in range(75)]


@pytest.mark.asyncio
async def test_retry_succeeds_after_two_server_failures(monkeypatch) -> None:
    calls = 0
    sleep = AsyncMock()
    monkeypatch.setattr(embedding.asyncio, "sleep", sleep)

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls < 3:
            return httpx.Response(503)
        return httpx.Response(200, json={"embeddings": [_vector()]})

    _mock_client(monkeypatch, handler)

    assert await embed_texts(["hello"]) == [_vector()]
    assert calls == 3
    assert [call.args[0] for call in sleep.await_args_list] == [0.5, 1.0]


@pytest.mark.asyncio
async def test_retry_gives_up_after_max_retries(monkeypatch) -> None:
    calls = 0
    monkeypatch.setattr(embedding.asyncio, "sleep", AsyncMock())

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(503)

    _mock_client(monkeypatch, handler)
    monkeypatch.setattr(settings, "EMBEDDING_MAX_RETRIES", 2)

    with pytest.raises(EmbeddingError, match="after 2 retries"):
        await embed_texts(["hello"])
    assert calls == 3


@pytest.mark.asyncio
async def test_connection_error_retries_and_can_succeed(monkeypatch) -> None:
    calls = 0
    monkeypatch.setattr(embedding.asyncio, "sleep", AsyncMock())

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls < 3:
            raise httpx.ConnectError("connection refused", request=request)
        return httpx.Response(200, json={"embeddings": [_vector()]})

    _mock_client(monkeypatch, handler)

    assert await embed_texts(["hello"]) == [_vector()]
    assert calls == 3


@pytest.mark.asyncio
async def test_client_error_is_not_retried(monkeypatch) -> None:
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(400, text="invalid request")

    _mock_client(monkeypatch, handler)
    sleep = AsyncMock()
    monkeypatch.setattr(embedding.asyncio, "sleep", sleep)

    with pytest.raises(EmbeddingError, match="400"):
        await embed_texts(["hello"])

    assert calls == ["/api/embed", "/api/embeddings"]
    sleep.assert_not_awaited()


@pytest.mark.asyncio
async def test_wrong_vector_dimension_raises_embedding_error(monkeypatch) -> None:
    _mock_client(
        monkeypatch,
        lambda request: httpx.Response(
            200,
            json={"embeddings": [_vector(size=12)]},
        ),
    )

    with pytest.raises(EmbeddingError, match="12 dimensions; expected 768"):
        await embed_texts(["hello"])


@pytest.mark.asyncio
async def test_document_ingest_metadata_contains_embedding_model(monkeypatch) -> None:
    import uuid
    from pathlib import Path
    from backend.app.services.storage_paths import build_storage_path

    captured = {}
    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    file_path = build_storage_path(user_id, document_id, "document.txt")
    Path(file_path).write_bytes(b"text")
    document = SimpleNamespace(
        id=document_id,
        user_id=user_id,
        visibility="private",
        file_path=file_path,
        filename="document.txt",
        mime_type="text/plain",
        status="pending",
        error_message=None,
    )
    database_chunks = []

    async def replace_chunks(_statement):
        database_chunks.clear()

    db = SimpleNamespace(
        commit=AsyncMock(),
        refresh=AsyncMock(),
        execute=replace_chunks,
        add_all=database_chunks.extend,
    )
    embedded = {}

    async def embed_texts(texts):
        embedded["texts"] = list(texts)
        return [_vector() for _ in texts]

    monkeypatch.setattr(document_ingest.asyncio, "to_thread", AsyncMock(return_value="text"))
    # The fake to_thread returns text for every call, so skip the preview step (AL-376).
    monkeypatch.setattr(document_ingest, "build_safe_preview", AsyncMock(return_value=None))
    monkeypatch.setattr(document_ingest, "store_safe_preview", AsyncMock())
    monkeypatch.setattr(document_ingest.near_duplicate, "shingles", lambda text: [])
    monkeypatch.setattr(document_ingest, "split_text", lambda text: ["chunk"])
    monkeypatch.setattr(document_ingest, "embed_texts", embed_texts)
    monkeypatch.setattr(
        document_ingest,
        "upsert_chunks",
        lambda **kwargs: captured.update(kwargs),
    )
    monkeypatch.setattr(settings, "EMBEDDING_MODEL_VERSION", "nomic-embed-text:v1.5")

    await document_ingest.index_document(db, document)

    assert captured["metadatas"][0]["embedding_model"] == "nomic-embed-text:v1.5"
    assert embedded["texts"] == ["Document: document.txt\nchunk"]
    metadata = captured["metadatas"][0]
    assert {
        key: metadata[key]
        for key in ("document_id", "section", "page", "position", "context_summary")
    } == {
        "document_id": str(document_id),
        "section": "",
        "page": 0,
        "position": 0,
        "context_summary": "document.txt — page 0",
    }
    assert len(database_chunks) == 1
    row = database_chunks[0]
    assert (row.document_id, row.chunk_index, row.page, row.section, row.context_summary) == (
        document_id,
        0,
        0,
        None,
        "document.txt — page 0",
    )
    assert row.content == "chunk" and row.chroma_id == metadata["chunk_id"]


@pytest.mark.asyncio
async def test_ingest_uses_parser_heading_for_ocr_context(monkeypatch) -> None:
    import uuid
    from pathlib import Path
    from backend.app.services.storage_paths import build_storage_path

    captured = {}
    database_chunks = []
    user_id, document_id = uuid.uuid4(), uuid.uuid4()
    file_path = build_storage_path(user_id, document_id, "report.pdf")
    Path(file_path).write_bytes(b"pdf")
    document = SimpleNamespace(
        id=document_id,
        user_id=user_id,
        visibility="private",
        file_path=file_path,
        filename="report.pdf",
        mime_type="application/pdf",
        status="pending",
        error_message=None,
    )

    async def replace_chunks(_statement):
        database_chunks.clear()

    db = SimpleNamespace(
        commit=AsyncMock(),
        refresh=AsyncMock(),
        execute=replace_chunks,
        add_all=database_chunks.extend,
    )

    async def embed_texts(texts):
        captured["texts"] = list(texts)
        return [_vector() for _ in texts]

    async def extract_content(*args):
        return "OCR text", [
            Segment(
                "ocr",
                "OCR text",
                page=2,
                section="Results",
                parent_heading="Chapter 1",
            )
        ]

    monkeypatch.setattr(document_ingest, "_extract_document_content", extract_content)
    monkeypatch.setattr(document_ingest.near_duplicate, "shingles", lambda text: [])
    monkeypatch.setattr(document_ingest, "embed_texts", embed_texts)
    monkeypatch.setattr(
        document_ingest,
        "upsert_chunks",
        lambda **kwargs: captured.update(kwargs),
    )

    await document_ingest.index_document(db, document)

    assert captured["texts"] == [
        "Document: report.pdf | Section: Results | Source: image (picture, screenshot or diagram)\n"
        "Text read from the image by OCR:\nOCR text"
    ]
    metadata = captured["metadatas"][0]
    assert metadata["section"] == "Results"
    assert metadata["page"] == 2
    assert metadata["position"] == 0
    assert metadata["context_summary"] == "Chapter 1 > Results"
    row = database_chunks[0]
    assert row.source_type == "ocr"
    assert (row.document_id, row.chunk_index, row.page, row.section, row.context_summary) == (
        document_id,
        0,
        2,
        "Results",
        "Chapter 1 > Results",
    )


@pytest.mark.asyncio
async def test_empty_text_list_returns_empty_without_http(monkeypatch) -> None:
    def unexpected_client(**kwargs):
        raise AssertionError("HTTP client should not be created")

    monkeypatch.setattr(embedding.httpx, "AsyncClient", unexpected_client)

    assert await embed_texts([]) == []


@pytest.mark.asyncio
async def test_dropped_connection_becomes_embedding_error(monkeypatch) -> None:
    """A mid-response disconnect (not a ConnectError/timeout) must not escape as httpx.ReadError,
    otherwise index_document never marks the document failed."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadError("connection reset by peer", request=request)

    _mock_client(monkeypatch, handler)
    with pytest.raises(EmbeddingError, match="embedding service is unavailable"):
        await embed_texts(["hello"])
