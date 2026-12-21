"""FR-087 / AL-358: per-user processing queue and size-based processing time limits."""
import asyncio
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.core.config import settings
from backend.app.core.security import create_access_token
from backend.app.db.rls import configure_rls_context
from backend.app.models.document import Document
from backend.app.services import document_ingest
from backend.app.services.processing_queue import (
    DEADLINE_GRACE_SECONDS,
    claim_processing_slot,
    processing_time_limit,
    time_limit_message,
)
from backend.app.tasks import document_tasks
from backend.tests.conftest import TestingSessionLocal, test_engine

MB = 1024 * 1024


@pytest.fixture(autouse=True)
def queue_settings(monkeypatch):
    """The defaults, whatever the local .env says."""
    monkeypatch.setattr(settings, "MAX_PROCESSING_PER_USER", 2)
    monkeypatch.setattr(settings, "PROCESSING_TIME_LIMIT_BASE_SECONDS", 300)
    monkeypatch.setattr(settings, "PROCESSING_TIME_LIMIT_PER_100MB_SECONDS", 60)
    monkeypatch.setattr(settings, "PROCESSING_TIME_LIMIT_MAX_SECONDS", 1800)


@pytest_asyncio.fixture
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable: {exc}")


@pytest.fixture
def indexed(monkeypatch):
    """Record what the worker hands to the indexer, then finish like a successful run."""
    seen = []

    async def fake_index(db, document):
        seen.append((document.id, document.status, document.processing_deadline))
        document.status = "indexed"
        await db.commit()
        return document

    monkeypatch.setattr(document_tasks, "index_document", fake_index)
    return seen


def _headers(user):
    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


def _in(seconds: int) -> datetime:
    return datetime.now(timezone.utc) + timedelta(seconds=seconds)


async def _add_document(user, status, *, deadline=None, size=1_000, visibility="private") -> Document:
    document = Document(
        id=uuid.uuid4(),
        user_id=user.id,
        filename="queued.txt",
        file_path=str(Path(settings.UPLOAD_DIR) / f"{uuid.uuid4()}.txt"),
        mime_type="text/plain",
        file_size=size,
        file_hash=uuid.uuid4().hex * 2,
        status=status,
        visibility=visibility,
        processing_deadline=deadline,
    )
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        session.add(document)
        await session.commit()
    return document


async def _load(user, document_id) -> Document:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        return await session.get(Document, document_id)


async def _set_status(user, document_id, status) -> None:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        document = await session.get(Document, document_id)
        document.status = status
        await session.commit()


async def _process(document: Document) -> bool:
    """Run the worker for `document`; True means it must wait for a free slot."""
    try:
        return await document_tasks._process_document(document.id, document.user_id, "user")
    finally:
        await document_tasks.worker_engine.dispose()


# --- time limit -------------------------------------------------------------------------


def test_time_limit_grows_with_file_size_up_to_the_cap():
    assert processing_time_limit(0) == 300
    assert processing_time_limit(1) == 300  # small files get the base limit
    assert processing_time_limit(50 * MB) == 330
    assert processing_time_limit(100 * MB) == 360
    assert processing_time_limit(1024 * MB) == 914
    assert processing_time_limit(100 * 1024 * MB) == 1800


def test_time_limit_message_names_the_limit_in_minutes():
    assert time_limit_message(1) == (
        "Processing did not finish within the 5-minute limit for this file. You can retry."
    )
    assert "15-minute limit" in time_limit_message(1024 * MB)  # 914 s


async def test_indexing_is_stopped_at_the_time_limit(monkeypatch):
    async def slow_index(db, document):
        await asyncio.sleep(5)

    monkeypatch.setattr(document_tasks, "index_document", slow_index)

    with pytest.raises(document_tasks.ProcessingTimeLimitExceeded):
        await document_tasks._index_within_time_limit(None, None, 0.05)


async def test_a_timeout_inside_indexing_is_not_the_time_limit(monkeypatch):
    """An embedding timeout stays a TimeoutError, so the job's retries still handle it."""
    async def embedding_timeout(db, document):
        raise TimeoutError("embedding request timed out")

    monkeypatch.setattr(document_tasks, "index_document", embedding_timeout)

    with pytest.raises(TimeoutError):
        await document_tasks._index_within_time_limit(None, None, 5)


