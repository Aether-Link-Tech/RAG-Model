"""FR-091 / AL-373: staged uploads are malware-scanned by the worker before anything else.

Upload → staging → ClamAV scan (worker) → sandbox parse → permanent storage → index.
Infected files end as 'rejected'; a staged file is never served.
"""
import os
import uuid
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.core.config import settings
from backend.app.db.rls import configure_rls_context
from backend.app.models.document import Document
from backend.app.services import document_ingest, upload_limits
from backend.app.services.clamav import ClamAVUnavailableError, InfectedFileError
from backend.app.services.storage_paths import build_upload_staging_path, is_staged_path
from backend.app.tasks import document_tasks
from backend.tests.conftest import TestingSessionLocal, bearer, test_engine


@pytest.fixture(autouse=True)
def queue_settings(monkeypatch):
    monkeypatch.setattr(settings, "MAX_PROCESSING_PER_USER", 2)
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
    """Record each document handed to the indexer and finish like the real one (promote, index)."""
    seen = []

    async def fake_index(db, document):
        seen.append((document.id, document.status))
        await document_ingest.promote_if_staged(db, document)
        document.status = "indexed"
        await db.commit()
        return document

    monkeypatch.setattr(document_tasks, "index_document", fake_index)
    return seen


@pytest.fixture
def scans(monkeypatch):
    """Record worker scans; set `scans.error` to make the next scan raise it."""
    class Recorder(list):
        error: BaseException | None = None

    recorder = Recorder()

    def fake_scan(path, user_id, document_id, *, visibility):
        recorder.append((Path(path), document_id, visibility))
        if recorder.error is not None:
            raise recorder.error

    monkeypatch.setattr(document_tasks, "scan_and_quarantine", fake_scan)
    return recorder


@pytest.fixture
def quarantined(monkeypatch):
    calls = []

    async def fake_quarantine(user_id, signature, ip_address=None):
        calls.append((user_id, signature))
        return True

    monkeypatch.setattr(document_tasks.quarantine, "quarantine_for_malware", fake_quarantine)
    return calls


async def _add_document(user, status="queued", *, staged=True, visibility="private", deadline=None):
    document_id = uuid.uuid4()
    if staged:
        file_path = build_upload_staging_path(user.id, document_id, "report.txt", visibility=visibility)
        Path(file_path).write_text("staged content", encoding="utf-8")
    else:
        file_path = str(Path(settings.UPLOAD_DIR) / f"{document_id}.txt")
    document = Document(
        id=document_id,
        user_id=user.id,
        filename="report.txt",
        file_path=file_path,
        mime_type="text/plain",
        file_size=1_000,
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


async def _process(document: Document) -> bool:
    try:
        return await document_tasks._process_document(document.id, document.user_id, "user")
    finally:
        await document_tasks.worker_engine.dispose()


def _in(seconds: int):
    from datetime import datetime, timedelta, timezone

    return datetime.now(timezone.utc) + timedelta(seconds=seconds)


# --- worker -----------------------------------------------------------------------------


async def test_a_clean_staged_upload_is_scanned_then_promoted(
    require_postgres, test_user, scans, indexed
):
    document = await _add_document(test_user)
    staged_path = Path(document.file_path)

    assert await _process(document) is False

    assert [(path, doc_id) for path, doc_id, _ in scans] == [(staged_path.resolve(), document.id)]
    assert indexed == [(document.id, "scanning")]
    stored = await _load(test_user, document.id)
    assert stored.status == "indexed"
    assert not is_staged_path(stored.file_path)
    assert stored.staged_at is None
    assert Path(stored.file_path).read_text(encoding="utf-8") == "staged content"
    assert not staged_path.exists()


async def test_a_public_staged_upload_is_promoted_into_the_public_folder(
    require_postgres, test_user, scans, indexed
):
    document = await _add_document(test_user, visibility="public")

    await _process(document)

    stored = await _load(test_user, document.id)
    assert scans[0][2] == "public"
    assert stored.status == "indexed"
    assert not is_staged_path(stored.file_path)
    assert Path(stored.file_path).is_file()


async def test_an_infected_upload_is_rejected_and_its_owner_quarantined(
    require_postgres, test_user, scans, indexed, quarantined
):
    scans.error = InfectedFileError("Eicar-Test-Signature")
    document = await _add_document(test_user)

    assert await _process(document) is False

    stored = await _load(test_user, document.id)
    assert stored.status == "rejected"
    assert stored.error_message == document_tasks.REJECTED_MESSAGE
    assert indexed == []  # never parsed or indexed
    assert quarantined == [(test_user.id, "Eicar-Test-Signature")]


async def test_scanner_down_requeues_the_document_for_a_retry(
    require_postgres, test_user, scans, indexed
):
    scans.error = ClamAVUnavailableError("ClamAV did not respond to ping")
    document = await _add_document(test_user)

    with pytest.raises(document_tasks.ScanUnavailableError):
        await _process(document)

    stored = await _load(test_user, document.id)
    assert stored.status == "queued"  # frees its slot; Celery retries the job
    assert is_staged_path(stored.file_path)
    assert indexed == []
    assert isinstance(document_tasks.ScanUnavailableError("x"), ConnectionError)  # autoretry


async def test_a_parse_failure_keeps_the_file_in_staging(require_postgres, test_user, scans, monkeypatch):
    async def failing_index(db, document):
        document.status = "failed"
        document.error_message = "Could not read this file."
        await db.commit()
        return document

    monkeypatch.setattr(document_tasks, "index_document", failing_index)
    document = await _add_document(test_user)

    await _process(document)

    stored = await _load(test_user, document.id)
    assert stored.status == "failed"
    assert is_staged_path(stored.file_path)
    assert Path(stored.file_path).is_file()


async def test_an_already_promoted_document_is_not_scanned_again(
    require_postgres, test_user, scans, indexed
):
    document = await _add_document(test_user, staged=False)

    await _process(document)

    assert scans == []
    assert indexed == [(document.id, "processing")]


async def test_a_rejected_document_is_never_processed(require_postgres, test_user, scans, indexed):
    document = await _add_document(test_user, status="rejected")

    assert await _process(document) is False

    assert scans == [] and indexed == []
    assert (await _load(test_user, document.id)).status == "rejected"


async def test_a_scanning_document_holds_a_processing_slot(require_postgres, test_user, scans, indexed):
    for _ in range(2):
        await _add_document(test_user, status="scanning", deadline=_in(600))
    waiting = await _add_document(test_user)

    assert await _process(waiting) is True

    assert (await _load(test_user, waiting.id)).status == "queued"
    assert scans == []


async def test_a_stuck_scan_is_failed_and_frees_its_slot(require_postgres, test_user, scans, indexed):
    stuck = await _add_document(test_user, status="scanning", deadline=_in(-60))
    await _add_document(test_user, status="scanning", deadline=_in(600))
    waiting = await _add_document(test_user)

    assert await _process(waiting) is False

    assert (await _load(test_user, stuck.id)).status == "failed"
    assert (await _load(test_user, waiting.id)).status == "indexed"


async def test_giving_up_never_overwrites_a_rejection(require_postgres, test_user):
    document = await _add_document(test_user, status="rejected")

    await document_tasks._mark_failed_and_dispose(document.id, test_user.id, "user")

    assert (await _load(test_user, document.id)).status == "rejected"


async def test_giving_up_on_the_scanner_says_scanning_is_unavailable(require_postgres, test_user):
    document = await _add_document(test_user, status="queued")

    await document_tasks._mark_failed_and_dispose(
        document.id, test_user.id, "user", document_tasks.SCAN_UNAVAILABLE_MESSAGE
    )

    stored = await _load(test_user, document.id)
    assert stored.status == "failed"
    assert stored.error_message == document_tasks.SCAN_UNAVAILABLE_MESSAGE


async def test_rejected_uploads_do_not_use_storage(require_postgres, test_user):
    await _add_document(test_user, status="indexed", staged=False)
    await _add_document(test_user, status="rejected")

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, test_user.role)
        assert await upload_limits.storage_used(session, test_user.id) == 1_000


