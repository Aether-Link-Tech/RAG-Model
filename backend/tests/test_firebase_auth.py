"""Phase 2 tests: Firebase Admin verification, /api/v1/auth/firebase, and session lifecycle."""
from __future__ import annotations

from types import SimpleNamespace
import uuid

from firebase_admin import auth as fb_auth
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.v1 import auth as auth_api
from backend.app.core.roles import UserRole
from backend.app.core.security import decode_access_token, decode_refresh_token
from backend.app.models.user import User
from backend.app.services import firebase_auth as fb_service
from backend.app.services.firebase_auth import (
    FirebaseAuthUnavailableError,
    FirebaseEmailNotVerifiedError,
    FirebaseIdentity,
    FirebaseTokenError,
    verify_firebase_id_token,
)
from backend.tests.conftest import purge_test_users


def _mock_firebase_app(monkeypatch, project_id: str = "rag-project-84197"):
    fake_app = SimpleNamespace(project_id=project_id)
    monkeypatch.setattr(fb_service, "_get_firebase_app", lambda: fake_app)
    return fake_app


# --- 1. Firebase ID Token Verification Unit Tests -----------------------------------


@pytest.mark.asyncio
async def test_verify_firebase_id_token_valid_payload(monkeypatch):
    _mock_firebase_app(monkeypatch, "rag-project-84197")
    captured = {}

    def _fake_verify(token, app=None, check_revoked=False):
        captured["token"] = token
        captured["check_revoked"] = check_revoked
        return {
            "aud": "rag-project-84197",
            "iss": "https://securetoken.google.com/rag-project-84197",
            "firebase": {"sign_in_provider": "google.com"},
            "uid": "firebase-uid-valid-1",
            "sub": "firebase-uid-valid-1",
            "email": "  Alice@Example.com ",
            "email_verified": True,
            "name": "  Alice Example  ",
        }

    monkeypatch.setattr(fb_auth, "verify_id_token", _fake_verify)

    identity = await verify_firebase_id_token("valid-firebase-id-token")
    assert captured["check_revoked"] is True
    assert identity == FirebaseIdentity(
        uid="firebase-uid-valid-1",
        email="alice@example.com",
        full_name="Alice Example",
        email_verified=True,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "exc",
    [
        fb_auth.InvalidIdTokenError("bad signature"),
        fb_auth.ExpiredIdTokenError("token expired", cause=None),
        fb_auth.RevokedIdTokenError("token revoked"),
        fb_auth.UserDisabledError("user disabled"),
    ],
)
async def test_verify_firebase_id_token_rejects_invalid_expired_revoked_disabled(monkeypatch, exc):
    _mock_firebase_app(monkeypatch, "rag-project-84197")

    def _raise(*_args, **_kwargs):
        raise exc

    monkeypatch.setattr(fb_auth, "verify_id_token", _raise)

    with pytest.raises(FirebaseTokenError):
        await verify_firebase_id_token("bad-token")


@pytest.mark.asyncio
async def test_verify_firebase_id_token_rejects_wrong_audience(monkeypatch):
    _mock_firebase_app(monkeypatch, "rag-project-84197")
    monkeypatch.setattr(
        fb_auth,
        "verify_id_token",
        lambda *_a, **_kw: {
            "aud": "some-other-project",
            "iss": "https://securetoken.google.com/rag-project-84197",
            "uid": "uid-1",
            "email": "alice@example.com",
            "email_verified": True,
        },
    )
    with pytest.raises(FirebaseTokenError, match="audience or issuer"):
        await verify_firebase_id_token("wrong-aud-token")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "firebase_claim",
    [
        None,
        {},
        {"sign_in_provider": "password"},
        {"sign_in_provider": "github.com"},
        {"sign_in_provider": "anonymous"},
    ],
)
async def test_verify_firebase_id_token_rejects_non_google_or_missing_provider(
    monkeypatch, firebase_claim
):
    _mock_firebase_app(monkeypatch, "rag-project-84197")
    payload = {
        "aud": "rag-project-84197",
        "iss": "https://securetoken.google.com/rag-project-84197",
        "uid": "uid-non-google",
        "email": "user@example.com",
        "email_verified": True,
    }
    if firebase_claim is not None:
        payload["firebase"] = firebase_claim

    monkeypatch.setattr(fb_auth, "verify_id_token", lambda *_a, **_kw: payload)
    with pytest.raises(FirebaseTokenError, match="Google sign-in"):
        await verify_firebase_id_token("non-google-token")


