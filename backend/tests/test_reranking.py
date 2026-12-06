"""FR-026 Re-Ranking.

AL-230: rerank=true re-orders authorized results with a cross-encoder.
AL-231: the model loads from the local cache first and downloads only when allowed.

API tests need PostgreSQL and use a fake re-ranker. The real model test runs only with
RUN_RERANKER_MODEL=1 (it needs BAAI/bge-reranker-v2-m3, about 2 GB, in the HF cache).
"""
from __future__ import annotations

import io
import os
import sys
import types

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.api.v1 import retrieval as retrieval_api
from backend.app.core.config import settings
from backend.app.models.user import User
from backend.app.services import reranker
from backend.app.services.document_ingest import index_document
from backend.app.services.keyword_search import clear_keyword_index_cache
from backend.tests.conftest import bearer, test_engine

SEARCH = "/api/v1/retrieval/query"


# ------------------------------------------------------------ model loading (AL-231)

class FakeCrossEncoder:
    calls: list[dict] = []

    def __init__(self, repo, local_files_only=False, **kwargs):
        FakeCrossEncoder.calls.append({"repo": repo, "local_files_only": local_files_only})
        if local_files_only and not self.cached:
            raise OSError("not in cache")

    cached = True

    def predict(self, pairs, **kwargs):
        return [0.9 if "pump" in passage else 0.1 for _, passage in pairs]


@pytest.fixture
def fake_cross_encoder(monkeypatch):
    """Swap in a fake sentence_transformers module so these tests never import torch.

    reranker imports CrossEncoder inside _load_model(), so the fake is what it sees.
    """
    FakeCrossEncoder.calls = []
    FakeCrossEncoder.cached = True
    fake_module = types.ModuleType("sentence_transformers")
    fake_module.CrossEncoder = FakeCrossEncoder
    monkeypatch.setitem(sys.modules, "sentence_transformers", fake_module)
    monkeypatch.setattr(reranker, "_model", None)
    return FakeCrossEncoder


def test_model_loads_from_cache_without_network(fake_cross_encoder):
    assert reranker.score_passages("pump", ["coolant pump", "menu"]) == [0.9, 0.1]
    assert fake_cross_encoder.calls == [{"repo": reranker.model_repo(), "local_files_only": True}]
    reranker.score_passages("pump", ["again"])
    assert len(fake_cross_encoder.calls) == 1  # loaded once per process


def test_model_downloads_once_when_missing_and_allowed(fake_cross_encoder, monkeypatch):
    fake_cross_encoder.cached = False
    monkeypatch.setattr(settings, "RERANKER_ALLOW_DOWNLOAD", True)
    reranker.get_model()
    assert [call["local_files_only"] for call in fake_cross_encoder.calls] == [True, False]


def test_missing_model_without_download_raises(fake_cross_encoder, monkeypatch):
    fake_cross_encoder.cached = False
    monkeypatch.setattr(settings, "RERANKER_ALLOW_DOWNLOAD", False)
    with pytest.raises(reranker.RerankerError):
        reranker.get_model()
    assert len(fake_cross_encoder.calls) == 1


@pytest.mark.parametrize("configured, repo", [
    ("bge-reranker-v2-m3", "BAAI/bge-reranker-v2-m3"),  # value in older .env files
    ("BAAI/bge-reranker-v2-m3", "BAAI/bge-reranker-v2-m3"),
    ("someone/other-reranker", "someone/other-reranker"),
])
def test_model_repo_accepts_old_short_name(monkeypatch, configured, repo):
    monkeypatch.setattr(settings, "RERANKER_MODEL", configured)
    assert reranker.model_repo() == repo


def test_empty_input_needs_no_model(monkeypatch):
    monkeypatch.setattr(reranker, "get_model", lambda: pytest.fail("model should not load"))
    assert reranker.score_passages("q", []) == []


# ------------------------------------------------------------ API (AL-230)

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
    seen: list[list[str]] = []

    async def fake_rerank(query, passages):
        """Prefers passages mentioning 'pump', otherwise keeps the search order."""
        seen.append(list(passages))
        return [1.0 if "pump" in p else 0.5 - i / 100 for i, p in enumerate(passages)]

    monkeypatch.setattr(retrieval_api, "rerank", fake_rerank)
    yield seen
    clear_keyword_index_cache()


