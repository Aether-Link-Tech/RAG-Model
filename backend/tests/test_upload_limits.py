"""Multi-file upload limits (FR-087 / AL-357, tests for AL-360).

The batch pre-check (POST /documents/upload-check), the per-user storage limit and its lock
against simultaneous uploads, the per-user upload rate limit (429 + Retry-After), and that
rate-limit refusals never count toward automatic quarantine.
"""
from __future__ import annotations

import asyncio
import io
import threading
import uuid
from pathlib import Path

import httpx
import pytest
from redis.exceptions import RedisError
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.models.user import User
from backend.app.services import quarantine, upload_limits
from backend.tests.conftest import TestingSessionLocal, _CleanupSessionLocal, bearer

CHECK_URL = "/api/v1/documents/upload-check"
PDF = b"%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"


@pytest.fixture(autouse=True)
def _known_limits(monkeypatch):
    """The story's limits for every test, whatever the local .env says."""
    monkeypatch.setattr(settings, "MAX_UPLOAD_BYTES", 25 * 1024 * 1024)
    monkeypatch.setattr(settings, "UPLOAD_BATCH_MAX_FILES", 10)
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1024 * 1024 * 1024)
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_FILES", 20)
    monkeypatch.setattr(settings, "UPLOAD_RATE_FILES_WINDOW_MINUTES", 10)
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_BYTES", 2 * 1024 * 1024 * 1024)
    monkeypatch.setattr(settings, "UPLOAD_RATE_BYTES_WINDOW_MINUTES", 60)
    # A wrongly counted rejection must really quarantine the test user, so tests can see it.
    monkeypatch.setattr(quarantine, "AsyncSessionLocal", TestingSessionLocal)