@pytest.mark.asyncio
async def test_verify_firebase_id_token_rejects_unverified_email(monkeypatch):
    _mock_firebase_app(monkeypatch, "rag-project-84197")
    monkeypatch.setattr(
        fb_auth,
        "verify_id_token",
        lambda *_a, **_kw: {
            "aud": "rag-project-84197",
            "iss": "https://securetoken.google.com/rag-project-84197",
            "firebase": {"sign_in_provider": "google.com"},
            "uid": "uid-unverified",
            "email": "unverified@example.com",
            "email_verified": False,
        },
    )
    with pytest.raises(FirebaseEmailNotVerifiedError):
        await verify_firebase_id_token("unverified-email-token")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "claims",
    [
        {"aud": "rag-project-84197", "iss": "https://securetoken.google.com/rag-project-84197", "firebase": {"sign_in_provider": "google.com"}, "email": "a@example.com", "email_verified": True},
        {"aud": "rag-project-84197", "iss": "https://securetoken.google.com/rag-project-84197", "firebase": {"sign_in_provider": "google.com"}, "uid": "u1", "email_verified": True},
        {"aud": "rag-project-84197", "iss": "https://securetoken.google.com/rag-project-84197", "firebase": {"sign_in_provider": "google.com"}, "uid": "u1", "email": "not-an-email", "email_verified": True},
    ],
)
async def test_verify_firebase_id_token_rejects_missing_uid_or_email(monkeypatch, claims):
    _mock_firebase_app(monkeypatch, "rag-project-84197")
    monkeypatch.setattr(fb_auth, "verify_id_token", lambda *_a, **_kw: claims)
    with pytest.raises(FirebaseTokenError):
        await verify_firebase_id_token("missing-claim-token")


@pytest.mark.asyncio
async def test_verify_firebase_id_token_unavailable_on_cert_fetch_error(monkeypatch):
    _mock_firebase_app(monkeypatch, "rag-project-84197")

    def _raise(*_args, **_kwargs):
        raise fb_auth.CertificateFetchError("network error", cause=None)

    monkeypatch.setattr(fb_auth, "verify_id_token", _raise)
    with pytest.raises(FirebaseAuthUnavailableError):
        await verify_firebase_id_token("token")


# --- 2. Endpoint, Provisioning, Conflict, Quarantine & Session Lifecycle Tests ------


@pytest.mark.asyncio
async def test_firebase_login_provisions_new_non_admin_user_and_issues_internal_jwts(
    async_client, db_session, monkeypatch
):
    uid = f"fb-new-{uuid.uuid4().hex}"
    email = f"new-google-{uuid.uuid4().hex[:8]}@example.com"

    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(
            uid=uid,
            email=email,
            full_name="New Google User",
            email_verified=True,
        )

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)

    created_user_id: uuid.UUID | None = None
    try:
        res = await async_client.post("/api/v1/auth/firebase", json={"id_token": "valid-token"})
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["token_type"] == "bearer"
        assert body["access_token"]
        assert body["refresh_token"]
        assert body["user"]["email"] == email
        assert body["user"]["full_name"] == "New Google User"
        assert body["user"]["role"] == UserRole.USER.value  # Never auto-admin
        assert body["user"]["is_verified"] is True

        created_user_id = uuid.UUID(body["user"]["id"])
        access_claims = decode_access_token(body["access_token"])
        refresh_claims = decode_refresh_token(body["refresh_token"])
        assert access_claims["user_id"] == created_user_id
        assert access_claims["role"] == UserRole.USER.value
        assert refresh_claims["user_id"] == created_user_id

        # DB row has firebase_uid set and hashed_password=None
        db_user = (
            await db_session.execute(select(User).where(User.id == created_user_id))
        ).scalar_one()
        assert db_user.firebase_uid == uid
        assert db_user.hashed_password is None

        # Internal JWT works on protected /users/me (RLS + CurrentUser)
        me = await async_client.get(
            "/api/v1/users/me",
            headers={"Authorization": f"Bearer {body['access_token']}"},
        )
        assert me.status_code == 200
        assert me.json()["id"] == str(created_user_id)

        # Refresh rotation works and blacklists old refresh token
        refreshed = await async_client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": body["refresh_token"]},
        )
        assert refreshed.status_code == 200
        new_access = refreshed.json()["access_token"]
        new_refresh = refreshed.json()["refresh_token"]
        assert new_refresh != body["refresh_token"]

        reused = await async_client.post(
            "/api/v1/auth/refresh",
            json={"refresh_token": body["refresh_token"]},
        )
        assert reused.status_code == 401

        # Logout revokes both access and refresh tokens in Redis blacklist
        logged_out = await async_client.post(
            "/api/v1/auth/logout",
            headers={"Authorization": f"Bearer {new_access}"},
            json={"refresh_token": new_refresh},
        )
        assert logged_out.status_code == 200

        after_logout = await async_client.get(
            "/api/v1/users/me",
            headers={"Authorization": f"Bearer {new_access}"},
        )
        assert after_logout.status_code == 401
    finally:
        if created_user_id is not None:
            await purge_test_users(created_user_id)


