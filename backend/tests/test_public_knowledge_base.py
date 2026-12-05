"""FR-078 Public Knowledge Base, end to end.

AL-276: a public document reaches every signed-in user (search, keyword search, chat)
        through upload, publish, rename and delete; private documents never do.
AL-277: public results show the source document's file name, not the uploader.
AL-278: after those operations the public collection passes the integrity check.

Needs PostgreSQL (DATABASE_URL, migrated to head). Chroma, embeddings and the LLM are
faked: in-memory client, deterministic vectors, a model that cites its first passage.
"""
from __future__ import annotations

import io
import os


import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.models.user import User
from backend.app.scripts import integrity_check as integrity_cli
from backend.app.services import answer_verification, llm, qa, vector_store
from backend.app.services.document_ingest import index_document
from backend.app.services.integrity_check import check_integrity
from backend.tests.conftest import bearer, fake_embed, test_engine

HANDBOOK = b"Campus library opens at eight and closes at midnight on weekdays."


@pytest_asyncio.fixture(autouse=True)
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable, skipping public knowledge base tests: {exc}")


@pytest.fixture(autouse=True)
def real_pipeline(monkeypatch, chroma_client, fake_embeddings):
    """Real indexing, deletion and renaming in Chroma; fake vectors and a fake LLM."""
    monkeypatch.setattr(documents_api, "index_document", index_document)
    monkeypatch.setattr(documents_api, "delete_document_chunks", vector_store.delete_document_chunks)
    monkeypatch.setattr(documents_api, "rename_document_chunks", vector_store.rename_document_chunks)

    async def embed_query(text_):
        return fake_embed(text_)

    async def embed_texts(texts):
        return [fake_embed(t) for t in texts]

    monkeypatch.setattr(qa, "embed_query", embed_query)
    monkeypatch.setattr(answer_verification.embedding, "embed_texts", embed_texts)
    monkeypatch.setattr(settings, "QA_MAX_DISTANCE", 1.01)  # fake 16-dim vectors are coarse
    monkeypatch.setattr(settings, "QA_MIN_EVIDENCE_CHUNKS", 1)
    monkeypatch.setattr(settings, "QA_STRONG_EVIDENCE_DISTANCE", 1.01)

    async def complete(messages, retries=2):
        return f"{messages[1]['content'].split(chr(10))[2].rstrip('.')} [1]."

    monkeypatch.setattr(llm, "complete", complete)


async def _upload(client, user: User, content: bytes, name: str, visibility: str) -> dict:
    response = await client.post(
        "/api/v1/documents", headers=bearer(user), data={"visibility": visibility},
        files={"file": (name, io.BytesIO(content), "text/plain")},
    )
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "indexed", response.json()
    return response.json()


async def _search(client, user: User, query: str) -> list[dict]:
    response = await client.post(
        "/api/v1/retrieval/query", headers=bearer(user), json={"query": query, "n_results": 10}
    )
    assert response.status_code == 200, response.text
    return response.json()["results"]


async def _keyword(client, user: User, query: str) -> list[dict]:
    response = await client.post("/api/v1/retrieval/keyword", headers=bearer(user), json={"query": query})
    assert response.status_code == 200, response.text
    return response.json()["results"]


async def _ask(client, user: User, question: str) -> dict:
    response = await client.post("/api/v1/chat/ask", headers=bearer(user), json={"question": question})
    assert response.status_code == 200, response.text
    return response.json()


async def _public_names(client, user: User, query: str) -> set[str]:
    return {hit["filename"] for hit in await _search(client, user, query) if hit["visibility"] == "public"}


def _integrity_issues(documents, *users: User) -> list:
    owners = {user.id for user in users}
    report = check_integrity([d for d in documents if d.user_id in owners])
    return report.issues


# ------------------------------------------------------------ AL-276 / AL-277

async def test_public_document_reaches_other_users_with_its_name(async_client, test_user: User, test_user_2: User):
    doc = await _upload(async_client, test_user, HANDBOOK, "Campus Handbook.txt", "public")
    question = "When does the campus library open on weekdays?"

    semantic = [hit for hit in await _search(async_client, test_user_2, question) if hit["visibility"] == "public"]
    assert [hit["filename"] for hit in semantic] == ["Campus Handbook.txt"]
    assert semantic[0]["document_id"] == doc["id"]
    assert "user_id" not in semantic[0]["metadata"]

    keyword = await _keyword(async_client, test_user_2, "campus library weekdays")
    assert [(hit["filename"], hit["visibility"]) for hit in keyword] == [("Campus Handbook.txt", "public")]
    assert "user_id" not in keyword[0]["metadata"]

    answer = await _ask(async_client, test_user_2, question)
    assert [source["document_name"] for source in answer["sources"]] == ["Campus Handbook.txt"]

    listed = await async_client.get(f"/api/v1/documents/{doc['id']}", headers=bearer(test_user_2))
    assert listed.status_code == 200
    assert listed.json()["user_id"] is None  # the uploader is not revealed


