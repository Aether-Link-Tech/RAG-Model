"""Phase 1 tests: Firebase Authentication database & configuration foundation."""
from __future__ import annotations

import importlib.util
from pathlib import Path
from unittest.mock import MagicMock
import uuid

from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory
import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from backend.app.core.config import Settings
from backend.app.models.user import User
from backend.tests.conftest import purge_test_users

MIGRATION_PATH = (
    Path(__file__).resolve().parents[1]
    / "alembic"
    / "versions"
    / "c4d8e2f1a903_add_firebase_uid_and_nullable_hashed_password.py"
)


def _load_migration_module():
    spec = importlib.util.spec_from_file_location("migration_c4d8e2f1a903", MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# --- 1. Configuration & dependency readiness --------------------------------------


def test_firebase_admin_dependency_is_importable():
    import firebase_admin  # noqa: F401

    assert firebase_admin is not None


def test_firebase_config_is_optional_by_default():
    cfg = Settings(
        ENV="development",
        FIREBASE_PROJECT_ID="",
        FIREBASE_CLIENT_EMAIL="",
        FIREBASE_PRIVATE_KEY="",
    )
    assert cfg.FIREBASE_PROJECT_ID == ""
    assert cfg.FIREBASE_CLIENT_EMAIL == ""
    assert cfg.FIREBASE_PRIVATE_KEY == ""
    assert cfg.firebase_private_key_pem == ""
    assert cfg.firebase_admin_configured is False


def test_firebase_private_key_unescapes_newlines_and_quotes():
    fake_escaped_pem = (
        '"-----BEGIN PRIVATE KEY-----\\nFAKE_TEST_BODY_LINE_1\\n'
        'FAKE_TEST_BODY_LINE_2\\n-----END PRIVATE KEY-----\\n"'
    )
    cfg = Settings(
        ENV="development",
        FIREBASE_PROJECT_ID="example-test-project",
        FIREBASE_CLIENT_EMAIL="firebase-adminsdk@example-test-project.iam.gserviceaccount.com",
        FIREBASE_PRIVATE_KEY=fake_escaped_pem,
    )
    pem = cfg.firebase_private_key_pem
    assert pem.startswith("-----BEGIN PRIVATE KEY-----\n")
    assert "\nFAKE_TEST_BODY_LINE_1\nFAKE_TEST_BODY_LINE_2\n" in pem
    assert "\\n" not in pem
    assert cfg.firebase_admin_configured is True


def test_firebase_invalid_private_key_rejected_without_exposing_secret():
    sentinel_secret = "super-secret-invalid-key-do-not-leak-987654"
    with pytest.raises(ValueError) as exc_info:
        Settings(
            ENV="development",
            FIREBASE_PROJECT_ID="example-test-project",
            FIREBASE_CLIENT_EMAIL="firebase-adminsdk@example-test-project.iam.gserviceaccount.com",
            FIREBASE_PRIVATE_KEY=sentinel_secret,
        )
    error_message = str(exc_info.value)
    assert "FIREBASE_PRIVATE_KEY" in error_message
    assert sentinel_secret not in error_message


# --- 2. Migration graph & downgrade safety ----------------------------------------


def test_alembic_has_single_head_chained_after_b7e4c9a2f105():
    alembic_ini = Path(__file__).resolve().parents[1] / "alembic.ini"
    script = ScriptDirectory.from_config(AlembicConfig(str(alembic_ini)))
    heads = script.get_heads()
    assert len(heads) == 1
    # Later migrations may build on it (e.g. AL-373), so check the chain, not the exact head.
    chain = {r.revision for r in script.walk_revisions(base="base", head=heads[0])}
    assert "c4d8e2f1a903" in chain
    rev = script.get_revision("c4d8e2f1a903")
    assert rev is not None
    assert rev.down_revision == "b7e4c9a2f105"


def test_migration_downgrade_refuses_when_null_hashed_password_rows_exist(monkeypatch):
    migration = _load_migration_module()
    fake_conn = MagicMock()
    fake_conn.execute.return_value.scalar_one.return_value = 2

    alter_mock = MagicMock()
    drop_index_mock = MagicMock()
    drop_column_mock = MagicMock()
    monkeypatch.setattr(migration.op, "get_bind", lambda: fake_conn)
    monkeypatch.setattr(migration.op, "alter_column", alter_mock)
    monkeypatch.setattr(migration.op, "drop_index", drop_index_mock)
    monkeypatch.setattr(migration.op, "drop_column", drop_column_mock)

    with pytest.raises(RuntimeError, match="NULL hashed_password"):
        migration.downgrade()

    alter_mock.assert_not_called()
    drop_index_mock.assert_not_called()
    drop_column_mock.assert_not_called()


def test_migration_downgrade_succeeds_when_no_null_hashed_password_rows(monkeypatch):
    migration = _load_migration_module()
    fake_conn = MagicMock()
    fake_conn.execute.return_value.scalar_one.return_value = 0

    alter_mock = MagicMock()
    drop_index_mock = MagicMock()
    drop_column_mock = MagicMock()
    monkeypatch.setattr(migration.op, "get_bind", lambda: fake_conn)
    monkeypatch.setattr(migration.op, "alter_column", alter_mock)
    monkeypatch.setattr(migration.op, "drop_index", drop_index_mock)
    monkeypatch.setattr(migration.op, "drop_column", drop_column_mock)

    migration.downgrade()

    alter_mock.assert_called_once()
    drop_index_mock.assert_called_once_with("ix_users_firebase_uid", table_name="users")
    drop_column_mock.assert_called_once_with("users", "firebase_uid")


# --- 3. User model & PostgreSQL constraints ---------------------------------------


@pytest.mark.asyncio
async def test_user_creation_with_password_hash_and_null_firebase_uid(db_session):
    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        email=f"pwd-user-{user_id}@example.com",
        hashed_password="$2b$12$legacyplaceholderhashvalue00000000000000000000000000",
        firebase_uid=None,
        role="user",
        is_verified=True,
    )
    db_session.add(user)
    try:
        await db_session.commit()
        fetched = (
            await db_session.execute(select(User).where(User.id == user_id))
        ).scalar_one()
        assert fetched.hashed_password is not None
        assert fetched.hashed_password.startswith("$2b$")
        assert fetched.firebase_uid is None
    finally:
        await purge_test_users(user_id)