@pytest.mark.asyncio
async def test_firebase_login_resolves_existing_user_by_firebase_uid(
    async_client, db_session, monkeypatch
):
    user_id = uuid.uuid4()
    uid = f"fb-existing-{uuid.uuid4().hex}"
    email = f"existing-fb-{user_id.hex[:8]}@example.com"
    existing = User(
        id=user_id,
        email=email,
        firebase_uid=uid,
        hashed_password=None,
        full_name="Existing Admin",
        role=UserRole.ADMIN.value,
        is_verified=True,
        status="active",
    )
    db_session.add(existing)
    await db_session.commit()

    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(uid=uid, email=email, full_name="Existing Admin", email_verified=True)

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)

    try:
        res = await async_client.post("/api/v1/auth/firebase", json={"id_token": "valid-token"})
        assert res.status_code == 200
        body = res.json()
        assert body["user"]["id"] == str(user_id)
        assert body["user"]["role"] == UserRole.ADMIN.value
    finally:
        await purge_test_users(user_id)


@pytest.mark.asyncio
async def test_firebase_login_rejects_legacy_email_conflict_without_auto_linking(
    async_client, db_session, monkeypatch
):
    legacy_id = uuid.uuid4()
    email = f"legacy-conflict-{legacy_id.hex[:8]}@example.com"
    legacy_user = User(
        id=legacy_id,
        email=email,
        firebase_uid=None,
        hashed_password="$2b$12$legacyplaceholderhashvalue00000000000000000000000000",
        role=UserRole.USER.value,
        is_verified=True,
        status="active",
    )
    db_session.add(legacy_user)
    await db_session.commit()

    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(
            uid=f"fb-attacker-{uuid.uuid4().hex}",
            email=email,
            full_name="Conflicting User",
            email_verified=True,
        )

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)

    try:
        res = await async_client.post("/api/v1/auth/firebase", json={"id_token": "valid-token"})
        assert res.status_code == 409
        assert "not linked" in res.json()["detail"].lower()

        # Legacy row must remain untouched (no firebase_uid attached, password intact)
        await db_session.refresh(legacy_user)
        assert legacy_user.firebase_uid is None
        assert legacy_user.hashed_password is not None
    finally:
        await purge_test_users(legacy_id)