def _text(size: int) -> bytes:
    """`size` bytes of plain text, unique per call so uploads are never duplicates."""
    line = f"Notes {uuid.uuid4()}: quarterly figures and plans.\n".encode()
    return (line * (size // len(line) + 1))[:size]


async def _upload(client: httpx.AsyncClient, user: User, body: bytes, name: str | None = None,
                  mime: str = "text/plain", visibility: str = "private") -> httpx.Response:
    return await client.post(
        "/api/v1/documents",
        headers=bearer(user),
        data={"visibility": visibility},
        files={"file": (name or f"notes-{uuid.uuid4().hex[:8]}.txt", io.BytesIO(body), mime)},
    )


async def _replace(client: httpx.AsyncClient, user: User, document_id: str, body: bytes) -> httpx.Response:
    return await client.put(
        f"/api/v1/documents/{document_id}",
        headers=bearer(user),
        files={"file": ("replacement.txt", io.BytesIO(body), "text/plain")},
    )


async def _check(client: httpx.AsyncClient, user: User, files: list[tuple[str, int]]) -> httpx.Response:
    return await client.post(
        CHECK_URL,
        headers=bearer(user),
        json={"files": [{"name": name, "size": size} for name, size in files]},
    )


async def _document_sizes(user_id: uuid.UUID) -> list[int]:
    async with _CleanupSessionLocal() as session:
        rows = await session.execute(
            text("SELECT file_size FROM documents WHERE user_id = :uid ORDER BY file_size"),
            {"uid": user_id},
        )
        return [row[0] for row in rows]


async def _user_status(user_id: uuid.UUID) -> str:
    async with _CleanupSessionLocal() as session:
        return (
            await session.execute(text("SELECT status FROM users WHERE id = :uid"), {"uid": user_id})
        ).scalar_one()


def _stored_files() -> list[Path]:
    return [path for path in Path(settings.UPLOAD_DIR).rglob("*") if path.is_file()]


# --- batch pre-check -----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_more_than_ten_files_in_one_batch_are_refused(async_client, test_user):
    response = await _check(async_client, test_user, [(f"file-{i}.pdf", 100) for i in range(11)])

    assert response.status_code == 400
    assert response.json()["detail"] == (
        "You can upload up to 10 files at a time. Remove 1 file and try again."
    )

    ten = await _check(async_client, test_user, [(f"file-{i}.pdf", 100) for i in range(10)])
    assert ten.status_code == 200
    assert all(item["ok"] for item in ten.json()["files"])


@pytest.mark.asyncio
async def test_precheck_reports_bad_files_one_by_one_and_counts_only_the_good_ones(
    async_client, test_user, fake_redis, monkeypatch
):
    # Only the good file fits; counting the refused files would refuse the whole batch.
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 150)
    batch = [
        ("report.pdf", 100),
        ("tool.exe", 100),
        ("empty.txt", 0),
        ("huge.pdf", settings.MAX_UPLOAD_BYTES + 1),
        ("invoice.exe.pdf", 100),
    ]

    response = await _check(async_client, test_user, batch)

    assert response.status_code == 200
    body = response.json()
    assert [item["ok"] for item in body["files"]] == [True, False, False, False, False]
    reasons = [item["reason"] for item in body["files"]]
    assert reasons[0] is None
    assert "Invalid file type" in reasons[1]
    assert "empty" in reasons[2]
    assert "exceeds maximum limit" in reasons[3]
    assert "double extension" in reasons[4]
    assert body["storage_used"] == 0 and body["storage_left"] == 150
    # Checking names is not uploading: nothing counts toward quarantine or the rate limit.
    assert await fake_redis.exists(f"quarantine:upload_rejections:{test_user.id}") == 0
    assert await fake_redis.exists(f"upload_rate:files:{test_user.id}") == 0


@pytest.mark.asyncio
async def test_batch_over_the_storage_left_is_refused_before_upload(async_client, test_user, monkeypatch):
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1000)
    assert (await _upload(async_client, test_user, _text(400))).status_code == 201

    refused = await _check(async_client, test_user, [("a.txt", 400), ("b.txt", 400)])
    assert refused.status_code == 413
    assert refused.json()["detail"] == (
        "Not enough storage. These files need 800 B, but you have 600 B left of your 1000 B."
    )

    fits = await _check(async_client, test_user, [("a.txt", 500)])
    assert fits.status_code == 200
    assert fits.json()["storage_used"] == 400
    assert fits.json()["storage_left"] == 600


@pytest.mark.asyncio
async def test_empty_precheck_returns_the_limits_and_what_is_left(async_client, test_user):
    assert (await _upload(async_client, test_user, _text(300))).status_code == 201

    response = await _check(async_client, test_user, [])

    assert response.status_code == 200
    assert response.json() == {
        "max_files_per_batch": 10,
        "max_file_size": 25 * 1024 * 1024,
        "storage_limit": 1024 * 1024 * 1024,
        "storage_used": 300,
        "storage_left": 1024 * 1024 * 1024 - 300,
        "uploads_left": 19,
        "upload_bytes_left": 2 * 1024 * 1024 * 1024 - 300,
        "files": [],
    }


@pytest.mark.asyncio
async def test_precheck_refuses_a_batch_that_does_not_fit_the_rate_limit(
    async_client, test_user, fake_redis, monkeypatch
):
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_FILES", 3)
    for _ in range(2):
        assert (await _upload(async_client, test_user, _text(200))).status_code == 201

    refused = await _check(async_client, test_user, [("a.txt", 10), ("b.txt", 10)])
    assert refused.status_code == 429
    assert 1 <= int(refused.headers["Retry-After"]) <= 600
    assert refused.json()["detail"].startswith(
        "Upload limit: 3 files per 10 minutes. You can upload 1 more file now."
    )

    one = await _check(async_client, test_user, [("a.txt", 10)])
    assert one.status_code == 200
    assert one.json()["uploads_left"] == 1
    # The pre-check reads the counters but never adds to them.
    assert await fake_redis.get(f"upload_rate:files:{test_user.id}") == "2"


