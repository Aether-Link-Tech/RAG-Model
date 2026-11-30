"""API-level tests for POST /api/v1/admin/users/{user_id}/wipe (FR-073 / AL-262)."""
from __future__ import annotations

import uuid
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from backend.app.api.v1 import admin as admin_api
from backend.app.core.config import settings
from backend.app.core.roles import UserRole
from backend.app.core.security import create_access_token
from backend.app.db.chroma import get_private_collection, get_public_collection
from backend.app.models.user import User
from backend.app.services import audit_log, user_wipe
from backend.tests.conftest import _CleanupSessionLocal, bearer
from backend.tests.test_user_wipe import (
    _clear_audit_logs,
    _fetch_audit_rows,
    _seed_full_user_data,
    _snapshot_collection_vectors,
    _snapshot_files,
    _snapshot_user_db,
)


@pytest.fixture
def isolated_quarantine_dir(tmp_path, monkeypatch) -> Path:
    qdir = tmp_path / "clamav_quarantine"
    qdir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(settings, "CLAMAV_QUARANTINE_DIR", str(qdir))
    return qdir


def _wipe_url(user_id: uuid.UUID | str) -> str:
    return f"/api/v1/admin/users/{user_id}/wipe"


# ---------------------------------------------------------------------------
# 1. Admin wipe happy path, summary accuracy, and cross-user isolation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_admin_wipe_valid_target_returns_accurate_summary_and_preserves_other_users(
    async_client,
    admin_user: User,
    test_user: User,
    test_user_2: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    try:
        seed_a = await _seed_full_user_data(test_user, tag="al262_a")
        seed_b = await _seed_full_user_data(test_user_2, tag="al262_b")

        b_db_before = await _snapshot_user_db(test_user_2.id)
        b_priv_vecs_before = _snapshot_collection_vectors(get_private_collection(test_user_2.id))
        b_pub_vecs_before = _snapshot_collection_vectors(
            get_public_collection(), user_id=test_user_2.id
        )
        b_priv_files_before = _snapshot_files(Path(settings.UPLOAD_DIR) / str(test_user_2.id))
        quarantine_before = _snapshot_files(isolated_quarantine_dir)

        res = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert res.status_code == 200, res.text
        body = res.json()

        assert body["target_user_id"] == str(test_user.id)
        assert uuid.UUID(body["correlation_id"])
        assert body["status"] == "active"
        assert body["documents_deleted"] == 2
        assert body["collections_deleted"] == 1
        assert body["conversations_deleted"] == 1
        assert body["private_collection_deleted"] is True
        assert body["public_vectors_deleted"] == 1
        assert body["private_storage_deleted"] is True
        assert body["public_files_deleted"] == 1
        assert body["public_image_dirs_deleted"] == 1
        assert body["is_retry"] is False
        assert body["already_clean"] is False

        # Target user's data is completely wiped across DB, Chroma, and FS.
        a_db_after = await _snapshot_user_db(test_user.id)
        assert all(rows == [] for rows in a_db_after.values())
        assert get_private_collection(test_user.id) is None
        assert _snapshot_collection_vectors(get_public_collection(), user_id=test_user.id) == []
        assert not seed_a.private_file_path.exists()
        assert not seed_a.public_file_path.exists()
        assert not seed_a.private_image_path.exists()
        assert not seed_a.public_image_path.exists()

        # Target user is restored to active.
        async with _CleanupSessionLocal() as session:
            user_row = (
                await session.execute(select(User.status).where(User.id == test_user.id))
            ).scalar_one()
            assert user_row == "active"

        # User B and ClamAV quarantine evidence remain 100% intact.
        assert await _snapshot_user_db(test_user_2.id) == b_db_before
        assert _snapshot_collection_vectors(get_private_collection(test_user_2.id)) == b_priv_vecs_before
        assert (
            _snapshot_collection_vectors(get_public_collection(), user_id=test_user_2.id)
            == b_pub_vecs_before
        )
        assert _snapshot_files(Path(settings.UPLOAD_DIR) / str(test_user_2.id)) == b_priv_files_before
        assert seed_b.public_file_path.exists()
        assert _snapshot_files(isolated_quarantine_dir) == quarantine_before
    finally:
        await _clear_audit_logs(test_user.id, test_user_2.id, admin_user.id)