async def test_private_document_stays_private_until_published(async_client, test_user: User, test_user_2: User):
    doc = await _upload(async_client, test_user, b"Research grant deadline is the fifth of March.", "Grants.txt", "private")
    question = "research grant deadline March"
    assert await _public_names(async_client, test_user_2, question) == set()
    assert await _keyword(async_client, test_user_2, question) == []

    published = await async_client.post(f"/api/v1/documents/{doc['id']}/publish", headers=bearer(test_user))
    assert published.status_code == 201, published.text
    new_id = published.json()["id"]

    hits = [hit for hit in await _search(async_client, test_user_2, question) if hit["visibility"] == "public"]
    assert [(hit["filename"], hit["document_id"]) for hit in hits] == [("Grants.txt", new_id)]
    answer = await _ask(async_client, test_user_2, "When is the research grant deadline?")
    assert [source["document_name"] for source in answer["sources"]] == ["Grants.txt"]
    # The owner no longer has a private copy in search.
    own = await async_client.post(
        "/api/v1/retrieval/query", headers=bearer(test_user), json={"query": question, "include_public": False}
    )
    assert own.json()["results"] == []


async def test_rename_and_delete_reach_other_users(async_client, test_user: User, test_user_2: User):
    doc = await _upload(async_client, test_user, HANDBOOK, "handbook-v1.txt", "public")
    question = "campus library opening hours"

    renamed = await async_client.put(
        f"/api/v1/documents/{doc['id']}", headers=bearer(test_user), data={"filename": "Library Hours.txt"}
    )
    assert renamed.status_code == 202, renamed.text
    assert await _public_names(async_client, test_user_2, question) == {"Library Hours.txt"}
    assert [hit["filename"] for hit in await _keyword(async_client, test_user_2, question)] == ["Library Hours.txt"]

    deleted = await async_client.delete(f"/api/v1/documents/{doc['id']}", headers=bearer(test_user))
    assert deleted.status_code == 204
    assert await _public_names(async_client, test_user_2, question) == set()
    assert await _keyword(async_client, test_user_2, question) == []


async def test_other_users_cannot_change_a_public_document(async_client, test_user: User, test_user_2: User):
    doc = await _upload(async_client, test_user, HANDBOOK, "Handbook.txt", "public")
    rename = await async_client.put(
        f"/api/v1/documents/{doc['id']}", headers=bearer(test_user_2), data={"filename": "Hijacked.txt"}
    )
    delete = await async_client.delete(f"/api/v1/documents/{doc['id']}", headers=bearer(test_user_2))
    assert rename.status_code == 403 and delete.status_code == 403
    assert await _public_names(async_client, test_user_2, "campus library") == {"Handbook.txt"}


# ------------------------------------------------------------ AL-278

async def test_public_collection_is_consistent_after_every_operation(
    async_client, test_user: User, test_user_2: User
):
    kept = await _upload(async_client, test_user, HANDBOOK, "Kept.txt", "public")
    renamed = await _upload(async_client, test_user_2, b"Gym membership costs ten euros a month.", "Gym.txt", "public")
    removed = await _upload(async_client, test_user, b"Parking permits renew every January.", "Parking.txt", "public")
    private = await _upload(async_client, test_user, b"Personal tax notes for this year.", "Tax.txt", "private")

    await async_client.put(f"/api/v1/documents/{renamed['id']}", headers=bearer(test_user_2), data={"filename": "Gym Fees.txt"})
    assert (await async_client.delete(f"/api/v1/documents/{removed['id']}", headers=bearer(test_user))).status_code == 204
    published = await async_client.post(f"/api/v1/documents/{private['id']}/publish", headers=bearer(test_user))
    assert published.status_code == 201, published.text

    documents = await integrity_cli.load_documents()
    assert _integrity_issues(documents, test_user, test_user_2) == []

    public = vector_store.get_public_collection().get(include=["metadatas"])
    by_document: dict[str, set[str]] = {}
    for metadata in public["metadatas"]:
        assert metadata["visibility"] == "public"
        by_document.setdefault(metadata["document_id"], set()).add(metadata["filename"])
    assert by_document == {
        kept["id"]: {"Kept.txt"},
        renamed["id"]: {"Gym Fees.txt"},
        published.json()["id"]: {"Tax.txt"},
    }


async def test_integrity_check_flags_a_private_chunk_planted_in_public(async_client, test_user: User):
    """The check catches the most serious public-collection fault (a private chunk inside it)."""
    private = await _upload(async_client, test_user, b"Salary review notes.", "Salary.txt", "private")
    vector_store.get_public_collection().upsert(
        ids=[f"{private['id']}:planted"], embeddings=[fake_embed("Salary review notes.")],
        documents=["Salary review notes."],
        metadatas=[{"document_id": private["id"], "user_id": test_user.id.hex, "visibility": "public",
                    "filename": "Salary.txt"}],
    )
    documents = await integrity_cli.load_documents()
    assert [issue.kind for issue in _integrity_issues(documents, test_user)] == ["private_chunk_in_public"]
    assert await _public_names(async_client, test_user, "salary review notes") == set()