# --- storage limit on upload ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_upload_over_the_storage_left_is_refused_and_nothing_is_kept(
    async_client, test_user, monkeypatch
):
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1000)
    assert (await _upload(async_client, test_user, _text(600))).status_code == 201

    refused = await _upload(async_client, test_user, _text(600))

    assert refused.status_code == 413
    assert refused.json()["detail"] == (
        "Not enough storage. This file needs 600 B, but you have 400 B left of your 1000 B."
    )
    assert await _document_sizes(test_user.id) == [600]
    assert len(_stored_files()) == 1


@pytest.mark.asyncio
async def test_two_simultaneous_uploads_cannot_both_pass_the_storage_limit(
    async_client, test_user, monkeypatch
):
    """Both uploads pass the early check while neither is saved; the lock lets only one fit."""
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1000)
    both_scanning = threading.Barrier(2, timeout=20)
    monkeypatch.setattr(documents_api, "scan_and_quarantine", lambda *args, **kwargs: both_scanning.wait())

    first, second = await asyncio.gather(
        _upload(async_client, test_user, _text(600)),
        _upload(async_client, test_user, _text(600)),
    )

    assert sorted([first.status_code, second.status_code]) == [201, 413]
    assert await _document_sizes(test_user.id) == [600]
    assert len(_stored_files()) == 1


@pytest.mark.asyncio
async def test_replacement_only_needs_room_for_the_difference(async_client, test_user, monkeypatch):
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1000)
    small = await _upload(async_client, test_user, _text(300))
    assert small.status_code == 201
    assert (await _upload(async_client, test_user, _text(500))).status_code == 201

    # 800 used; replacing the 300 B file with 600 B would make 1100 B.
    refused = await _replace(async_client, test_user, small.json()["id"], _text(600))
    assert refused.status_code == 413
    assert refused.json()["detail"] == (
        "Not enough storage. This file needs 600 B, but you have 500 B left of your 1000 B."
    )
    assert await _document_sizes(test_user.id) == [300, 500]

    accepted = await _replace(async_client, test_user, small.json()["id"], _text(450))
    assert accepted.status_code == 202
    assert await _document_sizes(test_user.id) == [450, 500]


# --- rate limit ----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_file_rate_limit_returns_429_with_retry_after(async_client, test_user, fake_redis, monkeypatch):
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_FILES", 2)
    for _ in range(2):
        assert (await _upload(async_client, test_user, _text(200))).status_code == 201

    for _ in range(3):
        refused = await _upload(async_client, test_user, _text(200))
        assert refused.status_code == 429
        assert 1 <= int(refused.headers["Retry-After"]) <= 600
        assert refused.json()["detail"].startswith(
            "Upload limit reached: 2 files per 10 minutes. Try again in "
        )

    # Refused uploads are not counted and not stored.
    assert await fake_redis.get(f"upload_rate:files:{test_user.id}") == "2"
    assert len(await _document_sizes(test_user.id)) == 2


@pytest.mark.asyncio
async def test_byte_rate_limit_returns_429_with_retry_after(async_client, test_user, monkeypatch):
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_BYTES", 2048)
    assert (await _upload(async_client, test_user, _text(1200))).status_code == 201

    refused = await _upload(async_client, test_user, _text(1200))

    assert refused.status_code == 429
    assert 1 <= int(refused.headers["Retry-After"]) <= 3600
    assert refused.json()["detail"].startswith("Upload limit reached: 2 KB per hour. Try again in ")
    # A smaller file still fits into what is left of the hour.
    assert (await _upload(async_client, test_user, _text(800))).status_code == 201


@pytest.mark.asyncio
async def test_a_rate_counter_left_without_expiry_gets_one_again(async_client, test_user, fake_redis):
    """A refund racing the window's expiry can leave a counter without one; the next upload fixes it."""
    key = f"upload_rate:files:{test_user.id}"
    await fake_redis.set(key, -1)

    assert (await _upload(async_client, test_user, _text(200))).status_code == 201

    assert 0 < await fake_redis.ttl(key) <= 600


