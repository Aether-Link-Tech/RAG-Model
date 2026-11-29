"""FR-027 Relevance Threshold.

AL-233: normalised relevance and threshold. AL-234: clear "no relevant results" signal.
AL-235: threshold tests. API tests need PostgreSQL; Chroma and embeddings are faked.
"""
from __future__ import annotations

import io
import os

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.core.security import create_access_token
from backend.app.models.user import User
from backend.app.services.document_ingest import index_document
from backend.app.services.keyword_search import Bm25Index, clear_keyword_index_cache
from backend.app.services.vector_store import RetrievedChunk
from backend.evaluation.threshold_eval import sweep
from backend.tests.conftest import test_engine

SEARCH = "/api/v1/retrieval/query"
MODES = ["semantic", "keyword", "hybrid"]


def test_reference_score_normalises_keyword_relevance():
    chunks = [RetrievedChunk(str(i), t, 0.0, {}, "private") for i, t in
              enumerate(["solar solar solar", "solar panel", "wind turbine"])]
    index = Bm25Index(chunks)
    reference = index.reference_score(["solar", "panel"])
    relevance = {index.chunks[i].chroma_id: min(1.0, score / reference)
                 for i, score, _ in index.search(["solar", "panel"])}
    assert relevance["1"] > 0.9  # holds every term
    assert 0 < relevance["0"] < 0.5  # repeats only the common term
    assert index.reference_score([]) == 0


def test_sweep_counts_kept_and_rejected():
    rows = sweep([0.9, 0.4], [0.5, 0.1], thresholds=[0.45])
    assert rows == [{"threshold": 0.45, "answerable_kept": 0.5, "unanswerable_rejected": 0.5}]


@pytest_asyncio.fixture
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable: {exc}")


@pytest.fixture
def api(require_postgres, monkeypatch, chroma_client, fake_embeddings):
    monkeypatch.setattr(documents_api, "index_document", index_document)
    clear_keyword_index_cache()
    yield
    clear_keyword_index_cache()


def _headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


async def _setup(client, user: User) -> None:
    for name, content in (("pump.txt", "coolant pump failure code"), ("menu.txt", "cafeteria soup salad lunch")):
        response = await client.post(
            "/api/v1/documents", headers=_headers(user),
            files={"file": (name, io.BytesIO(content.encode()), "text/plain")}, data={"visibility": "private"},
        )
        assert response.status_code == 201, response.text


async def _search(client, user: User, query: str, **extra) -> dict:
    response = await client.post(SEARCH, headers=_headers(user), json={"query": query, **extra})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("mode", MODES)
async def test_relevance_is_normalised_and_threshold_drops_weak_hits(api, async_client, test_user: User, mode):
    await _setup(async_client, test_user)
    open_body = await _search(async_client, test_user, "coolant pump failure code", mode=mode)
    assert all(0.0 <= hit["relevance"] <= 1.0 for hit in open_body["results"])

    body = await _search(async_client, test_user, "coolant pump failure code", mode=mode, min_relevance=0.6)
    assert [hit["filename"] for hit in body["results"]] == ["pump.txt"]
    assert [hit["rank"] for hit in body["results"]] == [1]
    assert body["no_relevant_results"] is False and body["message"] is None


@pytest.mark.parametrize("mode", MODES)
async def test_nothing_relevant_is_signalled(api, async_client, test_user: User, mode):
    await _setup(async_client, test_user)
    body = await _search(async_client, test_user, "medieval castle architecture", mode=mode, min_relevance=0.9)
    assert body["results"] == []
    assert body["no_relevant_results"] is True
    assert body["message"]


async def test_configured_threshold_applies_and_request_can_turn_it_off(
    api, async_client, test_user: User, monkeypatch
):
    await _setup(async_client, test_user)
    monkeypatch.setattr(settings, "RETRIEVAL_MIN_SIMILARITY", 0.99)
    assert (await _search(async_client, test_user, "coolant pump"))["results"] == []
    assert len((await _search(async_client, test_user, "coolant pump", min_relevance=0))["results"]) == 2


@pytest.mark.parametrize("value", [-0.1, 1.5, "high"])
async def test_invalid_threshold_is_rejected(api, async_client, test_user: User, value):
    response = await async_client.post(
        SEARCH, headers=_headers(test_user), json={"query": "x y", "min_relevance": value}
    )
    assert response.status_code == 422
