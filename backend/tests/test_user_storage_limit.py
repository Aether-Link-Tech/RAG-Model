"""Per-user storage limit set by an admin (FR-085 / AL-351).

PUT /api/v1/admin/users/{id}/storage-limit sets one user's limit (or null for the default
MAX_USER_STORAGE_BYTES). Uploads, the upload pre-check and the admin health dashboard all
use that user's own limit; other users keep theirs.
"""
from __future__ import annotations

import io
import uuid

import httpx
import pytest
from sqlalchemy import select, text

from backend.app.core.config import settings
from backend.app.models.audit import SecurityAuditLog
from backend.app.models.user import User
from backend.app.services import audit_log
from backend.tests.conftest import _CleanupSessionLocal, bearer

MB = 1024 * 1024
CHECK_URL = "/api/v1/documents/upload-check"


def _limit_url(user_id: uuid.UUID) -> str:
    return f"/api/v1/admin/users/{user_id}/storage-limit"


def _text(size: int) -> bytes:
    """`size` bytes of plain text, unique per call so uploads are never duplicates."""
    line = f"Notes {uuid.uuid4()}: quarterly figures and plans.\n".encode()
    return (line * (size // len(line) + 1))[:size]


async def _upload(client: httpx.AsyncClient, user: User, size: int) -> httpx.Response:
    return await client.post(
        "/api/v1/documents",
        headers=bearer(user),
        data={"visibility": "private"},
        files={"file": (f"notes-{uuid.uuid4().hex[:8]}.txt", io.BytesIO(_text(size)), "text/plain")},
    )


async def _set_limit(client: httpx.AsyncClient, admin: User, user: User, limit: int | None) -> httpx.Response:
    return await client.put(_limit_url(user.id), headers=bearer(admin), json={"storage_limit_bytes": limit})


async def _quota(client: httpx.AsyncClient, user: User) -> dict:
    response = await client.post(CHECK_URL, headers=bearer(user), json={"files": []})
    assert response.status_code == 200, response.text
    return response.json()


async def _clear_audit(*user_ids: uuid.UUID) -> None:
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("DELETE FROM security_audit_log WHERE user_id = ANY(:uids)"),
            {"uids": list(user_ids)},
        )
        await session.commit()


@pytest.fixture(autouse=True)
def _default_limit(monkeypatch):
    """A known default, whatever the local .env says."""
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1024 * MB)


@pytest.mark.asyncio
async def test_admin_sets_a_limit_and_uploads_follow_it(async_client, test_user, admin_user):
    try:
        response = await _set_limit(async_client, admin_user, test_user, 1 * MB)

        assert response.status_code == 200, response.text
        assert response.json() == {
            "user_id": str(test_user.id),
            "storage_limit_bytes": 1 * MB,
            "storage_limit_is_default": False,
            "storage_used_bytes": 0,
        }
        quota = await _quota(async_client, test_user)
        assert quota["storage_limit"] == 1 * MB and quota["storage_left"] == 1 * MB

        assert (await _upload(async_client, test_user, 700 * 1024)).status_code == 201
        refused = await _upload(async_client, test_user, 700 * 1024)

        assert refused.status_code == 413
        assert refused.json()["detail"] == (
            "Not enough storage. This file needs 700 KB, but you have 324 KB left of your 1 MB."
        )
    finally:
        await _clear_audit(test_user.id)


@pytest.mark.asyncio
async def test_null_puts_the_user_back_on_the_default(async_client, test_user, admin_user):
    try:
        assert (await _set_limit(async_client, admin_user, test_user, 1 * MB)).status_code == 200

        response = await _set_limit(async_client, admin_user, test_user, None)

        assert response.status_code == 200
        assert response.json()["storage_limit_bytes"] == 1024 * MB
        assert response.json()["storage_limit_is_default"] is True
        assert (await _quota(async_client, test_user))["storage_limit"] == 1024 * MB
        assert (await _upload(async_client, test_user, 700 * 1024)).status_code == 201
        assert (await _upload(async_client, test_user, 700 * 1024)).status_code == 201
    finally:
        await _clear_audit(test_user.id)


