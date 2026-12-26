"""Unit and API tests for System Settings (search strategy) service, endpoints, and live wiring."""
from __future__ import annotations

import json
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from pydantic import ValidationError

from backend.app.api.deps import get_current_user
from backend.app.api.v1 import live_search as live_search_api
from backend.app.api.v1 import retrieval as retrieval_api
from backend.app.core.config import settings
from backend.app.core.roles import UserRole
from backend.app.main import app
from backend.app.schemas.live_search import LiveSearchQuery
from backend.app.schemas.retrieval import RetrievalQuery
from backend.app.schemas.system_settings import SearchSettingsUpdate
from backend.app.services import qa, system_settings
from backend.app.services.embedding import EmbeddingError
from backend.app.services.hybrid_search import HybridHit
from backend.app.services.keyword_search import KeywordHit
from backend.app.services.vector_store import RetrievedChunk


@pytest.fixture(autouse=True)
def isolated_settings_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Point SYSTEM_SETTINGS_PATH at an isolated temporary file for every test."""
    target = tmp_path / "nested" / "system_settings.json"
    monkeypatch.setenv("SYSTEM_SETTINGS_PATH", str(target))
    system_settings.clear_cache()
    yield target
    system_settings.clear_cache()


# ---------------------------------------------------------------------------
# Service & Schema Tests
# ---------------------------------------------------------------------------


def test_defaults_match_environment_settings():
    res = system_settings.get_search_settings()
    assert res.search_mode == "hybrid"
    assert res.min_similarity == pytest.approx(settings.RETRIEVAL_MIN_SIMILARITY)
    assert res.min_keyword_relevance == pytest.approx(settings.RETRIEVAL_MIN_KEYWORD_RELEVANCE)
    assert res.default_top_k == settings.RETRIEVAL_DEFAULT_TOP_K
    assert res.max_top_k == min(settings.RETRIEVAL_MAX_TOP_K, 50)
    assert res.embedding_model == settings.EMBEDDING_MODEL
    assert res.embedding_model_version == settings.EMBEDDING_MODEL_VERSION
    assert res.distance_metric == "cosine"
    assert res.updated_at is None
    assert res.updated_by is None
    assert res.is_default is True


def test_update_persists_atomically_across_cache_clears(isolated_settings_file: Path):
    updated = system_settings.update_search_settings(
        SearchSettingsUpdate(
            search_mode="semantic",
            min_similarity=0.62,
            min_keyword_relevance=0.35,
            default_top_k=12,
        ),
        updated_by="admin@example.com",
    )
    assert isolated_settings_file.exists()
    assert updated.search_mode == "semantic"
    assert updated.min_similarity == pytest.approx(0.62)
    assert updated.min_keyword_relevance == pytest.approx(0.35)
    assert updated.default_top_k == 12
    assert updated.updated_by == "admin@example.com"
    assert updated.updated_at is not None
    assert updated.is_default is False

    # Partial update preserves previously saved numeric fields.
    partial = system_settings.update_search_settings(
        SearchSettingsUpdate(search_mode="keyword"),
        updated_by="admin2@example.com",
    )
    assert partial.search_mode == "keyword"
    assert partial.min_similarity == pytest.approx(0.62)
    assert partial.min_keyword_relevance == pytest.approx(0.35)
    assert partial.default_top_k == 12
    assert partial.updated_by == "admin2@example.com"

    # Reading after cache clear loads the persisted JSON from disk.
    system_settings.clear_cache()
    reloaded = system_settings.get_search_settings()
    assert reloaded.search_mode == "keyword"
    assert reloaded.min_similarity == pytest.approx(0.62)
    assert reloaded.min_keyword_relevance == pytest.approx(0.35)
    assert reloaded.default_top_k == 12
    assert reloaded.updated_by == "admin2@example.com"
    assert reloaded.is_default is False


def test_reset_removes_file_and_restores_defaults(isolated_settings_file: Path):
    system_settings.update_search_settings(
        SearchSettingsUpdate(search_mode="keyword", min_similarity=0.8, default_top_k=10),
        updated_by="admin@example.com",
    )
    assert isolated_settings_file.exists()

    restored = system_settings.reset_search_settings()
    assert not isolated_settings_file.exists()
    assert restored.is_default is True
    assert restored.search_mode == "hybrid"
    assert restored.updated_at is None
    assert restored.updated_by is None
    assert system_settings.get_search_settings().is_default is True


def test_corrupt_persisted_file_falls_back_to_defaults(isolated_settings_file: Path):
    isolated_settings_file.parent.mkdir(parents=True, exist_ok=True)
    isolated_settings_file.write_text("{not valid json", encoding="utf-8")
    res = system_settings.get_search_settings()
    assert res.is_default is True
    assert res.search_mode == "hybrid"


def test_validation_bounds(monkeypatch: pytest.MonkeyPatch):
    with pytest.raises(ValidationError):
        SearchSettingsUpdate(search_mode="invalid")  # type: ignore[arg-type]
    with pytest.raises(ValidationError):
        SearchSettingsUpdate(search_mode="hybrid", min_similarity=-0.1)
    with pytest.raises(ValidationError):
        SearchSettingsUpdate(search_mode="hybrid", min_similarity=1.1)
    with pytest.raises(ValidationError):
        SearchSettingsUpdate(search_mode="hybrid", min_keyword_relevance=1.5)
    with pytest.raises(ValidationError):
        SearchSettingsUpdate(search_mode="hybrid", default_top_k=0)
    with pytest.raises(ValidationError):
        SearchSettingsUpdate(search_mode="hybrid", default_top_k=51)

    monkeypatch.setattr(settings, "RETRIEVAL_MAX_TOP_K", 10)
    with pytest.raises(ValueError, match="at most 10"):
        system_settings.update_search_settings(
            SearchSettingsUpdate(search_mode="hybrid", default_top_k=11),
            updated_by="admin@example.com",
        )


# ---------------------------------------------------------------------------
# Admin API Endpoint Tests (RBAC + Audit Log)
# ---------------------------------------------------------------------------


def _fake_user(role: str) -> SimpleNamespace:
    return SimpleNamespace(
        id=uuid.uuid4(),
        email=f"{role}@example.com",
        role=role,
        is_deleted=False,
        status="active",
    )


@pytest.mark.asyncio
async def test_admin_settings_endpoints_and_audit_log():
    admin = _fake_user(UserRole.ADMIN.value)
    app.dependency_overrides[get_current_user] = lambda: admin
    audit_mock = AsyncMock()
    try:
        with patch("backend.app.api.v1.admin_settings.audit_log.record_security_event", audit_mock):
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
                # GET defaults
                r_get = await client.get("/api/v1/admin/settings/search")
                assert r_get.status_code == 200
                body = r_get.json()
                assert body["search_mode"] == "hybrid"
                assert body["is_default"] is True

                # PUT update
                r_put = await client.put(
                    "/api/v1/admin/settings/search",
                    json={
                        "search_mode": "semantic",
                        "min_similarity": 0.65,
                        "min_keyword_relevance": 0.25,
                        "default_top_k": 8,
                    },
                )
                assert r_put.status_code == 200
                updated = r_put.json()
                assert updated["search_mode"] == "semantic"
                assert updated["min_similarity"] == pytest.approx(0.65)
                assert updated["default_top_k"] == 8
                assert updated["is_default"] is False
                assert updated["updated_by"] == admin.email
                assert audit_mock.await_count == 1
                assert audit_mock.await_args.kwargs["event_type"] == "system_settings_updated"
                assert audit_mock.await_args.kwargs["user_id"] == admin.id

                # POST reset
                r_reset = await client.post("/api/v1/admin/settings/search/reset")
                assert r_reset.status_code == 200
                restored = r_reset.json()
                assert restored["is_default"] is True
                assert restored["search_mode"] == "hybrid"
                assert audit_mock.await_count == 2
                assert audit_mock.await_args.kwargs["event_type"] == "system_settings_reset"
                assert audit_mock.await_args.kwargs["user_id"] == admin.id
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_admin_settings_rejects_top_k_above_max(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "RETRIEVAL_MAX_TOP_K", 10)
    admin = _fake_user(UserRole.ADMIN.value)
    app.dependency_overrides[get_current_user] = lambda: admin
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.put(
                "/api/v1/admin/settings/search",
                json={"search_mode": "hybrid", "default_top_k": 15},
            )
            assert resp.status_code == 422
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.asyncio
async def test_non_admin_is_forbidden_and_anonymous_is_unauthorized():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        assert (await client.get("/api/v1/admin/settings/search")).status_code == 401
        assert (
            await client.put("/api/v1/admin/settings/search", json={"search_mode": "keyword"})
        ).status_code == 401
        assert (await client.post("/api/v1/admin/settings/search/reset")).status_code == 401

    regular = _fake_user(UserRole.USER.value)
    app.dependency_overrides[get_current_user] = lambda: regular
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            assert (await client.get("/api/v1/admin/settings/search")).status_code == 403
            assert (
                await client.put("/api/v1/admin/settings/search", json={"search_mode": "keyword"})
            ).status_code == 403
            assert (await client.post("/api/v1/admin/settings/search/reset")).status_code == 403
    finally:
        app.dependency_overrides.pop(get_current_user, None)


# ---------------------------------------------------------------------------
# Live Wiring Tests (QA, Retrieval, Live Search)
# ---------------------------------------------------------------------------


def _sample_chunk(doc_id: str = "11111111-1111-1111-1111-111111111111", distance: float = 0.2) -> RetrievedChunk:
    return RetrievedChunk(
        chroma_id="chunk-1",
        document="Coolant pump maintenance schedule and error code QX-7731.",
        distance=distance,
        metadata={"document_id": doc_id, "filename": "pump.txt", "chunk_index": 0},
        visibility="private",
    )


@pytest.mark.asyncio
async def test_qa_retrieve_honors_search_mode(monkeypatch: pytest.MonkeyPatch):
    user_id = uuid.uuid4()
    chunk = _sample_chunk()

    # Keyword mode: never calls embed_query or hybrid_search
    system_settings.update_search_settings(
        SearchSettingsUpdate(search_mode="keyword", min_keyword_relevance=0.2),
        updated_by="admin@example.com",
    )
    embed_mock = AsyncMock(side_effect=AssertionError("keyword mode must not embed"))
    kw_mock = AsyncMock(return_value=(1, [KeywordHit(chunk=chunk, score=5.0, matched_terms=("qx-7731",), relevance=0.8)]))
    monkeypatch.setattr(qa, "embed_query", embed_mock)
    monkeypatch.setattr(qa.keyword_search, "keyword_search", kw_mock)

    passages = await qa.retrieve(None, user_id, "QX-7731")  # type: ignore[arg-type]
    assert len(passages) == 1
    assert passages[0].chunk_id == "chunk-1"
    kw_mock.assert_awaited_once()

    # Semantic mode: calls embed_query + query_authorized_chunks, skips hybrid_search
    system_settings.update_search_settings(
        SearchSettingsUpdate(search_mode="semantic", min_similarity=0.7),
        updated_by="admin@example.com",
    )
    embed_ok = AsyncMock(return_value=[0.1, 0.2])
    hybrid_forbidden = AsyncMock(side_effect=AssertionError("semantic mode must not call hybrid_search"))
    vec_mock = AsyncMock(return_value=[_sample_chunk(distance=0.2), _sample_chunk(distance=0.4)])
    monkeypatch.setattr(qa, "embed_query", embed_ok)
    monkeypatch.setattr(qa.hybrid_search, "hybrid_search", hybrid_forbidden)
    monkeypatch.setattr(qa, "query_authorized_chunks", vec_mock)

    passages = await qa.retrieve(None, user_id, "pump maintenance")  # type: ignore[arg-type]
    # distance 0.2 < 0.3 (1 - 0.7) kept; distance 0.4 dropped
    assert len(passages) == 1
    embed_ok.assert_awaited_once()
    vec_mock.assert_awaited_once()


@pytest.mark.asyncio
async def test_retrieval_endpoint_honors_persisted_mode_when_omitted(monkeypatch: pytest.MonkeyPatch):
    user = _fake_user(UserRole.USER.value)
    chunk = _sample_chunk()

    system_settings.update_search_settings(
        SearchSettingsUpdate(search_mode="keyword", default_top_k=7, min_keyword_relevance=0.2),
        updated_by="admin@example.com",
    )
    monkeypatch.setattr(retrieval_api, "resolve_document_ids", AsyncMock(return_value=None))
    kw_mock = AsyncMock(return_value=(1, [KeywordHit(chunk=chunk, score=4.0, matched_terms=("pump",), relevance=0.9)]))
    monkeypatch.setattr(retrieval_api, "keyword_search", kw_mock)

    resp = await retrieval_api.retrieve_for_current_user(
        RetrievalQuery(query="pump"),
        user,  # type: ignore[arg-type]
        None,  # type: ignore[arg-type]
    )
    assert resp.mode == "keyword"
    assert resp.top_k == 7
    assert len(resp.results) == 1


@pytest.mark.asyncio
async def test_live_search_honors_semantic_mode_and_falls_back_on_embedding_error(
    monkeypatch: pytest.MonkeyPatch,
):
    user = _fake_user(UserRole.USER.value)
    chunk = _sample_chunk()

    system_settings.update_search_settings(
        SearchSettingsUpdate(search_mode="semantic", min_similarity=0.5),
        updated_by="admin@example.com",
    )
    monkeypatch.setattr(live_search_api, "count_live_search", AsyncMock(return_value=True))
    monkeypatch.setattr(live_search_api, "_owned", AsyncMock(return_value={chunk.metadata["document_id"]}))
    monkeypatch.setattr(live_search_api, "embed_query", AsyncMock(return_value=[0.1, 0.2]))
    monkeypatch.setattr(live_search_api, "query_authorized_chunks", AsyncMock(return_value=[chunk]))

    resp = await live_search_api.live_search_for_current_user(
        LiveSearchQuery(query="coolant pump"),
        user,  # type: ignore[arg-type]
        None,  # type: ignore[arg-type]
    )
    assert resp.mode == "semantic"
    assert len(resp.results) == 1

    # Embedding failure falls back cleanly to keyword mode.
    monkeypatch.setattr(live_search_api, "embed_query", AsyncMock(side_effect=EmbeddingError("down")))
    monkeypatch.setattr(
        live_search_api,
        "_keyword_hits",
        AsyncMock(return_value=[HybridHit(chunk, 3.0, None, None, 1, ("pump",), 0.9)]),
    )
    fallback = await live_search_api.live_search_for_current_user(
        LiveSearchQuery(query="coolant pump"),
        user,  # type: ignore[arg-type]
        None,  # type: ignore[arg-type]
    )
    assert fallback.mode == "keyword"
    assert fallback.message == live_search_api.KEYWORD_FALLBACK_NOTE
    assert len(fallback.results) == 1
