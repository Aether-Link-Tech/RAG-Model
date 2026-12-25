"""Automatic quarantine triggers (FR-074 / AL-267).

A user is quarantined when an upload contains malware, or after too many suspicious
upload rejections within the configured window. The account is locked but its
documents are kept, and every quarantine is written to the security audit log.
"""
from __future__ import annotations

import io
import uuid

import httpx
import pytest
from redis.exceptions import RedisError
from sqlalchemy import select, text

from backend.app.core.config import settings
from backend.app.core.redis import get_redis
from backend.app.models.audit import SecurityAuditLog
from backend.app.models.document import Document
from backend.app.models.user import User
from backend.app.services import audit_log, quarantine
from backend.app.services.clamav import InfectedFileError
from backend.app.tasks import document_tasks
from backend.tests.conftest import TestingSessionLocal, _CleanupSessionLocal, bearer

CLEAN_TXT = b"Quarterly notes: nothing suspicious in here."
SIGNATURE = "Eicar-Test-Signature"


@pytest.fixture(autouse=True)
def _quarantine_uses_test_db(monkeypatch):
    monkeypatch.setattr(quarantine, "AsyncSessionLocal", TestingSessionLocal)


@pytest.fixture(autouse=True)
async def _clear_audit_rows(test_user: User):
    yield
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("DELETE FROM security_audit_log WHERE user_id = :uid"), {"uid": test_user.id}
        )
        await session.commit()


@pytest.fixture
def infected_scan(monkeypatch):
    """Make the worker's virus scan (FR-091) report every upload as infected."""

    def _raise(*args, **kwargs):
        raise InfectedFileError(SIGNATURE)

    monkeypatch.setattr(document_tasks, "scan_and_quarantine", _raise)


async def _status(user_id: uuid.UUID) -> str:
    async with _CleanupSessionLocal() as session:
        return (
            await session.execute(text("SELECT status FROM users WHERE id = :uid"), {"uid": user_id})
        ).scalar_one()


async def _quarantine_events(user_id: uuid.UUID) -> list[SecurityAuditLog]:
    async with _CleanupSessionLocal() as session:
        rows = await session.execute(
            select(SecurityAuditLog).where(
                SecurityAuditLog.user_id == user_id,
                SecurityAuditLog.event_type == audit_log.USER_QUARANTINED,
            )
        )
        return list(rows.scalars().all())


async def _upload(client: httpx.AsyncClient, user: User, name: str, body: bytes, mime: str):
    return await client.post(
        "/api/v1/documents",
        headers=bearer(user),
        data={"visibility": "private"},
        files={"file": (name, io.BytesIO(body), mime)},
    )


async def _bad_upload(client: httpx.AsyncClient, user: User):
    """An upload that fails the extension check, a suspicious rejection."""
    return await _upload(client, user, "invoice.pdf.exe", b"MZ fake program", "application/octet-stream")


# --- Malware ----------------------------------------------------------------

@pytest.mark.asyncio
async def test_malware_upload_quarantines_the_user_and_logs_it(
    async_client: httpx.AsyncClient, test_user: User, infected_scan
):
    response = await _upload(async_client, test_user, "invoice.txt", CLEAN_TXT, "text/plain")

    # FR-091: accepted into staging, then rejected by the worker's scan.
    assert response.status_code == 201, response.text
    assert await _status(test_user.id) == "quarantined"
    events = await _quarantine_events(test_user.id)
    assert len(events) == 1
    assert "malware" in events[0].reason and SIGNATURE in events[0].reason