# ---------------------------------------------------------------------------
# 2-4. Authorization: 403 non-admin, 401 unauthenticated, 401 forged claim
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_non_admin_receives_403_and_target_data_remains_untouched(
    async_client,
    test_user: User,
    test_user_2: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    await _seed_full_user_data(test_user_2, tag="al262_403")
    db_before = await _snapshot_user_db(test_user_2.id)
    vecs_before = _snapshot_collection_vectors(get_private_collection(test_user_2.id))

    res = await async_client.post(
        _wipe_url(test_user_2.id),
        headers=bearer(test_user),
        json={"confirm": True},
    )
    assert res.status_code == 403

    # Regular user also cannot wipe themselves through the admin endpoint.
    self_res = await async_client.post(
        _wipe_url(test_user.id),
        headers=bearer(test_user),
        json={"confirm": True},
    )
    assert self_res.status_code == 403

    assert await _snapshot_user_db(test_user_2.id) == db_before
    assert _snapshot_collection_vectors(get_private_collection(test_user_2.id)) == vecs_before


@pytest.mark.asyncio
async def test_unauthenticated_request_receives_401(async_client, test_user: User):
    res = await async_client.post(
        _wipe_url(test_user.id),
        json={"confirm": True},
    )
    assert res.status_code == 401


@pytest.mark.asyncio
async def test_forged_admin_role_claim_rejected_with_401(
    async_client,
    test_user: User,
    test_user_2: User,
):
    forged_token = create_access_token(test_user.id, role=UserRole.ADMIN)
    res = await async_client.post(
        _wipe_url(test_user_2.id),
        headers={"Authorization": f"Bearer {forged_token}"},
        json={"confirm": True},
    )
    assert res.status_code == 401


# ---------------------------------------------------------------------------
# 5-6. Confirmation validation & UUID validation (HTTP 422 before service)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        None,
        {},
        {"confirm": False},
        {"confirm": "true"},
        {"confirm": "yes"},
        {"confirm": 1},
        {"confirm": None},
    ],
)
async def test_missing_or_invalid_confirmation_rejected_with_422_before_wipe(
    async_client,
    admin_user: User,
    test_user: User,
    monkeypatch,
    payload,
):
    spy = AsyncMock()
    monkeypatch.setattr(admin_api, "wipe_user_data", spy)

    kwargs = {"json": payload} if payload is not None else {}
    res = await async_client.post(
        _wipe_url(test_user.id),
        headers=bearer(admin_user),
        **kwargs,
    )
    assert res.status_code == 422
    spy.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_id", ["not-a-uuid", "12345", "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz"])
async def test_invalid_uuid_rejected_with_422_before_service_invocation(
    async_client,
    admin_user: User,
    monkeypatch,
    bad_id: str,
):
    spy = AsyncMock()
    monkeypatch.setattr(admin_api, "wipe_user_data", spy)

    res = await async_client.post(
        _wipe_url(bad_id),
        headers=bearer(admin_user),
        json={"confirm": True},
    )
    assert res.status_code == 422
    spy.assert_not_called()


# ---------------------------------------------------------------------------
# 7. Nonexistent target user -> HTTP 404 without spurious audit events
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_nonexistent_target_returns_404_without_creating_wipe_audit_events(
    async_client,
    admin_user: User,
):
    missing_id = uuid.uuid4()
    res = await async_client.post(
        _wipe_url(missing_id),
        headers=bearer(admin_user),
        json={"confirm": True},
    )
    assert res.status_code == 404
    assert await _fetch_audit_rows(missing_id) == []


@pytest.mark.asyncio
async def test_concurrent_missing_user_p0002_returns_404(
    async_client,
    admin_user: User,
    test_user: User,
    monkeypatch,
):
    class _FakePgError(Exception):
        sqlstate = "P0002"

    async def _raise_p0002(*args, **kwargs):
        raise DBAPIError("SELECT begin_user_wipe(:uid)", {}, _FakePgError("user not found"))

    monkeypatch.setattr(admin_api, "wipe_user_data", _raise_p0002)

    res = await async_client.post(
        _wipe_url(test_user.id),
        headers=bearer(admin_user),
        json={"confirm": True},
    )
    assert res.status_code == 404