async def test_processing_past_its_time_limit_fails_with_a_clear_message(
    require_postgres, test_user, monkeypatch
):
    real_claim = document_tasks.claim_processing_slot

    async def claim_with_short_limit(db, document, status="processing"):
        limit = await real_claim(db, document, status)
        return None if limit is None else 0.05

    async def slow_index(db, document):
        try:
            await asyncio.sleep(5)
        except asyncio.CancelledError:  # what the real indexer does when it is cancelled
            document.status = "failed"
            document.error_message = "Document indexing was cancelled"
            await db.commit()
            raise

    monkeypatch.setattr(document_tasks, "claim_processing_slot", claim_with_short_limit)
    monkeypatch.setattr(document_tasks, "index_document", slow_index)
    document = await _add_document(test_user, "queued")

    assert await _process(document) is False

    stored = await _load(test_user, document.id)
    assert stored.status == "failed"
    assert stored.error_message == time_limit_message(document.file_size)


# --- processing slots -------------------------------------------------------------------


async def test_a_third_document_waits_while_two_are_processing(require_postgres, test_user, indexed):
    for _ in range(2):
        await _add_document(test_user, "processing", deadline=_in(600))
    waiting = await _add_document(test_user, "queued")

    assert await _process(waiting) is True

    assert (await _load(test_user, waiting.id)).status == "queued"
    assert indexed == []


async def test_a_free_slot_is_claimed_with_a_size_based_deadline(require_postgres, test_user, indexed):
    await _add_document(test_user, "processing", deadline=_in(600))
    queued = await _add_document(test_user, "queued", size=50 * MB)
    started = datetime.now(timezone.utc)

    assert await _process(queued) is False

    [(document_id, status_seen, deadline)] = indexed
    assert document_id == queued.id and status_seen == "processing"
    expected = started + timedelta(seconds=330 + DEADLINE_GRACE_SECONDS)
    assert expected <= deadline <= expected + timedelta(seconds=30)
    assert (await _load(test_user, queued.id)).status == "indexed"


async def test_a_waiting_document_starts_once_a_slot_frees(require_postgres, test_user, indexed):
    first = await _add_document(test_user, "processing", deadline=_in(600))
    await _add_document(test_user, "processing", deadline=_in(600))
    waiting = await _add_document(test_user, "queued")
    assert await _process(waiting) is True

    await _set_status(test_user, first.id, "indexed")

    assert await _process(waiting) is False
    assert (await _load(test_user, waiting.id)).status == "indexed"


async def test_a_stuck_document_frees_its_slot(require_postgres, test_user, indexed):
    stuck = await _add_document(test_user, "processing", deadline=_in(-60))
    await _add_document(test_user, "processing", deadline=_in(600))
    waiting = await _add_document(test_user, "queued")

    assert await _process(waiting) is False

    assert (await _load(test_user, stuck.id)).status == "failed"
    assert (await _load(test_user, waiting.id)).status == "indexed"


async def test_slots_are_counted_per_user(require_postgres, test_user, test_user_2, indexed):
    for _ in range(2):
        await _add_document(test_user, "processing", deadline=_in(600))
    other = await _add_document(test_user_2, "queued")

    assert await _process(other) is False
    assert (await _load(test_user_2, other.id)).status == "indexed"


async def test_zero_turns_the_per_user_limit_off(require_postgres, test_user, indexed, monkeypatch):
    monkeypatch.setattr(settings, "MAX_PROCESSING_PER_USER", 0)
    for _ in range(3):
        await _add_document(test_user, "processing", deadline=_in(600))
    queued = await _add_document(test_user, "queued")

    assert await _process(queued) is False


async def test_two_workers_cannot_take_the_same_last_slot(require_postgres, test_user):
    await _add_document(test_user, "processing", deadline=_in(600))
    first = await _add_document(test_user, "queued")
    second = await _add_document(test_user, "queued")

    async def claim(document_id):
        async with TestingSessionLocal() as session:
            await configure_rls_context(session, test_user.id, test_user.role)
            return await claim_processing_slot(session, await session.get(Document, document_id))

    limits = await asyncio.gather(claim(first.id), claim(second.id))

    assert sorted(limit is None for limit in limits) == [False, True]
    statuses = {(await _load(test_user, first.id)).status, (await _load(test_user, second.id)).status}
    assert statuses == {"processing", "queued"}


# --- the Celery job ---------------------------------------------------------------------


