"""FR-025 Retrieval Filtering through POST /api/v1/retrieval/query.

AL-227: filters by documents, collection, upload date and file type.
AL-228: filters can never widen access.

Needs PostgreSQL (DATABASE_URL, migrated to head). Chroma and Ollama are replaced
by an in-memory client and deterministic fake embeddings.
"""
from __future__ import annotations

import io
import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.core.security import create_access_token
from backend.app.models.user import User
from backend.app.services.document_ingest import index_document
from backend.app.services.keyword_search import clear_keyword_index_cache
from backend.tests.conftest import test_engine

SEARCH = "/api/v1/retrieval/query"
MODES = ["semantic", "keyword", "hybrid"]


@pytest_asyncio.fixture(autouse=True)
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable, skipping retrieval filter tests: {exc}")


@pytest.fixture(autouse=True)
def real_vector_ops(monkeypatch, chroma_client, fake_embeddings):
    monkeypatch.setattr(documents_api, "index_document", index_document)
    clear_keyword_index_cache()
    yield
    clear_keyword_index_cache()


def _headers(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


async def _upload(client, user: User, content: str, name: str, visibility: str = "private") -> str:
    response = await client.post(
        "/api/v1/documents", headers=_headers(user),
        files={"file": (name, io.BytesIO(content.encode()), "text/plain")}, data={"visibility": visibility},
    )
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "indexed", response.json()
    return response.json()["id"]


async def _collection(client, user: User, name: str) -> str:
    response = await client.post("/api/v1/collections", headers=_headers(user), json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def _post(client, user: User, mode: str, filters: dict, query: str = "budget"):
    return await client.post(
        SEARCH, headers=_headers(user), json={"query": query, "mode": mode, "top_k": 50, "filters": filters}
    )


async def _names(client, user: User, mode: str, filters: dict) -> set[str]:
    response = await _post(client, user, mode, filters)
    assert response.status_code == 200, response.text
    return {hit["filename"] for hit in response.json()["results"]}


async def _two_documents(client, user: User) -> tuple[str, str]:
    first = await _upload(client, user, "budget for the solar laboratory", "solar.txt")
    second = await _upload(client, user, "budget covering marine field trips", "marine.txt")
    return first, second


# ------------------------------------------------------------ AL-227 each filter

@pytest.mark.parametrize("mode", MODES)
async def test_filter_by_document_ids(async_client, test_user: User, mode):
    first, second = await _two_documents(async_client, test_user)
    assert await _names(async_client, test_user, mode, {}) == {"solar.txt", "marine.txt"}
    assert await _names(async_client, test_user, mode, {"document_ids": [first]}) == {"solar.txt"}
    assert await _names(async_client, test_user, mode, {"document_ids": [second]}) == {"marine.txt"}


@pytest.mark.parametrize("mode", MODES)
async def test_filter_by_collection(async_client, test_user: User, mode):
    first, _ = await _two_documents(async_client, test_user)
    collection = await _collection(async_client, test_user, "Energy")
    moved = await async_client.put(
        f"/api/v1/documents/{first}", headers=_headers(test_user), data={"collection_id": collection}
    )
    assert moved.status_code == 202, moved.text
    assert await _names(async_client, test_user, mode, {"collection_id": collection}) == {"solar.txt"}


async def test_filter_by_upload_date(async_client, test_user: User):
    await _two_documents(async_client, test_user)
    today = datetime.now(timezone.utc).date()
    yesterday, tomorrow = (today - timedelta(days=1)).isoformat(), (today + timedelta(days=1)).isoformat()
    both = {"solar.txt", "marine.txt"}
    assert await _names(async_client, test_user, "semantic", {"uploaded_from": yesterday, "uploaded_to": tomorrow}) == both
    assert await _names(async_client, test_user, "semantic", {"uploaded_from": tomorrow}) == set()
    assert await _names(async_client, test_user, "semantic", {"uploaded_to": yesterday}) == set()


async def test_filter_by_file_type_and_combined_filters(async_client, test_user: User):
    first, _ = await _two_documents(async_client, test_user)
    assert await _names(async_client, test_user, "hybrid", {"file_types": ["txt"]}) == {"solar.txt", "marine.txt"}
    assert await _names(async_client, test_user, "hybrid", {"file_types": ["pdf"]}) == set()
    combined = {"document_ids": [first], "file_types": ["pdf", "txt"]}
    assert await _names(async_client, test_user, "hybrid", combined) == {"solar.txt"}


@pytest.mark.parametrize(
    "filters",
    [
        {"document_ids": []},
        {"document_ids": ["not-a-uuid"]},
        {"file_types": ["exe"]},
        {"uploaded_from": "2026-02-01", "uploaded_to": "2026-01-01"},
        {"user_id": str(uuid.uuid4())},
        {"visibility": "private"},
    ],
)
async def test_invalid_filters_are_rejected(async_client, test_user: User, filters):
    assert (await _post(async_client, test_user, "semantic", filters)).status_code == 422


# ------------------------------------------------------------ AL-228 never widens access

@pytest.mark.parametrize("mode", MODES)
async def test_naming_another_users_private_document_returns_nothing(
    async_client, test_user: User, test_user_2: User, mode
):
    secret, _ = await _two_documents(async_client, test_user)
    await _upload(async_client, test_user_2, "budget of the visitor centre", "own.txt")

    assert await _names(async_client, test_user_2, mode, {"document_ids": [secret]}) == set()
    assert await _names(async_client, test_user_2, mode, {"file_types": ["txt"]}) == {"own.txt"}


async def test_another_users_collection_is_not_found(async_client, test_user: User, test_user_2: User):
    collection = await _collection(async_client, test_user, "Private plans")
    other = await _post(async_client, test_user_2, "semantic", {"collection_id": collection})
    missing = await _post(async_client, test_user_2, "semantic", {"collection_id": str(uuid.uuid4())})
    assert other.status_code == missing.status_code == 404
    assert other.json() == missing.json()  # existence is not revealed


@pytest.mark.parametrize("mode", MODES)
async def test_filter_does_not_override_source_flags(async_client, test_user: User, mode):
    private_id, _ = await _two_documents(async_client, test_user)
    response = await async_client.post(
        SEARCH, headers=_headers(test_user),
        json={"query": "budget", "mode": mode, "include_private": False, "filters": {"document_ids": [private_id]}},
    )
    assert response.status_code == 200, response.text
    assert response.json()["results"] == []