# ---------------------------------------------------------------------------
# 8. Self-wipe rejected with HTTP 400
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_admin_self_wipe_rejected_with_400_and_account_untouched(
    async_client,
    admin_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    await _seed_full_user_data(admin_user, tag="al262_self")
    db_before = await _snapshot_user_db(admin_user.id)

    res = await async_client.post(
        _wipe_url(admin_user.id),
        headers=bearer(admin_user),
        json={"confirm": True},
    )
    assert res.status_code == 400
    assert await _snapshot_user_db(admin_user.id) == db_before
    assert await _fetch_audit_rows(admin_user.id) == []


# ---------------------------------------------------------------------------
# 9. Soft-deleted target user can be wiped
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_soft_deleted_target_user_can_be_wiped(
    async_client,
    admin_user: User,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    try:
        seed = await _seed_full_user_data(test_user, tag="al262_softdel")

        async with _CleanupSessionLocal() as session:
            await session.execute(
                text("UPDATE public.users SET is_deleted = true WHERE id = :uid"),
                {"uid": test_user.id},
            )
            await session.commit()

        res = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["target_user_id"] == str(test_user.id)
        assert body["documents_deleted"] == 2
        assert body["collections_deleted"] == 1
        assert body["conversations_deleted"] == 1
        assert body["public_files_deleted"] == 1
        assert not seed.public_file_path.exists()

        a_db_after = await _snapshot_user_db(test_user.id)
        assert all(rows == [] for rows in a_db_after.values())
    finally:
        await _clear_audit_logs(test_user.id)


# ---------------------------------------------------------------------------
# 10. Audit lifecycle records actor, target, and correlation ID
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_audit_lifecycle_records_admin_actor_target_and_correlation_id(
    async_client,
    admin_user: User,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    try:
        await _seed_full_user_data(test_user, tag="al262_audit")

        res = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert res.status_code == 200, res.text
        correlation_id = res.json()["correlation_id"]

        rows = await _fetch_audit_rows(test_user.id)
        event_types = [r.event_type for r in rows]
        assert event_types == [
            audit_log.USER_WIPE_STARTED,
            audit_log.USER_WIPE_DATA_DELETED,
            audit_log.USER_WIPE_COMPLETED,
        ]
        for row in rows:
            assert row.user_id == test_user.id
            assert row.ip_address is None
            assert row.filename is None
            assert f"correlation_id={correlation_id}" in row.reason
            assert f"target_user_id={test_user.id}" in row.reason
            assert f"actor_user_id={admin_user.id}" in row.reason

        # Also verify the records are queryable through the admin audit-log endpoint.
        audit_res = await async_client.get(
            "/api/v1/admin/audit-log",
            params={"user_id": str(test_user.id), "event_type": audit_log.USER_WIPE_COMPLETED},
            headers=bearer(admin_user),
        )
        assert audit_res.status_code == 200
        audit_body = audit_res.json()
        assert audit_body["total"] == 1
        assert f"actor_user_id={admin_user.id}" in audit_body["items"][0]["reason"]
        assert f"correlation_id={correlation_id}" in audit_body["items"][0]["reason"]
    finally:
        await _clear_audit_logs(test_user.id)


# ---------------------------------------------------------------------------
# 11-12. Failure returns sanitized 500, logs failure, and retry succeeds
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_service_failure_returns_sanitized_500_and_subsequent_retry_succeeds(
    async_client,
    admin_user: User,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    try:
        await _seed_full_user_data(test_user, tag="al262_fail_retry")
        secret_err = "internal/secret/disk/path/boom-token-999"

        real_fs_delete = user_wipe._delete_user_filesystem_data

        def _failing_fs_delete(*args, **kwargs):
            raise RuntimeError(secret_err)

        monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", _failing_fs_delete)

        failed = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert failed.status_code == 500
        assert secret_err not in failed.text
        assert "RuntimeError" not in failed.text
        assert "Traceback" not in failed.text

        # Target remains quarantined and USER_WIPE_FAILED recorded with admin actor.
        async with _CleanupSessionLocal() as session:
            user_status = (
                await session.execute(select(User.status).where(User.id == test_user.id))
            ).scalar_one()
            assert user_status == "quarantined"

        rows_after_fail = await _fetch_audit_rows(test_user.id)
        failed_events = [r for r in rows_after_fail if r.event_type == audit_log.USER_WIPE_FAILED]
        assert len(failed_events) == 1
        assert f"actor_user_id={admin_user.id}" in failed_events[0].reason
        assert secret_err not in failed_events[0].reason

        # Restore filesystem delete and retry through the admin endpoint.
        monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", real_fs_delete)

        retried = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert retried.status_code == 200, retried.text
        retry_body = retried.json()
        assert retry_body["is_retry"] is True
        assert retry_body["status"] == "active"
        assert retry_body["documents_deleted"] == 2
        assert retry_body["collections_deleted"] == 1
        assert retry_body["conversations_deleted"] == 1

        async with _CleanupSessionLocal() as session:
            user_status_after = (
                await session.execute(select(User.status).where(User.id == test_user.id))
            ).scalar_one()
            assert user_status_after == "active"
    finally:
        await _clear_audit_logs(test_user.id)


# ---------------------------------------------------------------------------
# 13. Idempotent repeat wipe on already-clean target
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_repeat_wipe_on_already_clean_user_is_idempotent(
    async_client,
    admin_user: User,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    try:
        await _seed_full_user_data(test_user, tag="al262_idem")

        first = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert first.status_code == 200
        assert first.json()["already_clean"] is False

        second = await async_client.post(
            _wipe_url(test_user.id),
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert second.status_code == 200, second.text
        body = second.json()
        assert body["target_user_id"] == str(test_user.id)
        assert body["status"] == "active"
        assert body["documents_deleted"] == 0
        assert body["collections_deleted"] == 0
        assert body["conversations_deleted"] == 0
        assert body["private_collection_deleted"] is False
        assert body["public_vectors_deleted"] == 0
        assert body["private_storage_deleted"] is False
        assert body["public_files_deleted"] == 0
        assert body["public_image_dirs_deleted"] == 0
        assert body["is_retry"] is False
        assert body["already_clean"] is True
    finally:
        await _clear_audit_logs(test_user.id)
