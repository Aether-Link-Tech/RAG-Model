"""API tests for GET /api/v1/admin/users/health (FR-076 / AL-272, tests for AL-275)."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from backend.app.models.conversation import Conversation
from backend.app.models.document import Document
from backend.app.models.user import User
from backend.tests.conftest import _CleanupSessionLocal, bearer, purge_test_users

URL = "/api/v1/admin/users/health"
FIELDS = {
    "id", "email", "full_name", "role", "status", "quarantined",
    "document_count", "storage_bytes", "storage_limit_bytes", "storage_limit_is_default",
    "last_activity",
}
LONG_AGO = datetime(2026, 1, 1, tzinfo=timezone.utc)


def _document(owner: uuid.UUID, size: int, visibility: str, created_at: datetime) -> Document:
    doc_id = uuid.uuid4()
    return Document(
        id=doc_id,
        user_id=owner,
        filename=f"secret-{doc_id.hex[:6]}.txt",
        file_path=f"/tmp/health-tests/{doc_id}.txt",
        mime_type="text/plain",
        file_size=size,
        file_hash=uuid.uuid4().hex + uuid.uuid4().hex,
        status="indexed",
        visibility=visibility,
        created_at=created_at,
    )


@pytest_asyncio.fixture
async def health_user():
    """A user with 2 private and 1 public document plus one conversation.

    Written with the superuser session so the rows exist regardless of RLS, the same
    way they would after real uploads.
    """
    user_id = uuid.uuid4()
    async with _CleanupSessionLocal() as session:
        session.add(
            User(
                id=user_id,
                email=f"health-{user_id.hex[:8]}@example.com",
                hashed_password="not-used",
                role="user",
                is_verified=True,
                is_deleted=False,
            )
        )
        await session.flush()
        session.add_all(
            [
                _document(user_id, 1_000, "private", LONG_AGO),
                _document(user_id, 2_000, "private", LONG_AGO + timedelta(days=1)),
                _document(user_id, 500, "public", LONG_AGO + timedelta(days=2)),
                Conversation(user_id=user_id, title="Recent chat", created_at=LONG_AGO + timedelta(days=5)),
            ]
        )
        await session.commit()

    yield user_id

    async with _CleanupSessionLocal() as session:
        await session.execute(text("DELETE FROM conversations WHERE user_id = :uid"), {"uid": user_id})
        await session.execute(text("DELETE FROM documents WHERE user_id = :uid"), {"uid": user_id})
        await session.commit()
    await purge_test_users(user_id)


async def _all_rows(client: httpx.AsyncClient, admin: User) -> dict[str, dict]:
    """Read every page and return the rows by user id."""
    rows: dict[str, dict] = {}
    offset = 0
    while True:
        response = await client.get(URL, params={"limit": 200, "offset": offset}, headers=bearer(admin))
        assert response.status_code == 200, response.text
        page = response.json()
        rows.update({item["id"]: item for item in page["items"]})
        offset += 200
        if offset >= page["total"]:
            return rows


async def _set_status(user_id: uuid.UUID, status: str) -> None:
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE users SET status = :status WHERE id = :uid"), {"status": status, "uid": user_id}
        )
        await session.commit()


@pytest.mark.asyncio
async def test_admin_sees_counts_storage_and_last_activity(
    async_client: httpx.AsyncClient, admin_user: User, health_user: uuid.UUID
):
    row = (await _all_rows(async_client, admin_user))[str(health_user)]

    assert row["document_count"] == 3, "private documents must be counted too"
    assert row["storage_bytes"] == 3_500
    assert row["status"] == "active" and row["quarantined"] is False
    assert row["role"] == "user"
    # The conversation (day 5) is newer than every document.
    assert datetime.fromisoformat(row["last_activity"]) == LONG_AGO + timedelta(days=5)


@pytest.mark.asyncio
async def test_only_numbers_are_returned_never_document_details(
    async_client: httpx.AsyncClient, admin_user: User, health_user: uuid.UUID
):
    response = await async_client.get(URL, params={"limit": 200}, headers=bearer(admin_user))

    assert response.status_code == 200
    for item in response.json()["items"]:
        assert set(item) == FIELDS
    assert "secret-" not in response.text


@pytest.mark.asyncio
async def test_quarantined_user_is_flagged(
    async_client: httpx.AsyncClient, admin_user: User, health_user: uuid.UUID
):
    await _set_status(health_user, "quarantined")

    row = (await _all_rows(async_client, admin_user))[str(health_user)]

    assert row["status"] == "quarantined"
    assert row["quarantined"] is True


@pytest.mark.asyncio
async def test_user_without_activity_has_zeros(
    async_client: httpx.AsyncClient, admin_user: User, test_user: User
):
    row = (await _all_rows(async_client, admin_user))[str(test_user.id)]

    assert row["document_count"] == 0
    assert row["storage_bytes"] == 0
    assert row["last_activity"] is None


@pytest.mark.asyncio
async def test_deleted_users_are_left_out(
    async_client: httpx.AsyncClient, admin_user: User, health_user: uuid.UUID
):
    async with _CleanupSessionLocal() as session:
        await session.execute(text("UPDATE users SET is_deleted = true WHERE id = :uid"), {"uid": health_user})
        await session.commit()

    assert str(health_user) not in await _all_rows(async_client, admin_user)


@pytest.mark.asyncio
async def test_pagination_with_limit_and_offset(
    async_client: httpx.AsyncClient, admin_user: User, test_user: User, health_user: uuid.UUID
):
    first = (await async_client.get(URL, params={"limit": 1, "offset": 0}, headers=bearer(admin_user))).json()
    second = (await async_client.get(URL, params={"limit": 1, "offset": 1}, headers=bearer(admin_user))).json()

    assert first["limit"] == 1 and first["offset"] == 0
    assert first["total"] >= 3
    assert len(first["items"]) == 1 and len(second["items"]) == 1
    assert first["items"][0]["id"] != second["items"][0]["id"]


@pytest.mark.asyncio
@pytest.mark.parametrize("params", [{"limit": 0}, {"limit": 201}, {"offset": -1}])
async def test_invalid_paging_gets_422(async_client: httpx.AsyncClient, admin_user: User, params):
    response = await async_client.get(URL, params=params, headers=bearer(admin_user))

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_non_admin_gets_403(async_client: httpx.AsyncClient, test_user: User):
    response = await async_client.get(URL, headers=bearer(test_user))

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_unauthenticated_request_gets_401(async_client: httpx.AsyncClient):
    response = await async_client.get(URL)

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_database_function_refuses_non_admin_sessions(health_user: uuid.UUID):
    """Even if called directly, the stats function only answers admin-bound sessions."""
    async with _CleanupSessionLocal() as session:
        await session.execute(text("SELECT set_config('app.user_role', 'user', true)"))
        with pytest.raises(DBAPIError):
            await session.execute(
                text("SELECT * FROM admin_user_health_stats(ARRAY[CAST(:uid AS uuid)])"),
                {"uid": health_user},
            )
