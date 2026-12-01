"""FR-024 Hybrid Fusion through POST /api/v1/retrieval/query.

AL-224: the search mode parameter. AL-226: hybrid latency (RUN_BENCHMARKS=1).

Needs PostgreSQL (DATABASE_URL, migrated to head). Chroma and Ollama are replaced
by an in-memory client and deterministic fake embeddings.
"""
from __future__ import annotations

import io
import os
import random
import statistics
import time

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.api.v1 import retrieval as retrieval_api
from backend.app.core.security import create_access_token
from backend.app.models.user import User
from backend.app.services.document_ingest import index_document
from backend.app.services.embedding import EmbeddingError
from backend.app.services.keyword_search import clear_keyword_index_cache
from backend.tests.conftest import test_engine

SEARCH = "/api/v1/retrieval/query"


@pytest_asyncio.fixture(autouse=True)
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable, skipping hybrid search tests: {exc}")


@pytest.fixture(autouse=True)
def real_vector_ops(monkeypatch, chroma_client, fake_embeddings):
    monkeypatch.setattr(documents_api, "index_document", index_document)
    clear_keyword_index_cache()
    yield
    clear_keyword_index_cache()


def _headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


async def _upload(client, user: User, content: str, name: str, visibility: str = "private"):
    response = await client.post(
        "/api/v1/documents", headers=_headers(user),
        files={"file": (name, io.BytesIO(content.encode()), "text/plain")}, data={"visibility": visibility},
    )
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "indexed", response.json()


async def _search(client, user: User, query: str, **extra) -> dict:
    response = await client.post(SEARCH, headers=_headers(user), json={"query": query, **extra})
    assert response.status_code == 200, response.text
    return response.json()


async def _corpus(client, user: User) -> None:
    await _upload(client, user, "error code QX-7731 means the coolant pump failed", "pump.txt")
    await _upload(client, user, "routine maintenance schedule for laboratory equipment", "schedule.txt")
    await _upload(client, user, "cafeteria lunch menu with soup and salad", "menu.txt")


async def test_default_mode_is_semantic(async_client, test_user: User):
    await _corpus(async_client, test_user)
    body = await _search(async_client, test_user, "coolant pump", top_k=3)
    assert body["mode"] == "semantic"
    assert [hit["semantic_rank"] for hit in body["results"]] == [1, 2, 3]
    assert all(hit["keyword_rank"] is None and hit["distance"] is not None for hit in body["results"])


async def test_keyword_mode_needs_no_embedding_model(async_client, test_user: User, monkeypatch):
    await _corpus(async_client, test_user)

    async def no_model(_):
        raise EmbeddingError("model down")

    monkeypatch.setattr(retrieval_api, "embed_query", no_model)
    body = await _search(async_client, test_user, "QX-7731", mode="keyword")
    assert [hit["filename"] for hit in body["results"]] == ["pump.txt"]
    assert body["results"][0]["matched_terms"] == ["qx-7731"]
    assert body["results"][0]["distance"] is None

    for mode in ("semantic", "hybrid"):
        response = await async_client.post(
            SEARCH, headers=_headers(test_user), json={"query": "QX-7731", "mode": mode}
        )
        assert response.status_code == 503


async def test_hybrid_puts_chunk_found_by_both_first(async_client, test_user: User):
    await _corpus(async_client, test_user)
    body = await _search(async_client, test_user, "coolant pump QX-7731", mode="hybrid", top_k=3)

    first = body["results"][0]
    assert first["filename"] == "pump.txt"
    assert first["semantic_rank"] == 1 and first["keyword_rank"] == 1
    assert first["score"] == pytest.approx(2 / 61, abs=1e-6)
    scores = [hit["score"] for hit in body["results"]]
    assert scores == sorted(scores, reverse=True)
    assert [hit["rank"] for hit in body["results"]] == [1, 2, 3]
    assert len({hit["chroma_id"] for hit in body["results"]}) == 3
    assert all("user_id" not in hit["metadata"] for hit in body["results"])


@pytest.mark.parametrize("mode", ["keyword", "hybrid"])
async def test_other_users_private_chunks_never_appear(async_client, test_user: User, test_user_2: User, mode):
    await _corpus(async_client, test_user)
    await _upload(async_client, test_user_2, "shared visitor parking rules", "parking.txt", "public")

    body = await _search(async_client, test_user_2, "coolant pump QX-7731 parking", mode=mode, top_k=50)
    assert [hit["filename"] for hit in body["results"]] == ["parking.txt"]
    assert body["private_collection_hit"] is False


async def test_unknown_mode_is_rejected(async_client, test_user: User):
    response = await async_client.post(SEARCH, headers=_headers(test_user), json={"query": "x y", "mode": "magic"})
    assert response.status_code == 422


@pytest.mark.skipif(
    os.getenv("RUN_BENCHMARKS") != "1",
    reason="set RUN_BENCHMARKS=1 to run the hybrid search latency benchmark",
)
async def test_hybrid_search_p95_latency(async_client, test_user: User):
    """End-to-end API latency over 20 documents with fake embeddings; budget HYBRID_P95_BUDGET_MS."""
    rng = random.Random(11)
    words = [f"term{n}" for n in range(2000)]
    for index in range(20):
        await _upload(async_client, test_user, " ".join(rng.choice(words) for _ in range(400)), f"b{index}.txt")

    await _search(async_client, test_user, "term1 term2", mode="hybrid")  # builds the keyword index
    timings = []
    for _ in range(50):
        query = f"{rng.choice(words)} {rng.choice(words)}"
        started = time.perf_counter()
        await _search(async_client, test_user, query, mode="hybrid", top_k=10)
        timings.append((time.perf_counter() - started) * 1000)
    timings.sort()
    p95 = timings[int(len(timings) * 0.95) - 1]
    print(f"\nhybrid search: median {statistics.median(timings):.1f} ms, p95 {p95:.1f} ms")
    assert p95 < float(os.getenv("HYBRID_P95_BUDGET_MS", "700"))
