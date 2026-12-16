import re
import uuid

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.v1 import auth as auth_api
from backend.app.core.security import create_access_token, create_refresh_token
from backend.app.main import app
from backend.app.models.user import User
from backend.app.services.firebase_auth import FirebaseIdentity
from backend.tests.conftest import _CleanupSessionLocal, purge_test_users


async def _set_user_status(user_id: uuid.UUID, status: str) -> None:
    """Direct SQL update as superuser to set user status (quarantine/active)."""
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE users SET status = :status WHERE id = :user_id"),
            {"status": status, "user_id": user_id},
        )
        await session.commit()


def _mock_firebase_user(monkeypatch, user: User) -> None:
    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(
            uid=user.firebase_uid,
            email=user.email,
            full_name=user.full_name,
            email_verified=True,
        )

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)


@pytest_asyncio.fixture
async def verified_user(db_session: AsyncSession) -> User:
    """Create a verified Firebase test user with status='active'."""
    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        email=f"quarantine-test-{user_id.hex[:8]}@example.com",
        firebase_uid=f"fb-quarantine-{user_id.hex}",
        hashed_password=None,
        role="user",
        status="active",
        is_verified=True,
        is_deleted=False,
    )
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)

    yield user

    await purge_test_users(user_id)


@pytest.mark.asyncio
async def test_quarantined_user_firebase_login_is_rejected(
    async_client: httpx.AsyncClient, verified_user: User, monkeypatch
):
    """1. Quarantined user is rejected with 401 on POST /api/v1/auth/firebase."""
    _mock_firebase_user(monkeypatch, verified_user)
    await _set_user_status(verified_user.id, "quarantined")

    res = await async_client.post(
        "/api/v1/auth/firebase",
        json={"id_token": "valid-firebase-token"},
    )
    assert res.status_code == 401
    assert "access_token" not in res.json()


@pytest.mark.asyncio
async def test_access_token_issued_before_quarantine_is_rejected(
    async_client: httpx.AsyncClient, verified_user: User
):
    """2. An access token issued before quarantine is rejected on a protected route."""
    token = create_access_token(verified_user.id, role=verified_user.role)

    res_before = await async_client.get(
        "/api/v1/users/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert res_before.status_code == 200

    await _set_user_status(verified_user.id, "quarantined")

    res_after = await async_client.get(
        "/api/v1/users/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert res_after.status_code == 401


@pytest.mark.asyncio
async def test_refresh_token_of_quarantined_user_is_rejected(
    async_client: httpx.AsyncClient, verified_user: User
):
    """3. A refresh token of a quarantined user is rejected."""
    refresh_tok = create_refresh_token(verified_user.id)

    await _set_user_status(verified_user.id, "quarantined")

    res = await async_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": refresh_tok},
    )
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_quarantined_user_rejected_on_all_protected_routes(
    async_client: httpx.AsyncClient, verified_user: User
):
    """4. A quarantined user gets 401/403 on each protected route in the app."""
    paths = app.openapi()["paths"]
    protected_routes: list[tuple[str, str]] = []
    for path, methods in paths.items():
        for method, details in methods.items():
            if method.lower() in ("get", "post", "put", "patch", "delete"):
                sec = details.get("security", [])
                if any("HTTPBearer" in s for s in sec):
                    protected_routes.append((method.upper(), path))

    assert len(protected_routes) > 0, "No protected routes discovered"

    token = create_access_token(verified_user.id, role=verified_user.role)
    await _set_user_status(verified_user.id, "quarantined")

    for method, path in protected_routes:
        url = re.sub(r"\{[^}]+\}", str(uuid.uuid4()), path)
        res = await async_client.request(
            method,
            url,
            headers={"Authorization": f"Bearer {token}"},
            json={},
        )
        assert res.status_code in (401, 403), (
            f"Route {method} {url} returned {res.status_code}, expected 401 or 403"
        )


@pytest.mark.asyncio
async def test_active_user_is_still_allowed(
    async_client: httpx.AsyncClient, verified_user: User, monkeypatch
):
    """5. An active user can still sign in via Firebase, access protected routes, refresh, and logout."""
    _mock_firebase_user(monkeypatch, verified_user)

    login_res = await async_client.post(
        "/api/v1/auth/firebase",
        json={"id_token": "valid-firebase-token"},
    )
    assert login_res.status_code == 200
    tokens = login_res.json()
    access_token = tokens["access_token"]
    refresh_token = tokens["refresh_token"]

    me_res = await async_client.get(
        "/api/v1/users/me", headers={"Authorization": f"Bearer {access_token}"}
    )
    assert me_res.status_code == 200
    assert me_res.json()["email"] == verified_user.email

    refresh_res = await async_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": refresh_token},
    )
    assert refresh_res.status_code == 200
    new_refresh = refresh_res.json()["refresh_token"]

    logout_res = await async_client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {access_token}"},
        json={"refresh_token": new_refresh},
    )
    assert logout_res.status_code == 200


@pytest.mark.asyncio
async def test_status_read_failure_fails_closed(
    async_client: httpx.AsyncClient, verified_user: User, monkeypatch
):
    """6. A status read failure fails closed (rejects Firebase login, get_current_user, and refresh)."""
    _mock_firebase_user(monkeypatch, verified_user)
    token = create_access_token(verified_user.id, role=verified_user.role)
    refresh_tok = create_refresh_token(verified_user.id)

    def _exploding_status(self):
        raise RuntimeError("Database read failure for user status")

    monkeypatch.setattr(User, "status", property(_exploding_status))

    res_route = await async_client.get(
        "/api/v1/users/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert res_route.status_code == 401

    res_login = await async_client.post(
        "/api/v1/auth/firebase",
        json={"id_token": "valid-firebase-token"},
    )
    assert res_login.status_code == 401

    res_refresh = await async_client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": refresh_tok},
    )
    assert res_refresh.status_code == 401
