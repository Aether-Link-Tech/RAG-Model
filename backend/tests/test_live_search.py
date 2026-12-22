"""FR-097 Live search: results while the user types (AL-407, AL-410).

POST /api/v1/retrieval/live returns the best passage of each of the caller's own and
public documents. The last word may be half typed. Isolation: never another user's
private document. Latency with RUN_BENCHMARKS=1.

API tests need PostgreSQL (DATABASE_URL, migrated to head). Chroma and Ollama are
replaced by an in-memory client and deterministic fake embeddings.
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
from backend.app.api.v1 import live_search as live_search_api
from backend.app.core.config import settings
from backend.app.core.security import create_access_token
from backend.app.models.user import User
from backend.app.services import vector_store
from backend.app.services.document_ingest import index_document
from backend.app.services.embedding import EmbeddingError
from backend.app.services.keyword_search import Bm25Index, clear_keyword_index_cache
from backend.app.services.vector_store import RetrievedChunk
from backend.tests.conftest import fake_embed, test_engine

LIVE = "/api/v1/retrieval/live"


# ============================================================ helpers without a database

def _chunk(chroma_id: str, text_: str) -> RetrievedChunk:
    return RetrievedChunk(chroma_id, text_, 0.0, {}, "private")


def test_completion_lists_words_with_the_prefix_most_common_first():
    index = Bm25Index([
        _chunk("a", "handbook for new staff"),
        _chunk("b", "the handbook and the handball rules"),
        _chunk("c", "hand washing poster"),
    ])
    assert index.complete("handb") == ["handbook", "handball"]
    assert index.complete("hand") == ["handbook", "hand", "handball"]  # by document count, then A-Z
    assert index.complete("zzz") == []
    assert index.complete("") == []


def test_completion_is_capped():
    index = Bm25Index([_chunk("a", " ".join(f"alpha{n}" for n in range(40)))])
    assert len(index.complete("alpha")) == 20


def test_snippet_starts_near_the_first_match_and_cuts_at_words():
    passage = ("intro " * 60) + "the annual leave policy gives twenty days " + ("outro " * 60)
    result = live_search_api.snippet(passage, ["leave"], width=120)
    assert "annual leave policy" in result
    assert result.startswith("…") and result.endswith("…")
    assert len(result) <= 122
    words = set(result.strip("…").split())
    assert words <= {"intro", "the", "annual", "leave", "policy", "gives", "twenty", "days", "outro"}  # whole words only


def test_snippet_keeps_short_text_and_starts_at_the_top_without_matches():
    assert live_search_api.snippet("  short\n passage  ", ["x"]) == "short passage"
    long_text = "word " * 100
    assert live_search_api.snippet(long_text, [], width=50).startswith("word word")


# ============================================================ API (PostgreSQL)

@pytest_asyncio.fixture
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable, skipping live search API tests: {exc}")


@pytest.fixture
def api(require_postgres, monkeypatch, chroma_client, fake_embeddings):
    monkeypatch.setattr(documents_api, "index_document", index_document)
    monkeypatch.setattr(documents_api, "delete_document_chunks", vector_store.delete_document_chunks)
    clear_keyword_index_cache()
    yield
    clear_keyword_index_cache()


def _headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


async def _upload(client, user: User, content: bytes, *, name: str, visibility: str = "private"):
    response = await client.post(
        "/api/v1/documents",
        headers=_headers(user),
        files={"file": (name, io.BytesIO(content), "text/plain")},
        data={"visibility": visibility},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "indexed", body
    return body


async def _live(client, user: User, query: str, **extra):
    response = await client.post(LIVE, headers=_headers(user), json={"query": query, **extra})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize(
    "body",
    [{"query": ""}, {"query": "   "}, {"query": "x" * 201}, {"query": "ok", "limit": 0}, {"query": "ok", "limit": 11}],
)
async def test_invalid_requests_are_rejected(api, async_client, test_user: User, body):
    response = await async_client.post(LIVE, headers=_headers(test_user), json=body)
    assert response.status_code == 422


async def test_requires_authentication(api, async_client):
    assert (await async_client.post(LIVE, json={"query": "anything"})).status_code == 401


async def test_half_typed_word_finds_the_document(api, async_client, test_user: User):
    uploaded = await _upload(async_client, test_user, b"employee handbook: annual leave and sick days", name="handbook.txt")
    await _upload(async_client, test_user, b"kitchen cleaning rota", name="rota.txt")

    body = await _live(async_client, test_user, "handb")
    assert body["mode"] == "hybrid"
    hit = body["results"][0]
    assert hit["filename"] == "handbook.txt"
    # Anything else was found by meaning only (the 16-dim test embeddings collide easily).
    assert all(not other["matched_terms"] for other in body["results"][1:])
    assert hit["document_id"] == uploaded["id"]
    assert hit["matched_terms"] == ["handbook"]
    assert "handbook" in hit["snippet"]
    assert hit["is_owner"] is True and hit["visibility"] == "private"
    assert 0 < hit["relevance"] <= 1
    assert body["took_ms"] >= 0

    # Earlier words must match in full; only the last one is completed.
    two_words = await _live(async_client, test_user, "employee hand")
    assert two_words["results"][0]["filename"] == "handbook.txt"
    assert two_words["results"][0]["matched_terms"] == ["employee", "handbook"]


async def test_short_query_uses_keyword_search_only(api, async_client, test_user: User, monkeypatch):
    await _upload(async_client, test_user, b"quarterly revenue forecast", name="forecast.txt")

    async def no_embedding(_text):
        raise AssertionError("short queries must not call the embedding model")

    monkeypatch.setattr(live_search_api, "embed_query", no_embedding)
    body = await _live(async_client, test_user, "qu")
    assert body["mode"] == "keyword"
    assert [hit["filename"] for hit in body["results"]] == ["forecast.txt"]


async def test_falls_back_to_keyword_search_when_embeddings_are_down(api, async_client, test_user: User, monkeypatch):
    await _upload(async_client, test_user, b"satellite launch schedule", name="launch.txt")

    async def embeddings_down(_text):
        raise EmbeddingError("Ollama is not reachable")

    monkeypatch.setattr(live_search_api, "embed_query", embeddings_down)
    body = await _live(async_client, test_user, "satellite laun")
    assert body["mode"] == "keyword"
    assert body["message"] == live_search_api.KEYWORD_FALLBACK_NOTE
    assert [hit["filename"] for hit in body["results"]] == ["launch.txt"]
    assert "Ollama" not in str(body)  # no internal error text


async def test_one_result_per_document_and_limit(api, async_client, test_user: User):
    anchor = await _upload(async_client, test_user, b"glacier survey part one", name="glaciers.txt")
    ids = [f"{anchor['id']}:extra{n}" for n in range(3)]
    docs = [f"glacier survey extra passage {n}" for n in range(3)]
    vector_store.upsert_chunks(
        user_id=test_user.id, ids=ids, embeddings=[fake_embed(doc) for doc in docs], documents=docs,
        metadatas=[
            {"document_id": anchor["id"], "chunk_id": chunk_id, "filename": "glaciers.txt", "chunk_index": n + 2}
            for n, chunk_id in enumerate(ids)
        ],
        visibility="private",
    )
    for n in range(4):
        await _upload(async_client, test_user, f"glacier notes {n} {'x' * n}".encode(), name=f"notes{n}.txt")

    body = await _live(async_client, test_user, "glacier")
    filenames = [hit["filename"] for hit in body["results"]]
    assert len(filenames) == 5 and len(set(filenames)) == 5  # 4 passages of glaciers.txt -> 1 result
    assert len((await _live(async_client, test_user, "glacier", limit=2))["results"]) == 2


async def test_no_match_returns_message(api, async_client, test_user: User, monkeypatch):
    await _upload(async_client, test_user, b"photosynthesis in leaves", name="bio.txt")
    # The 16-dim test embeddings make unrelated texts look similar; check the keyword side only.
    monkeypatch.setattr(settings, "RETRIEVAL_MIN_SIMILARITY", 1.0)
    body = await _live(async_client, test_user, "quantum chromodynamics")
    assert body["results"] == []
    assert body["message"] == "No matching documents."


# ------------------------------------------------------------ isolation (AL-410)

async def test_other_users_private_documents_never_appear(api, async_client, test_user: User, test_user_2: User):
    await _upload(async_client, test_user, b"zephyr project acquisition target list", name="zephyr.txt")

    for query in ("ze", "zeph", "zephyr", "zephyr acquisition", "project acquisition targ"):
        assert (await _live(async_client, test_user_2, query, limit=10))["results"] == [], query
    own = await _live(async_client, test_user, "zeph")
    assert [hit["filename"] for hit in own["results"]] == ["zephyr.txt"]


async def test_public_documents_are_shared_without_revealing_the_owner(
    api, async_client, test_user: User, test_user_2: User
):
    await _upload(async_client, test_user, b"cafeteria opening hours on weekdays", name="cafe.txt", visibility="public")
    await _upload(async_client, test_user_2, b"cafeteria private budget notes", name="mine.txt")

    response = await async_client.post(LIVE, headers=_headers(test_user_2), json={"query": "cafeter"})
    assert response.status_code == 200
    results = {hit["filename"]: hit for hit in response.json()["results"]}
    assert set(results) == {"cafe.txt", "mine.txt"}
    assert results["cafe.txt"]["visibility"] == "public" and results["cafe.txt"]["is_owner"] is False
    assert results["mine.txt"]["is_owner"] is True
    assert str(test_user.id) not in response.text and test_user.id.hex not in response.text
    assert "user_id" not in response.text

    # The uploader sees their own public document as theirs.
    own = await _live(async_client, test_user, "cafeter")
    assert own["results"][0]["is_owner"] is True

    only_public = await _live(async_client, test_user_2, "cafeter", include_private=False)
    assert [hit["filename"] for hit in only_public["results"]] == ["cafe.txt"]
    only_private = await _live(async_client, test_user_2, "cafeter", include_public=False)
    assert [hit["filename"] for hit in only_private["results"]] == ["mine.txt"]


async def test_deleted_document_disappears(api, async_client, test_user: User):
    uploaded = await _upload(async_client, test_user, b"meteor shower viewing guide", name="meteor.txt")
    assert (await _live(async_client, test_user, "meteo"))["results"]

    response = await async_client.delete(f"/api/v1/documents/{uploaded['id']}", headers=_headers(test_user))
    assert response.status_code == 204
    assert (await _live(async_client, test_user, "meteo"))["results"] == []


# ------------------------------------------------------------ latency (AL-410)

# ============================================================ per-user limits (#105 review)

async def test_too_many_searches_get_429_with_retry_after(api, async_client, test_user: User, monkeypatch, fake_redis):
    monkeypatch.setattr(settings, "LIVE_SEARCH_RATE_MAX_REQUESTS", 3)
    for _ in range(3):
        await _live(async_client, test_user, "qu")

    refused = await async_client.post(LIVE, headers=_headers(test_user), json={"query": "qu"})
    assert refused.status_code == 429
    assert 1 <= int(refused.headers["Retry-After"]) <= settings.LIVE_SEARCH_RATE_WINDOW_SECONDS
    assert refused.json()["detail"].startswith("Search limit reached: 3 searches per minute. Try again in ")
    # A refused search is not counted, so the window is not extended by retrying.
    assert await fake_redis.get(f"live_search_rate:searches:{test_user.id}") == "3"


async def test_search_limit_is_per_user(api, async_client, test_user: User, test_user_2: User, monkeypatch):
    monkeypatch.setattr(settings, "LIVE_SEARCH_RATE_MAX_REQUESTS", 1)
    await _live(async_client, test_user, "qu")
    assert (await async_client.post(LIVE, headers=_headers(test_user), json={"query": "qu"})).status_code == 429
    await _live(async_client, test_user_2, "qu")  # another user is not affected


async def test_embedding_budget_falls_back_to_keyword_search(api, async_client, test_user: User, monkeypatch):
    await _upload(async_client, test_user, b"satellite launch schedule", name="launch.txt")
    monkeypatch.setattr(settings, "LIVE_SEARCH_RATE_MAX_EMBEDDINGS", 1)
    embedded: list[str] = []
    fake = live_search_api.embed_query

    async def counting(query):
        embedded.append(query)
        return await fake(query)

    monkeypatch.setattr(live_search_api, "embed_query", counting)
    assert (await _live(async_client, test_user, "satellite laun"))["mode"] == "hybrid"
    # Short queries need no embedding, so they do not use the budget.
    assert (await _live(async_client, test_user, "sa"))["mode"] == "keyword"

    over = await _live(async_client, test_user, "satellite launch")
    assert over["mode"] == "keyword"
    assert over["message"] == live_search_api.EMBEDDING_LIMIT_NOTE
    assert [hit["filename"] for hit in over["results"]] == ["launch.txt"]
    assert embedded == ["satellite laun"]  # no embedding call past the budget


async def test_fails_closed_when_limits_cannot_be_checked(api, async_client, test_user: User, monkeypatch):
    from redis.exceptions import ConnectionError as RedisConnectionError

    from backend.app.services import live_search_limits

    class RedisDown:
        def pipeline(self, *args, **kwargs):
            raise RedisConnectionError("connection refused by redis:6379")

    monkeypatch.setattr(live_search_limits, "get_redis", lambda: RedisDown())
    response = await async_client.post(LIVE, headers=_headers(test_user), json={"query": "qu"})
    assert response.status_code == 503
    assert response.json()["detail"] == live_search_limits.LIMITS_UNAVAILABLE
    assert "6379" not in response.text  # no internal error text


@pytest.mark.skipif(
    os.getenv("RUN_BENCHMARKS") != "1",
    reason="set RUN_BENCHMARKS=1 to run the live search latency benchmark",
)
async def test_live_search_p95_latency(api, async_client, test_user: User, monkeypatch):
    """~2,000 chunks, typed prefixes (keyword only) and longer queries (hybrid)."""
    monkeypatch.setattr(settings, "LIVE_SEARCH_RATE_MAX_REQUESTS", 0)  # measures speed, not limits
    monkeypatch.setattr(settings, "LIVE_SEARCH_RATE_MAX_EMBEDDINGS", 0)
    rng = random.Random(11)
    words = [f"term{n}" for n in range(5000)]
    document = await _upload(async_client, test_user, b"benchmark anchor document", name="bench.txt")
    ids, docs, metas = [], [], []
    for index in range(2000):
        chunk_id = f"{document['id']}:{index + 1}"
        ids.append(chunk_id)
        docs.append(" ".join(rng.choice(words) for _ in range(120)))
        metas.append({"document_id": document["id"], "chunk_id": chunk_id, "filename": "bench.txt", "chunk_index": index + 1})
    vector_store.upsert_chunks(
        user_id=test_user.id, ids=ids, embeddings=[fake_embed(doc) for doc in docs],
        documents=docs, metadatas=metas, visibility="private",
    )
    await _live(async_client, test_user, "term1")  # builds the keyword index once

    timings = {"keyword": [], "hybrid": []}
    for _ in range(40):
        word = rng.choice(words)
        for query in (word[:3], f"{rng.choice(words)} {word[:6]}"):
            started = time.perf_counter()
            body = await _live(async_client, test_user, query)
            timings[body["mode"]].append((time.perf_counter() - started) * 1000)

    budget = float(os.getenv("LIVE_SEARCH_P95_BUDGET_MS", "300"))
    for mode, values in timings.items():
        values.sort()
        p95 = values[int(len(values) * 0.95) - 1]
        print(f"\nlive search ({mode}): median {statistics.median(values):.1f} ms, p95 {p95:.1f} ms")
        assert p95 < budget, mode
