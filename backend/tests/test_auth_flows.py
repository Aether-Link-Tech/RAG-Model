"""End-to-end tests for Google-only authentication, refresh rotation, logout blacklist,
and confirmation that retired legacy auth endpoints are gone."""
from __future__ import annotations

from datetime import timedelta
import uuid

import pytest
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.v1 import auth as auth_api
from backend.app.core.redis import set_redis_client
from backend.app.core.security import (
    TokenValidationError,
    create_access_token,
    create_refresh_token,
    decode_access_token,
    decode_refresh_token,
)
from backend.app.models.user import User
from backend.app.services.auth_state import _token_key
from backend.app.services.firebase_auth import FirebaseIdentity
from backend.tests.conftest import purge_test_users


class _BrokenRedis:
    async def exists(self, *_args, **_kwargs):
        raise RedisConnectionError("redis down")

    async def set(self, *_args, **_kwargs):
        raise RedisConnectionError("redis down")


async def _make_firebase_user(
    db: AsyncSession,
    *,
    role: str = "user",
    is_verified: bool = True,
    is_deleted: bool = False,
) -> User:
    uid = uuid.uuid4()
    user = User(
        id=uid,
        email=f"authflow-{uid.hex[:8]}@example.com",
        firebase_uid=f"fb-{uid.hex}",
        hashed_password=None,
        full_name="Auth Flow User",
        role=role,
        is_verified=is_verified,
        is_deleted=is_deleted,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _firebase_login(async_client, user: User, monkeypatch):
    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(
            uid=user.firebase_uid,
            email=user.email,
            full_name=user.full_name,
            email_verified=True,
        )

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)
    return await async_client.post("/api/v1/auth/firebase", json={"id_token": "valid-token"})


# --- 1. Retired legacy endpoints are gone -------------------------------------------


@pytest.mark.asyncio
async def test_legacy_auth_endpoints_are_removed(async_client):
    assert (await async_client.post("/api/v1/auth/register", json={})).status_code == 404
    assert (await async_client.post("/api/v1/auth/login", json={})).status_code == 404
    assert (await async_client.get("/api/v1/auth/verify-email", params={"token": "x"})).status_code == 404
    assert (await async_client.post("/api/v1/auth/resend-verification", json={})).status_code == 404
    assert (await async_client.post("/api/v1/users", json={})).status_code == 405


# --- 2. Refresh tokens & rotation ---------------------------------------------------


@pytest.mark.asyncio
async def test_firebase_login_returns_access_and_refresh_tokens_with_type_separation(
    async_client, db_session, monkeypatch
):
    user = await _make_firebase_user(db_session)
    try:
        res = await _firebase_login(async_client, user, monkeypatch)
        assert res.status_code == 200
        body = res.json()
        access_tok = body["access_token"]
        refresh_tok = body["refresh_token"]

        assert decode_access_token(access_tok)["user_id"] == user.id
        assert decode_refresh_token(refresh_tok)["user_id"] == user.id

        # Access token cannot be decoded as refresh token and vice versa
        with pytest.raises(TokenValidationError):
            decode_refresh_token(access_tok)
        with pytest.raises(TokenValidationError):
            decode_access_token(refresh_tok)
    finally:
        await purge_test_users(user.id)


@pytest.mark.asyncio
async def test_refresh_rotates_token_and_picks_up_updated_role(
    async_client, db_session, monkeypatch
):
    user = await _make_firebase_user(db_session, role="user")
    try:
        login = await _firebase_login(async_client, user, monkeypatch)
        refresh_1 = login.json()["refresh_token"]

        # Promote user in DB; refresh should re-read role from PostgreSQL
        user.role = "admin"
        await db_session.commit()

        refreshed = await async_client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_1})
        assert refreshed.status_code == 200
        body = refreshed.json()
        assert decode_access_token(body["access_token"])["role"] == "admin"
        assert body["refresh_token"] != refresh_1

        # Consumed refresh token is blacklisted
        reused = await async_client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_1})
        assert reused.status_code == 401
    finally:
        await purge_test_users(user.id)


@pytest.mark.asyncio
async def test_refresh_rejects_bad_expired_and_deleted_users(async_client, db_session):
    user = await _make_firebase_user(db_session, is_deleted=True)
    try:
        assert (await async_client.post("/api/v1/auth/refresh", json={"refresh_token": "garbage"})).status_code == 401
        expired = create_refresh_token(user.id, expires_delta=timedelta(seconds=-5))
        assert (await async_client.post("/api/v1/auth/refresh", json={"refresh_token": expired})).status_code == 401
        deleted_tok = create_refresh_token(user.id)
        assert (await async_client.post("/api/v1/auth/refresh", json={"refresh_token": deleted_tok})).status_code == 401
    finally:
        await purge_test_users(user.id)


# --- 3. Logout & Redis token blacklist ----------------------------------------------


@pytest.mark.asyncio
async def test_logout_revokes_access_and_refresh_tokens_with_matching_ttl(
    async_client, db_session, fake_redis, monkeypatch
):
    user = await _make_firebase_user(db_session)
    try:
        login = await _firebase_login(async_client, user, monkeypatch)
        access_tok = login.json()["access_token"]
        refresh_tok = login.json()["refresh_token"]

        res = await async_client.post(
            "/api/v1/auth/logout",
            headers={"Authorization": f"Bearer {access_tok}"},
            json={"refresh_token": refresh_tok},
        )
        assert res.status_code == 200

        # Both tokens are blacklisted with positive TTL
        assert await fake_redis.ttl(_token_key(access_tok)) > 0
        assert await fake_redis.ttl(_token_key(refresh_tok)) > 0

        # Revoked access token rejected on /users/me; revoked refresh token rejected on /auth/refresh
        assert (
            await async_client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {access_tok}"})
        ).status_code == 401
        assert (
            await async_client.post("/api/v1/auth/refresh", json={"refresh_token": refresh_tok})
        ).status_code == 401
    finally:
        await purge_test_users(user.id)


@pytest.mark.asyncio
async def test_logout_cannot_revoke_another_users_refresh_token(async_client, db_session):
    alice = await _make_firebase_user(db_session)
    bob = await _make_firebase_user(db_session)
    try:
        alice_access = create_access_token(alice.id, role=alice.role)
        bob_refresh = create_refresh_token(bob.id)

        res = await async_client.post(
            "/api/v1/auth/logout",
            headers={"Authorization": f"Bearer {alice_access}"},
            json={"refresh_token": bob_refresh},
        )
        assert res.status_code == 200

        # Bob's refresh token must still work
        bob_res = await async_client.post("/api/v1/auth/refresh", json={"refresh_token": bob_refresh})
        assert bob_res.status_code == 200
    finally:
        await purge_test_users(alice.id, bob.id)


@pytest.mark.asyncio
async def test_logout_requires_authentication(async_client):
    assert (await async_client.post("/api/v1/auth/logout", json={})).status_code == 401


@pytest.mark.asyncio
async def test_protected_routes_fail_closed_503_when_redis_is_down(async_client, db_session):
    user = await _make_firebase_user(db_session)
    token = create_access_token(user.id, role=user.role)
    set_redis_client(_BrokenRedis())
    try:
        res = await async_client.get(
            "/api/v1/users/me",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert res.status_code == 503
    finally:
        await purge_test_users(user.id)