async def _upload(client, user: User, content: str, name: str, visibility: str = "private") -> None:
    response = await client.post(
        "/api/v1/documents", headers=bearer(user), data={"visibility": visibility},
        files={"file": (name, io.BytesIO(content.encode()), "text/plain")},
    )
    assert response.status_code == 201, response.text


async def _search(client, user: User, **body) -> dict:
    response = await client.post(SEARCH, headers=bearer(user), json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def _corpus(client, user: User) -> None:
    await _upload(client, user, "maintenance schedule maintenance schedule weekly", "schedule.txt")
    await _upload(client, user, "maintenance of the coolant pump", "pump.txt")
    await _upload(client, user, "cafeteria lunch menu", "menu.txt")


@pytest.mark.parametrize("mode", ["semantic", "keyword", "hybrid"])
async def test_rerank_reorders_and_keeps_top_k(api, async_client, test_user: User, mode):
    await _corpus(async_client, test_user)
    body = await _search(async_client, test_user, query="maintenance schedule", mode=mode, top_k=2, rerank=True)

    assert body["reranked"] is True
    assert body["results"][0]["filename"] == "pump.txt"
    assert len(body["results"]) <= 2
    assert [hit["rank"] for hit in body["results"]] == list(range(1, len(body["results"]) + 1))
    assert all(hit["score"] == hit["rerank_score"] for hit in body["results"])
    scores = [hit["score"] for hit in body["results"]]
    assert scores == sorted(scores, reverse=True)


async def test_rerank_is_off_by_default(api, async_client, test_user: User):
    await _corpus(async_client, test_user)
    body = await _search(async_client, test_user, query="maintenance schedule", mode="keyword", top_k=2)
    assert body["reranked"] is False
    assert all(hit["rerank_score"] is None for hit in body["results"])
    assert api == []  # the re-ranker was never called


async def test_reranker_sees_more_candidates_than_top_k(api, async_client, test_user: User, monkeypatch):
    monkeypatch.setattr(settings, "RERANK_CANDIDATES", 3)
    await _corpus(async_client, test_user)
    await _search(async_client, test_user, query="maintenance schedule lunch", mode="hybrid", top_k=1, rerank=True)
    assert len(api[0]) == 3


async def test_reranker_only_sees_authorized_chunks(api, async_client, test_user: User, test_user_2: User):
    await _upload(async_client, test_user, "secret pump blueprint", "secret.txt")
    await _upload(async_client, test_user_2, "public maintenance guide", "guide.txt", "public")

    body = await _search(async_client, test_user_2, query="pump blueprint maintenance", mode="hybrid", rerank=True)
    assert [hit["filename"] for hit in body["results"]] == ["guide.txt"]
    assert all("secret" not in passage for passages in api for passage in passages)


async def test_reranker_failure_falls_back_to_search_order(api, async_client, test_user: User, monkeypatch):
    async def broken(query, passages):
        raise reranker.RerankerError("model unavailable")

    monkeypatch.setattr(retrieval_api, "rerank", broken)
    await _corpus(async_client, test_user)
    body = await _search(async_client, test_user, query="maintenance schedule", mode="keyword", top_k=2, rerank=True)
    assert body["reranked"] is False
    assert body["results"][0]["filename"] == "schedule.txt"
    assert "unavailable" in body["message"]


async def test_disabled_reranker_is_reported(api, async_client, test_user: User, monkeypatch):
    monkeypatch.setattr(settings, "RERANKER_ENABLED", False)
    await _corpus(async_client, test_user)
    body = await _search(async_client, test_user, query="maintenance", mode="keyword", rerank=True)
    assert body["reranked"] is False and "turned off" in body["message"]
    assert api == []


# ------------------------------------------------------------ real model (opt-in)

@pytest.mark.skipif(os.getenv("RUN_RERANKER_MODEL") != "1", reason="set RUN_RERANKER_MODEL=1 to use the real model")
def test_real_model_prefers_the_answering_passage(monkeypatch):
    monkeypatch.setattr(reranker, "_model", None)
    monkeypatch.setattr(settings, "RERANKER_ALLOW_DOWNLOAD", False)
    scores = reranker.score_passages(
        "How many days of annual leave do staff get?",
        ["The cafeteria opens at noon.", "Full-time staff receive 24 days of paid annual leave per year."],
    )
    assert scores[1] > scores[0]
    assert all(0.0 <= score <= 1.0 for score in scores)