@pytest.mark.asyncio
async def test_user_creation_without_password_hash_and_with_firebase_uid(db_session):
    user_id = uuid.uuid4()
    uid = f"firebase-uid-{user_id.hex}"
    user = User(
        id=user_id,
        email=f"fb-user-{user_id}@example.com",
        firebase_uid=uid,
        hashed_password=None,
        full_name="Firebase User",
        role="user",
        is_verified=True,
    )
    db_session.add(user)
    try:
        await db_session.commit()
        fetched = (
            await db_session.execute(select(User).where(User.id == user_id))
        ).scalar_one()
        assert fetched.firebase_uid == uid
        assert fetched.hashed_password is None
        assert fetched.is_verified is True
        assert fetched.role == "user"
        assert fetched.status == "active"
    finally:
        await purge_test_users(user_id)


@pytest.mark.asyncio
async def test_unique_non_null_firebase_uid_enforced(db_session):
    user1_id = uuid.uuid4()
    user2_id = uuid.uuid4()
    shared_uid = f"shared-fb-uid-{user1_id.hex}"

    user1 = User(
        id=user1_id,
        email=f"fb-uniq-1-{user1_id}@example.com",
        firebase_uid=shared_uid,
        hashed_password=None,
        role="user",
        is_verified=True,
    )
    user2 = User(
        id=user2_id,
        email=f"fb-uniq-2-{user2_id}@example.com",
        firebase_uid=shared_uid,
        hashed_password=None,
        role="user",
        is_verified=True,
    )
    db_session.add(user1)
    try:
        await db_session.commit()
        db_session.add(user2)
        with pytest.raises(IntegrityError):
            await db_session.commit()
        await db_session.rollback()
    finally:
        await purge_test_users(user1_id, user2_id)


@pytest.mark.asyncio
async def test_multiple_users_with_null_firebase_uid_allowed(db_session):
    user1_id = uuid.uuid4()
    user2_id = uuid.uuid4()
    user1 = User(
        id=user1_id,
        email=f"null-uid-1-{user1_id}@example.com",
        firebase_uid=None,
        hashed_password="placeholder_hash_1",
        role="user",
    )
    user2 = User(
        id=user2_id,
        email=f"null-uid-2-{user2_id}@example.com",
        firebase_uid=None,
        hashed_password="placeholder_hash_2",
        role="user",
    )
    db_session.add_all([user1, user2])
    try:
        await db_session.commit()
        rows = (
            await db_session.execute(
                select(User).where(User.id.in_([user1_id, user2_id]))
            )
        ).scalars().all()
        assert len(rows) == 2
        assert all(row.firebase_uid is None for row in rows)
    finally:
        await purge_test_users(user1_id, user2_id)