# --- API --------------------------------------------------------------------------------


async def test_upload_stages_the_file_and_the_worker_promotes_it(
    require_postgres, test_user, async_client, scans
):
    response = await async_client.post(
        "/api/v1/documents",
        headers=bearer(test_user),
        files={"file": ("notes.txt", b"plain staged upload text", "text/plain")},
        data={"visibility": "private"},
    )
    assert response.status_code in (200, 201), response.text
    document_id = uuid.UUID(response.json()["id"])

    assert len(scans) == 1 and is_staged_path(scans[0][0])
    stored = await _load(test_user, document_id)
    assert stored.status == "indexed"
    assert not is_staged_path(stored.file_path)

    download = await async_client.get(f"/api/v1/documents/{document_id}/download", headers=bearer(test_user))
    assert download.status_code == 200
    assert download.content == b"plain staged upload text"


async def test_an_infected_upload_is_accepted_then_rejected(
    require_postgres, test_user, async_client, scans, quarantined
):
    scans.error = InfectedFileError("Eicar-Test-Signature")
    response = await async_client.post(
        "/api/v1/documents",
        headers=bearer(test_user),
        files={"file": ("eicar.txt", b"pretend malware", "text/plain")},
        data={"visibility": "private"},
    )
    assert response.status_code in (200, 201), response.text
    document_id = uuid.UUID(response.json()["id"])

    stored = await _load(test_user, document_id)
    assert stored.status == "rejected"
    assert quarantined == [(test_user.id, "Eicar-Test-Signature")]


@pytest.mark.parametrize("endpoint", ["download", "content"])
async def test_a_staged_file_cannot_be_opened(require_postgres, test_user, async_client, endpoint):
    document = await _add_document(test_user, status="queued")

    response = await async_client.get(f"/api/v1/documents/{document.id}/{endpoint}", headers=bearer(test_user))

    assert response.status_code == 409
    assert "still being checked" in response.json()["detail"]


@pytest.mark.parametrize("endpoint", ["download", "content"])
async def test_a_rejected_file_cannot_be_opened(require_postgres, test_user, async_client, endpoint):
    document = await _add_document(test_user, status="rejected")

    response = await async_client.get(f"/api/v1/documents/{document.id}/{endpoint}", headers=bearer(test_user))

    assert response.status_code == 409
    assert "malware" in response.json()["detail"]


async def test_another_user_gets_404_for_a_staged_file(require_postgres, test_user, test_user_2, async_client):
    document = await _add_document(test_user, status="queued")

    response = await async_client.get(f"/api/v1/documents/{document.id}/download", headers=bearer(test_user_2))

    assert response.status_code == 404
