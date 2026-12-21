"""FR-007 encryption at rest: AES-256-GCM PII fields, blind-index lookup, and plaintext user email/name."""
import base64
import hashlib
import uuid

import pytest
from sqlalchemy import select, text

from backend.app.core import crypto
from backend.app.core.config import settings
from backend.app.models.user import User
from backend.tests.conftest import TestingSessionLocal, _CleanupSessionLocal, purge_test_users


def test_aes_gcm_roundtrip_is_randomised_and_tamper_evident():
    first = crypto.encrypt_text("alice@example.com")
    second = crypto.encrypt_text("alice@example.com")
    assert first != second  # random nonce per value
    assert first.startswith("v1:")
    assert crypto.decrypt_text(first) == "alice@example.com"

    blob = bytearray(base64.b64decode(first[3:]))
    blob[-1] ^= 0x01
    with pytest.raises(crypto.DecryptionError):
        crypto.decrypt_text("v1:" + base64.b64encode(bytes(blob)).decode())


def test_explicit_keys_are_validated(monkeypatch):
    monkeypatch.setattr(settings, "PII_ENCRYPTION_KEY", base64.b64encode(b"short").decode())
    crypto.reset_key_cache()
    try:
        with pytest.raises(ValueError, match="32 bytes"):
            crypto.encrypt_text("x")
    finally:
        monkeypatch.setattr(settings, "PII_ENCRYPTION_KEY", "")
        crypto.reset_key_cache()


def test_blind_index_is_keyed_and_normalised():
    assert crypto.email_index("Alice@Example.com ") == crypto.email_index("alice@example.com")
    assert crypto.email_index("alice@example.com") != hashlib.sha256(b"alice@example.com").hexdigest()


@pytest.mark.asyncio
async def test_email_and_full_name_are_plaintext_and_normalized_in_postgres():
    raw_email = f"PII-{uuid.uuid4().hex[:8]}@Example.COM "
    normalised = crypto.normalize_email(raw_email)
    async with TestingSessionLocal() as session:
        user = User(email=raw_email, full_name="Marie Curie", hashed_password=None)
        session.add(user)
        await session.commit()
        uid = user.id
    try:
        async with _CleanupSessionLocal() as raw:
            row = (
                await raw.execute(
                    text("SELECT email, full_name, hashed_password FROM users WHERE id = :id"),
                    {"id": uid},
                )
            ).one()
            cols = {
                r[0]
                for r in (
                    await raw.execute(
                        text(
                            "SELECT column_name FROM information_schema.columns "
                            "WHERE table_schema = 'public' AND table_name = 'users'"
                        )
                    )
                ).all()
            }
        assert row.email == normalised
        assert not row.email.startswith("v1:")
        assert row.full_name == "Marie Curie"
        assert "email_hash" not in cols
        assert row.hashed_password is None

        # ORM looks users up directly by normalized plaintext email
        async with TestingSessionLocal() as session:
            found = (
                await session.execute(select(User).where(User.email == crypto.normalize_email(raw_email.upper())))
            ).scalar_one()
            assert found.email == normalised and found.full_name == "Marie Curie"
    finally:
        await purge_test_users(uid)


@pytest.mark.asyncio
async def test_api_never_returns_ciphertext(async_client, test_user):
    from backend.tests.conftest import bearer

    me = (await async_client.get("/api/v1/users/me", headers=bearer(test_user))).json()
    assert me["email"] == test_user.email
    assert not me["email"].startswith("v1:")
