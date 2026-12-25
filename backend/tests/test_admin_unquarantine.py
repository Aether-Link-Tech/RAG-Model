"""API tests for POST /api/v1/admin/users/{user_id}/unquarantine (FR-074 / AL-268)."""
from __future__ import annotations

import uuid

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.v1 import auth as auth_api
from backend.app.models.audit import SecurityAuditLog
from backend.app.models.user import User
from backend.app.services import audit_log
from backend.app.services.firebase_auth import FirebaseIdentity
from backend.tests.conftest import _CleanupSessionLocal, bearer, purge_test_users


def _url(user_id: uuid.UUID | str) -> str:
    return f"/api/v1/admin/users/{user_id}/unquarantine"


async def _set_status(user_id: uuid.UUID, status: str) -> None:
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE users SET status = :status WHERE id = :uid"),
            {"status": status, "uid": user_id},
        )
        await session.commit()


async def _status(user_id: uuid.UUID) -> str:
    async with _CleanupSessionLocal() as session:
        return (
            await session.execute(text("SELECT status FROM users WHERE id = :uid"), {"uid": user_id})
        ).scalar_one()


async def _unquarantine_events(user_id: uuid.UUID) -> list[SecurityAuditLog]:
    async with _CleanupSessionLocal() as session:
        rows = await session.execute(
            select(SecurityAuditLog).where(
                SecurityAuditLog.user_id == user_id,
                SecurityAuditLog.event_type == audit_log.USER_UNQUARANTINED,
            )
        )
        return list(rows.scalars().all())


async def _clear_audit(user_id: uuid.UUID) -> None:
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("DELETE FROM security_audit_log WHERE user_id = :uid"), {"uid": user_id}
        )
        await session.commit()


@pytest_asyncio.fixture
async def quarantined_user(db_session: AsyncSession) -> User:
    """A verified Firebase user locked by quarantine."""
    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        email=f"unquarantine-{user_id.hex[:8]}@example.com",
        firebase_uid=f"fb-unquarantine-{user_id.hex}",
        hashed_password=None,
        role="user",
        is_verified=True,
        is_deleted=False,
    )
    db_session.add(user)
    await db_session.commit()
    await _set_status(user_id, "quarantined")

    yield user

    await _clear_audit(user_id)
    await purge_test_users(user_id)


async def _login(client: httpx.AsyncClient, user: User, monkeypatch) -> int:
    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(
            uid=user.firebase_uid,
            email=user.email,
            full_name=user.full_name,
            email_verified=True,
        )

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)
    response = await client.post("/api/v1/auth/firebase", json={"id_token": "valid-firebase-token"})
    return response.status_code


@pytest.mark.asyncio
async def test_admin_lifts_quarantine_and_user_can_log_in_again(
    async_client: httpx.AsyncClient, admin_user: User, quarantined_user: User, monkeypatch
):
    assert await _login(async_client, quarantined_user, monkeypatch) == 401

    response = await async_client.post(_url(quarantined_user.id), headers=bearer(admin_user))

    assert response.status_code == 200
    body = response.json()
    assert body["id"] == str(quarantined_user.id)
    assert body["status"] == "active"
    assert await _status(quarantined_user.id) == "active"
    assert await _login(async_client, quarantined_user, monkeypatch) == 200


@pytest.mark.asyncio
async def test_unquarantine_writes_an_audit_entry_naming_the_admin(
    async_client: httpx.AsyncClient, admin_user: User, quarantined_user: User
):
    response = await async_client.post(_url(quarantined_user.id), headers=bearer(admin_user))
    assert response.status_code == 200

    events = await _unquarantine_events(quarantined_user.id)
    assert len(events) == 1
    assert f"actor_user_id={admin_user.id}" in events[0].reason


@pytest.mark.asyncio
async def test_non_admin_gets_403_and_user_stays_quarantined(
    async_client: httpx.AsyncClient, test_user: User, quarantined_user: User
):
    response = await async_client.post(_url(quarantined_user.id), headers=bearer(test_user))

    assert response.status_code == 403
    assert await _status(quarantined_user.id) == "quarantined"
    assert await _unquarantine_events(quarantined_user.id) == []


@pytest.mark.asyncio
async def test_unauthenticated_request_gets_401(
    async_client: httpx.AsyncClient, quarantined_user: User
):
    response = await async_client.post(_url(quarantined_user.id))

    assert response.status_code == 401
    assert await _status(quarantined_user.id) == "quarantined"


@pytest.mark.asyncio
async def test_unknown_user_gets_404(async_client: httpx.AsyncClient, admin_user: User):
    response = await async_client.post(_url(uuid.uuid4()), headers=bearer(admin_user))

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_active_user_gets_409_without_audit_entry(
    async_client: httpx.AsyncClient, admin_user: User, quarantined_user: User
):
    await _set_status(quarantined_user.id, "active")

    response = await async_client.post(_url(quarantined_user.id), headers=bearer(admin_user))

    assert response.status_code == 409
    assert await _unquarantine_events(quarantined_user.id) == []


@pytest.mark.asyncio
async def test_invalid_user_id_gets_422(async_client: httpx.AsyncClient, admin_user: User):
    response = await async_client.post(_url("not-a-uuid"), headers=bearer(admin_user))

    assert response.status_code == 422