def test_the_job_runs_again_later_when_no_slot_is_free(monkeypatch):
    requeued = []

    async def must_wait(*args):
        return True

    monkeypatch.setattr(document_tasks, "_process_and_dispose", must_wait)
    monkeypatch.setattr(document_tasks, "requeue_processing", lambda *args: requeued.append(args))
    document_id, user_id = str(uuid.uuid4()), str(uuid.uuid4())

    document_tasks.process_document.apply(args=[document_id, user_id, "user"])

    assert requeued == [(document_id, user_id, "user")]


def test_a_finished_job_is_not_run_again(monkeypatch):
    requeued = []

    async def done(*args):
        return False

    monkeypatch.setattr(document_tasks, "_process_and_dispose", done)
    monkeypatch.setattr(document_tasks, "requeue_processing", lambda *args: requeued.append(args))

    document_tasks.process_document.apply(args=[str(uuid.uuid4()), str(uuid.uuid4()), "user"])

    assert requeued == []


def test_a_waiting_job_is_sent_again_after_the_retry_delay(monkeypatch):
    sent = []
    monkeypatch.setattr(document_tasks.process_document, "apply_async", lambda **kwargs: sent.append(kwargs))
    monkeypatch.setattr(settings, "PROCESSING_QUEUE_RETRY_SECONDS", 15)

    document_tasks.requeue_processing("doc-id", "user-id", "user")

    assert sent == [{"args": ["doc-id", "user-id", "user"], "countdown": 15}]


# --- stuck documents --------------------------------------------------------------------


async def test_a_stuck_document_is_failed_when_listed(require_postgres, async_client, test_user):
    stuck = await _add_document(test_user, "processing", deadline=_in(-60))
    running = await _add_document(test_user, "processing", deadline=_in(600))

    response = await async_client.get("/api/v1/documents", headers=_headers(test_user))

    assert response.status_code == 200, response.text
    by_id = {document["id"]: document for document in response.json()}
    assert by_id[str(stuck.id)]["status"] == "failed"
    assert by_id[str(stuck.id)]["error_message"] == time_limit_message(stuck.file_size)
    assert by_id[str(running.id)]["status"] == "processing"


async def test_a_stuck_document_is_failed_when_opened(require_postgres, async_client, test_user):
    stuck = await _add_document(test_user, "processing", deadline=_in(-60))

    response = await async_client.get(f"/api/v1/documents/{stuck.id}", headers=_headers(test_user))

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "failed"


async def test_listing_never_fails_another_users_stuck_document(
    require_postgres, async_client, test_user, test_user_2
):
    stuck = await _add_document(test_user, "processing", deadline=_in(-60), visibility="public")

    response = await async_client.get("/api/v1/documents", headers=_headers(test_user_2))

    assert response.status_code == 200, response.text
    assert (await _load(test_user, stuck.id)).status == "processing"


async def test_a_stuck_document_can_be_retried_at_once(
    require_postgres, async_client, test_user, monkeypatch
):
    dispatches = []
    monkeypatch.setattr(document_tasks.process_document, "delay", lambda *args: dispatches.append(args))
    stuck = await _add_document(test_user, "processing", deadline=_in(-60))

    response = await async_client.post(f"/api/v1/documents/{stuck.id}/retry", headers=_headers(test_user))

    assert response.status_code == 202, response.text
    assert response.json()["status"] == "queued"
    assert dispatches == [(str(stuck.id), str(test_user.id), test_user.role)]


async def test_a_document_within_its_deadline_cannot_be_retried(
    require_postgres, async_client, test_user, monkeypatch
):
    dispatches = []
    monkeypatch.setattr(document_tasks.process_document, "delay", lambda *args: dispatches.append(args))
    running = await _add_document(test_user, "processing", deadline=_in(600))

    response = await async_client.post(f"/api/v1/documents/{running.id}/retry", headers=_headers(test_user))

    assert response.status_code == 409, response.text
    assert dispatches == []


async def test_a_background_reindex_gets_a_fresh_deadline(require_postgres, test_user, monkeypatch):
    """A deadline left from an earlier run must not make the re-index look stuck."""
    document = await _add_document(test_user, "indexed", deadline=_in(-3600))
    seen = []

    async def fake_index(db, doc):
        seen.append((doc.status, doc.processing_deadline))
        doc.status = "indexed"
        await db.commit()
        return doc

    monkeypatch.setattr(document_ingest, "index_document", fake_index)
    monkeypatch.setattr(document_ingest, "AsyncSessionLocal", TestingSessionLocal)

    await document_ingest.reindex_document_in_background(document.id, test_user.id, test_user.role)

    [(status_seen, deadline)] = seen
    assert status_seen == "processing"
    assert deadline > datetime.now(timezone.utc)