@pytest.mark.asyncio
async def test_firebase_login_rejects_quarantined_and_deleted_users(
    async_client, db_session, monkeypatch
):
    q_id = uuid.uuid4()
    q_uid = f"fb-quarantined-{uuid.uuid4().hex}"
    d_id = uuid.uuid4()
    d_uid = f"fb-deleted-{uuid.uuid4().hex}"

    db_session.add_all(
        [
            User(
                id=q_id,
                email=f"q-{q_id.hex[:8]}@example.com",
                firebase_uid=q_uid,
                hashed_password=None,
                role=UserRole.USER.value,
                is_verified=True,
                status="quarantined",
            ),
            User(
                id=d_id,
                email=f"d-{d_id.hex[:8]}@example.com",
                firebase_uid=d_uid,
                hashed_password=None,
                role=UserRole.USER.value,
                is_verified=True,
                status="active",
                is_deleted=True,
            ),
        ]
    )
    await db_session.commit()

    try:
        async def _verify_q(_token: str) -> FirebaseIdentity:
            return FirebaseIdentity(uid=q_uid, email=f"q-{q_id.hex[:8]}@example.com", full_name=None, email_verified=True)

        monkeypatch.setattr(auth_api, "verify_firebase_id_token", _verify_q)
        res_q = await async_client.post("/api/v1/auth/firebase", json={"id_token": "tok-q"})
        assert res_q.status_code == 401

        async def _verify_d(_token: str) -> FirebaseIdentity:
            return FirebaseIdentity(uid=d_uid, email=f"d-{d_id.hex[:8]}@example.com", full_name=None, email_verified=True)

        monkeypatch.setattr(auth_api, "verify_firebase_id_token", _verify_d)
        res_d = await async_client.post("/api/v1/auth/firebase", json={"id_token": "tok-d"})
        assert res_d.status_code == 401
    finally:
        await purge_test_users(q_id, d_id)


@pytest.mark.asyncio
async def test_firebase_login_rejects_invalid_and_unverified_tokens_without_creating_user(
    async_client, db_session, monkeypatch
):
    async def _fail_invalid(_token: str) -> FirebaseIdentity:
        raise FirebaseTokenError("Invalid or expired authentication token.")

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fail_invalid)
    r1 = await async_client.post("/api/v1/auth/firebase", json={"id_token": "bad"})
    assert r1.status_code == 401
    assert "access_token" not in r1.json()

    async def _fail_unverified(_token: str) -> FirebaseIdentity:
        raise FirebaseEmailNotVerifiedError("A verified Google email address is required to sign in.")

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fail_unverified)
    r2 = await async_client.post("/api/v1/auth/firebase", json={"id_token": "unverified"})
    assert r2.status_code == 403
    assert "access_token" not in r2.json()


@pytest.mark.asyncio
async def test_returning_user_email_sync_handles_concurrent_integrity_error_cleanly(
    async_client, db_session, monkeypatch
):
    user_id = uuid.uuid4()
    other_id = uuid.uuid4()
    uid = f"fb-race-{uuid.uuid4().hex}"
    original_email = f"orig-{user_id.hex[:8]}@example.com"
    contested_email = f"contested-{other_id.hex[:8]}@example.com"

    user = User(
        id=user_id,
        email=original_email,
        firebase_uid=uid,
        hashed_password=None,
        full_name="Race User",
        role=UserRole.USER.value,
        is_verified=True,
        status="active",
    )
    other = User(
        id=other_id,
        email=f"other-{other_id.hex[:8]}@example.com",
        firebase_uid=f"fb-other-{uuid.uuid4().hex}",
        hashed_password=None,
        full_name="Other User",
        role=UserRole.USER.value,
        is_verified=True,
        status="active",
    )
    db_session.add_all([user, other])
    await db_session.commit()

    async def _fake_verify(_token: str) -> FirebaseIdentity:
        return FirebaseIdentity(
            uid=uid,
            email=contested_email,
            full_name="Race User",
            email_verified=True,
        )

    monkeypatch.setattr(auth_api, "verify_firebase_id_token", _fake_verify)

    # Simulate a concurrent writer claiming `contested_email` between SELECT and COMMIT
    real_commit = AsyncSession.commit
    tripped = {"done": False}

    async def _flaky_commit(self):
        if not tripped["done"]:
            tripped["done"] = True
            raise IntegrityError("UPDATE users", {}, Exception("duplicate key ix_users_email"))
        return await real_commit(self)

    monkeypatch.setattr(AsyncSession, "commit", _flaky_commit)

    try:
        res = await async_client.post("/api/v1/auth/firebase", json={"id_token": "valid-token"})
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["user"]["id"] == str(user_id)
        # Original email and firebase_uid are preserved after rollback
        assert body["user"]["email"] == original_email
        assert tripped["done"] is True

        db_session.expire_all()
        refreshed = (
            await db_session.execute(select(User).where(User.id == user_id))
        ).scalar_one()
        assert refreshed.firebase_uid == uid
        assert refreshed.email == original_email
    finally:
        monkeypatch.setattr(AsyncSession, "commit", real_commit)
        await purge_test_users(user_id, other_id)