@pytest.mark.asyncio
async def test_rate_limit_refusals_do_not_count_toward_quarantine(
    async_client, test_user, fake_redis, monkeypatch
):
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_REJECTION_LIMIT", 2)
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_FILES", 1)
    assert (await _upload(async_client, test_user, _text(200))).status_code == 201

    # Suspicious uploads that would quarantine the user, but the rate limit refuses them first.
    for _ in range(5):
        refused = await _upload(async_client, test_user, PDF, name="invoice.exe.pdf", mime="application/pdf")
        assert refused.status_code == 429

    assert await _user_status(test_user.id) == "active"
    assert await fake_redis.exists(f"quarantine:upload_rejections:{test_user.id}") == 0


class _BrokenRedis:
    def pipeline(self, *args, **kwargs):
        raise RedisError("redis is down")


@pytest.mark.asyncio
async def test_upload_fails_closed_when_the_rate_limit_cannot_be_checked(async_client, test_user, monkeypatch):
    monkeypatch.setattr(upload_limits, "get_redis", lambda: _BrokenRedis())

    response = await _upload(async_client, test_user, _text(200))

    assert response.status_code == 503
    assert response.json()["detail"] == upload_limits.RATE_UNAVAILABLE
    assert await _document_sizes(test_user.id) == []
    assert _stored_files() == []


# --- per user --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_another_users_documents_do_not_use_up_your_storage(
    async_client, test_user, test_user_2, monkeypatch
):
    # Public, so RLS lets User A see it: only the owner filter keeps it out of A's total.
    monkeypatch.setattr(settings, "MAX_USER_STORAGE_BYTES", 1000)
    assert (await _upload(async_client, test_user_2, _text(900), visibility="public")).status_code == 201

    assert (await _upload(async_client, test_user, _text(600))).status_code == 201

    check = await _check(async_client, test_user, [])
    assert check.json()["storage_used"] == 600
    assert check.json()["storage_left"] == 400


@pytest.mark.asyncio
async def test_one_users_upload_rate_does_not_limit_another_user(
    async_client, test_user, test_user_2, fake_redis, monkeypatch
):
    monkeypatch.setattr(settings, "UPLOAD_RATE_MAX_FILES", 1)
    assert (await _upload(async_client, test_user, _text(200))).status_code == 201
    assert (await _upload(async_client, test_user, _text(200))).status_code == 429

    assert (await _upload(async_client, test_user_2, _text(200))).status_code == 201
    assert await fake_redis.get(f"upload_rate:files:{test_user.id}") == "1"
    assert await fake_redis.get(f"upload_rate:files:{test_user_2.id}") == "1"


# --- mixed batch -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_refused_file_in_a_batch_does_not_stop_the_others(async_client, test_user):
    results = [
        await _upload(async_client, test_user, _text(200)),
        await _upload(async_client, test_user, b"MZ\x90\x00binary", name="setup.exe", mime="application/octet-stream"),
        await _upload(async_client, test_user, _text(300)),
    ]

    assert [r.status_code for r in results] == [201, 400, 201]
    assert await _document_sizes(test_user.id) == [200, 300]


# --- messages --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("size", "expected"),
    [(600, "600 B"), (1536, "1.5 KB"), (120 * 1024 * 1024, "120 MB"), (1024 ** 3, "1 GB")],
)
def test_sizes_in_messages_are_readable(size, expected):
    assert upload_limits.format_bytes(size) == expected


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [(1, "1 second"), (45, "45 seconds"), (60, "1 minute"), (400, "7 minutes")],
)
def test_waits_in_messages_are_readable(seconds, expected):
    assert upload_limits.format_wait(seconds) == expected