@pytest.mark.asyncio
async def test_quarantined_user_is_locked_out_but_keeps_their_documents(
    async_client: httpx.AsyncClient, test_user: User, monkeypatch, db_session
):
    first = await _upload(async_client, test_user, "notes.txt", CLEAN_TXT, "text/plain")
    assert first.status_code == 201, first.text

    def _raise(*args, **kwargs):
        raise InfectedFileError(SIGNATURE)

    monkeypatch.setattr(document_tasks, "scan_and_quarantine", _raise)
    blocked = await _upload(async_client, test_user, "invoice.txt", b"other bytes", "text/plain")
    assert blocked.status_code == 201, blocked.text  # rejected by the worker (FR-091)

    # Locked out: the existing token no longer works.
    listing = await async_client.get("/api/v1/documents", headers=bearer(test_user))
    assert listing.status_code == 401
    # Data preserved for review.
    async with _CleanupSessionLocal() as session:
        statuses = (
            await session.execute(
                text("SELECT status FROM documents WHERE user_id = :uid ORDER BY created_at"),
                {"uid": test_user.id},
            )
        ).scalars().all()
    assert statuses == ["indexed", "rejected"]


@pytest.mark.asyncio
async def test_malware_trigger_can_be_turned_off(
    async_client: httpx.AsyncClient, test_user: User, infected_scan, monkeypatch
):
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_ON_MALWARE", False)

    response = await _upload(async_client, test_user, "invoice.txt", CLEAN_TXT, "text/plain")

    assert response.status_code == 201, response.text
    assert await _status(test_user.id) == "active"
    assert await _quarantine_events(test_user.id) == []


# --- Repeated rejected uploads ----------------------------------------------

@pytest.mark.asyncio
async def test_user_is_quarantined_when_rejections_reach_the_limit(
    async_client: httpx.AsyncClient, test_user: User, monkeypatch
):
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_REJECTION_LIMIT", 3)

    for _ in range(2):
        response = await _bad_upload(async_client, test_user)
        assert response.status_code in (400, 415, 422)
        assert await _status(test_user.id) == "active"

    await _bad_upload(async_client, test_user)

    assert await _status(test_user.id) == "quarantined"
    events = await _quarantine_events(test_user.id)
    assert len(events) == 1
    assert "3 rejected uploads" in events[0].reason


@pytest.mark.asyncio
async def test_ordinary_mistakes_do_not_count(async_client: httpx.AsyncClient, test_user: User, monkeypatch):
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_REJECTION_LIMIT", 2)

    for _ in range(3):
        response = await _upload(async_client, test_user, "empty.txt", b"", "text/plain")
        assert response.status_code == 400

    assert await _status(test_user.id) == "active"


@pytest.mark.asyncio
async def test_rejection_trigger_can_be_turned_off(
    async_client: httpx.AsyncClient, test_user: User, monkeypatch
):
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_REJECTION_LIMIT", 0)

    for _ in range(4):
        await _bad_upload(async_client, test_user)

    assert await _status(test_user.id) == "active"


@pytest.mark.asyncio
async def test_counter_restarts_after_a_quarantine(test_user: User, monkeypatch):
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_REJECTION_LIMIT", 2)

    assert await quarantine.record_suspicious_rejection(test_user.id) is False
    assert await quarantine.record_suspicious_rejection(test_user.id) is True
    assert await get_redis().get(quarantine._rejections_key(test_user.id)) is None


@pytest.mark.asyncio
async def test_redis_outage_never_breaks_uploads(test_user: User, monkeypatch):
    class _BrokenRedis:
        def pipeline(self):
            raise RedisError("redis down")

    monkeypatch.setattr(quarantine, "get_redis", lambda: _BrokenRedis())
    monkeypatch.setattr(settings, "AUTO_QUARANTINE_REJECTION_LIMIT", 1)

    assert await quarantine.record_suspicious_rejection(test_user.id) is False
    assert await _status(test_user.id) == "active"


# --- The service itself -----------------------------------------------------

@pytest.mark.asyncio
async def test_quarantining_twice_logs_only_once(test_user: User):
    assert await quarantine.quarantine_user(test_user.id, "first") is True
    assert await quarantine.quarantine_user(test_user.id, "second") is False

    assert len(await _quarantine_events(test_user.id)) == 1


@pytest.mark.asyncio
async def test_unknown_user_is_ignored():
    assert await quarantine.quarantine_user(uuid.uuid4(), "nobody") is False