@pytest.mark.asyncio
async def test_a_limit_for_one_user_does_not_change_another(
    async_client, test_user, test_user_2, admin_user
):
    try:
        assert (await _set_limit(async_client, admin_user, test_user, 1 * MB)).status_code == 200

        assert (await _quota(async_client, test_user_2))["storage_limit"] == 1024 * MB
        assert (await _upload(async_client, test_user_2, 700 * 1024)).status_code == 201
        assert (await _upload(async_client, test_user_2, 700 * 1024)).status_code == 201
    finally:
        await _clear_audit(test_user.id, test_user_2.id)


@pytest.mark.asyncio
async def test_a_limit_below_current_use_blocks_new_uploads_but_keeps_files(
    async_client, test_user, admin_user
):
    try:
        assert (await _upload(async_client, test_user, 700 * 1024)).status_code == 201
        assert (await _upload(async_client, test_user, 700 * 1024)).status_code == 201

        response = await _set_limit(async_client, admin_user, test_user, 1 * MB)

        assert response.status_code == 200
        assert response.json()["storage_used_bytes"] == 1400 * 1024
        quota = await _quota(async_client, test_user)
        assert quota["storage_used"] == 1400 * 1024 and quota["storage_left"] == 0
        assert (await _upload(async_client, test_user, 1024)).status_code == 413
        listed = await async_client.get("/api/v1/documents", headers=bearer(test_user))
        assert listed.status_code == 200
        # The list also shows other users' public documents; count only this user's own.
        assert len([doc for doc in listed.json() if doc["is_owner"]]) == 2
    finally:
        await _clear_audit(test_user.id)


@pytest.mark.asyncio
async def test_health_dashboard_shows_each_users_limit(async_client, test_user, test_user_2, admin_user):
    try:
        assert (await _set_limit(async_client, admin_user, test_user, 5 * MB)).status_code == 200

        response = await async_client.get(
            "/api/v1/admin/users/health", headers=bearer(admin_user), params={"limit": 200}
        )

        assert response.status_code == 200
        rows = {item["id"]: item for item in response.json()["items"]}
        assert rows[str(test_user.id)]["storage_limit_bytes"] == 5 * MB
        assert rows[str(test_user.id)]["storage_limit_is_default"] is False
        assert rows[str(test_user_2.id)]["storage_limit_bytes"] == 1024 * MB
        assert rows[str(test_user_2.id)]["storage_limit_is_default"] is True
    finally:
        await _clear_audit(test_user.id)


@pytest.mark.asyncio
async def test_changing_a_limit_is_written_to_the_audit_log(async_client, test_user, admin_user):
    try:
        assert (await _set_limit(async_client, admin_user, test_user, 2 * MB)).status_code == 200
        assert (await _set_limit(async_client, admin_user, test_user, None)).status_code == 200

        async with _CleanupSessionLocal() as session:
            reasons = (
                await session.execute(
                    select(SecurityAuditLog.reason)
                    .where(
                        SecurityAuditLog.user_id == test_user.id,
                        SecurityAuditLog.event_type == audit_log.USER_STORAGE_LIMIT_CHANGED,
                    )
                    .order_by(SecurityAuditLog.created_at)
                )
            ).scalars().all()

        assert len(reasons) == 2
        assert f"actor_user_id={admin_user.id}" in reasons[0]
        assert f"from=default to={2 * MB}" in reasons[0]
        assert f"from={2 * MB} to=default" in reasons[1]
    finally:
        await _clear_audit(test_user.id)


@pytest.mark.asyncio
@pytest.mark.parametrize("limit", [0, -1, MB - 1, 1024 * 1024 * MB + 1])
async def test_limits_outside_1_mb_to_1_tb_are_refused(async_client, test_user, admin_user, limit):
    response = await _set_limit(async_client, admin_user, test_user, limit)

    assert response.status_code == 422


@pytest.mark.asyncio
async def test_only_admins_can_set_a_limit(async_client, test_user, test_user_2):
    as_user = await _set_limit(async_client, test_user_2, test_user, 5 * MB)
    no_login = await async_client.put(_limit_url(test_user.id), json={"storage_limit_bytes": 5 * MB})

    assert as_user.status_code == 403
    assert no_login.status_code == 401
    assert (await _quota(async_client, test_user))["storage_limit"] == 1024 * MB


@pytest.mark.asyncio
async def test_unknown_user_returns_404(async_client, admin_user):
    response = await async_client.put(
        _limit_url(uuid.uuid4()), headers=bearer(admin_user), json={"storage_limit_bytes": 5 * MB}
    )

    assert response.status_code == 404
