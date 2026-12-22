import asyncio
import hashlib
import os
import shutil
import subprocess
import threading
import uuid
import pytest
import pytest_asyncio
import httpx
from typing import AsyncGenerator
from sqlalchemy import delete
from sqlalchemy.pool import NullPool
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession

from backend.app.api.v1 import documents as documents_api
from backend.app.api.v1 import users as users_api
from backend.app.core.config import settings
from backend.app.db.rls import clear_rls_context, configure_rls_context
from backend.app.db.session import get_db
from backend.app.main import app
from backend.app.models.document import Document
from backend.app.models.user import User
from backend.app.tasks import document_tasks

# Test engine with NullPool using the non-superuser `rag_app` LOGIN role
test_engine = create_async_engine(
    settings.app_database_url,
    poolclass=NullPool,
    future=True,
)

TestingSessionLocal = async_sessionmaker(
    bind=test_engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)

# Privileged teardown-only engine (since `rag_app` is strictly denied hard DELETE on `users`)
_cleanup_engine = create_async_engine(
    settings.migration_database_url,
    poolclass=NullPool,
    future=True,
)
_CleanupSessionLocal = async_sessionmaker(
    bind=_cleanup_engine,
    class_=AsyncSession,
    expire_on_commit=False,
)


async def purge_test_users(*user_ids: uuid.UUID) -> None:
    """Teardown-only helper to hard-delete temporary test users via migration credentials."""
    if not user_ids:
        return
    async with _CleanupSessionLocal() as cleanup_session:
        await cleanup_session.execute(delete(User).where(User.id.in_(user_ids)))
        await cleanup_session.commit()


def _docker_engine_available() -> bool:
    if shutil.which("docker") is None:
        return False
    try:
        return subprocess.run(["docker", "info"], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


_DOCKER_AVAILABLE = _docker_engine_available()
# Modules that exercise the Docker sandbox themselves and must keep the real setting.
_SANDBOX_TEST_MODULES = ("test_sandboxed_parser", "test_al165_malicious_files")


@pytest.fixture(autouse=True)
def parser_sandbox_mode(request, monkeypatch):
    """Keep the suite runnable on machines without Docker (FR-067).

    In CI, or wherever a Docker engine is running, every upload is parsed in the
    real sandbox. On a laptop without Docker, non-sandbox tests fall back to
    in-process parsing instead of failing closed; sandbox tests keep their own setup.
    """
    if request.module.__name__.rsplit(".", 1)[-1] in _SANDBOX_TEST_MODULES:
        return
    if not _DOCKER_AVAILABLE and not os.getenv("CI"):
        monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)


@pytest.fixture(autouse=True)
def no_relevance_threshold(monkeypatch):
    """FR-027 thresholds are calibrated for the real model, not the fake test embeddings."""
    monkeypatch.setattr(settings, "RETRIEVAL_MIN_SIMILARITY", 0.0)
    monkeypatch.setattr(settings, "RETRIEVAL_MIN_KEYWORD_RELEVANCE", 0.0)


@pytest.fixture(autouse=True)
def no_query_rewrite(monkeypatch):
    """FR-029 calls the LLM; tests that need it turn it on with a fake model."""
    monkeypatch.setattr(settings, "REWRITE_ENABLED", False)


@pytest.fixture(autouse=True)
def no_intent_router(monkeypatch):
    """Semantic intent routing calls the LLM; tests that exercise it turn it on explicitly."""
    monkeypatch.setattr(settings, "INTENT_ROUTER_ENABLED", False)


@pytest.fixture(autouse=True)
def fake_redis():
    """In-memory Redis for the lockout counter and token blacklist (CI has no Redis)."""
    import fakeredis

    from backend.app.core.redis import set_redis_client

    client = fakeredis.FakeAsyncRedis(decode_responses=True)
    set_redis_client(client)
    yield client
    set_redis_client(None)


@pytest.fixture(autouse=True)
def isolate_storage(tmp_path, monkeypatch):
    """Isolate file storage per test using a temporary directory."""
    test_storage = tmp_path / "test_uploads"
    test_storage.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(settings, "UPLOAD_DIR", str(test_storage))
    yield str(test_storage)


@pytest.fixture(autouse=True)
def stub_rag_indexing(monkeypatch):
    """Decouple upload/deduplication tests from external Ollama/Chroma inference."""
    async def _noop_index_document(db: AsyncSession, document: Document) -> Document:
        # Ends like a successful run, so the document frees its processing slot (FR-087)
        # and, like the real indexer after the sandbox parse, leaves staging (FR-091).
        from backend.app.services.document_ingest import promote_if_staged

        await promote_if_staged(db, document)
        document.status = "indexed"
        await db.commit()
        return document

    def _noop_delete_document_chunks(*args, **kwargs) -> None:
        return None

    def _noop_delete_user_private_knowledge(*args, **kwargs) -> bool:
        return False

    monkeypatch.setattr(documents_api, "index_document", _noop_index_document)
    monkeypatch.setattr(documents_api, "delete_document_chunks", _noop_delete_document_chunks)
    monkeypatch.setattr(
        users_api,
        "delete_user_private_knowledge",
        _noop_delete_user_private_knowledge,
    )


@pytest.fixture(autouse=True)
def deleted_document_check_on_real_sessions_only(monkeypatch):
    """AL-422: fake sessions in unit tests run no SQL, so they skip the deleted-document check.

    Tests on a real database session still run the real check.
    """
    from backend.app.services import document_images, document_ingest, document_state

    real_check = document_state.ensure_document_exists

    async def check(db, document_id):
        if isinstance(db, AsyncSession):
            await real_check(db, document_id)

    monkeypatch.setattr(document_ingest, "ensure_document_exists", check)
    monkeypatch.setattr(document_images, "ensure_document_exists", check)


@pytest.fixture(autouse=True)
def run_document_tasks_synchronously(monkeypatch):
    """Run dispatched indexing in a separate event loop for deterministic API tests."""
    def _run_task(document_id: str, user_id: str, user_role: str = "user"):
        errors: list[BaseException] = []
        task_index_document = document_tasks.index_document

        async def _process() -> None:
            try:
                await document_tasks._process_document(
                    uuid.UUID(document_id),
                    uuid.UUID(user_id),
                    user_role,
                )
            finally:
                await document_tasks.worker_engine.dispose()

        def _thread_target() -> None:
            document_tasks.index_document = documents_api.index_document
            try:
                asyncio.run(_process())
            except BaseException as exc:
                errors.append(exc)
            finally:
                document_tasks.index_document = task_index_document

        thread = threading.Thread(target=_thread_target)
        thread.start()
        thread.join()
        if errors:
            raise errors[0]
        return None

    monkeypatch.setattr(document_tasks.process_document, "delay", _run_task)


@pytest.fixture(autouse=True)
def stub_clamav_scan(request, monkeypatch):
    """Keep normal upload tests independent of the ClamAV daemon.

    Uploads are scanned by the worker (FR-091) and replacements by the API, so both are stubbed.
    """
    if request.node.get_closest_marker("clamav_scan"):
        return
    from backend.app.tasks import document_tasks

    for module in (documents_api, document_tasks):
        monkeypatch.setattr(
            module,
            "scan_and_quarantine",
            lambda *args, **kwargs: None,
            raising=False,
        )


@pytest.fixture(autouse=True)
def stub_safe_preview(request, monkeypatch):
    """Indexing tests use placeholder files, so the safe preview copy (FR-091 / AL-376) is a
    small fixed text by default. Tests marked ``safe_preview`` build the real preview."""
    if request.node.get_closest_marker("safe_preview"):
        return
    from backend.app.services import document_ingest
    from backend.app.services.document_parser import SafePreview

    monkeypatch.setattr(
        document_ingest,
        "build_preview",
        lambda *args, **kwargs: SafePreview(b"preview", "text/plain; charset=utf-8", "txt"),
    )


@pytest.fixture(autouse=True)
def override_db_dependency():
    """Ensure every FastAPI request gets a fresh AsyncSession with NullPool."""
    async def _test_get_db() -> AsyncGenerator[AsyncSession, None]:
        async with TestingSessionLocal() as session:
            try:
                yield session
            finally:
                clear_rls_context(session)
                await session.close()

    app.dependency_overrides[get_db] = _test_get_db
    yield
    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def db_session() -> AsyncGenerator[AsyncSession, None]:
    """Yields a dedicated async database session for test setup and verification."""
    async with TestingSessionLocal() as session:
        yield session


@pytest_asyncio.fixture
async def test_user(db_session: AsyncSession) -> AsyncGenerator[User, None]:
    """Creates a primary test user in PostgreSQL and cleans up after the test."""
    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        email=f"user-{user_id.hex[:8]}@example.com",
        hashed_password="test_hashed_password_123",
        role="user",
        is_deleted=False,
    )
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)
    await configure_rls_context(db_session, user_id, "user")

    yield user

    try:
        clear_rls_context(db_session)
        await db_session.rollback()
    except Exception:
        pass
    await purge_test_users(user_id)


@pytest_asyncio.fixture
async def test_user_2(db_session: AsyncSession) -> AsyncGenerator[User, None]:
    """Creates a second test user to verify multi-user isolation and public pool deduplication."""
    prior_rls_uid = db_session.sync_session.info.get("rls_user_id")
    prior_rls_role = db_session.sync_session.info.get("rls_user_role", "user")
    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        email=f"user2-{user_id.hex[:8]}@example.com",
        hashed_password="test_hashed_password_456",
        role="user",
        is_deleted=False,
    )
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)
    if prior_rls_uid:
        await configure_rls_context(db_session, prior_rls_uid, prior_rls_role)
    else:
        await configure_rls_context(db_session, user_id, "user")

    yield user

    try:
        clear_rls_context(db_session)
        await db_session.rollback()
    except Exception:
        pass
    await purge_test_users(user_id)


FAKE_EMBEDDING_DIM = 16


def fake_embed(text: str) -> list[float]:
    """Deterministic bag-of-words embedding: shared words => nearby vectors."""
    vector = [0.0] * FAKE_EMBEDDING_DIM
    for word in text.lower().split():
        digest = hashlib.sha256(word.encode("utf-8")).digest()
        vector[digest[0] % FAKE_EMBEDDING_DIM] += 1.0
    if not any(vector):
        vector[0] = 1.0
    return vector


@pytest.fixture
def chroma_client(monkeypatch):
    """In-memory ChromaDB replacing the HTTP client; emptied after each test."""
    import chromadb
    from backend.app.db import chroma as chroma_module

    client = chromadb.EphemeralClient()
    monkeypatch.setattr(chroma_module, "get_chroma_client", lambda: client)
    yield client
    for collection in client.list_collections():
        client.delete_collection(getattr(collection, "name", collection))


@pytest.fixture
def fake_embeddings(monkeypatch):
    """Replace Ollama embedding calls with the deterministic fake_embed."""
    from backend.app.api.v1 import live_search as live_search_api
    from backend.app.api.v1 import retrieval as retrieval_api
    from backend.app.services import document_ingest

    async def _embed_texts(texts):
        return [fake_embed(t) for t in texts]

    async def _embed_query(text):
        return fake_embed(text)

    monkeypatch.setattr(document_ingest, "embed_texts", _embed_texts)
    monkeypatch.setattr(retrieval_api, "embed_query", _embed_query)
    monkeypatch.setattr(live_search_api, "embed_query", _embed_query)


@pytest_asyncio.fixture
async def async_client() -> AsyncGenerator[httpx.AsyncClient, None]:
    """Asynchronous HTTP test client bound directly to the FastAPI app."""
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


@pytest.fixture(autouse=True)
def audit_log_sessions():
    """Audit rows are written in their own session; point it at the test engine."""
    from backend.app.services import audit_log

    audit_log.set_audit_session_factory(TestingSessionLocal)
    yield
    audit_log.set_audit_session_factory(None)


@pytest_asyncio.fixture
async def admin_user(db_session: AsyncSession) -> AsyncGenerator[User, None]:
    """An active admin account (FR-004)."""
    user_id = uuid.uuid4()
    user = User(
        id=user_id,
        email=f"admin-{user_id.hex[:8]}@example.com",
        hashed_password="admin_hashed_password",
        role="admin",
        is_verified=True,
        is_deleted=False,
    )
    db_session.add(user)
    await db_session.commit()
    yield user
    await purge_test_users(user_id)


def bearer(user: User) -> dict[str, str]:
    from backend.app.core.security import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, role=user.role)}"}


def pytest_collection_modifyitems(config, items):
    """Tag every test listed in the TC-ISO catalog with `isolation` and `tc_iso(<id>)` (AL-269)."""
    from backend.tests.isolation_catalog import case_for

    for item in items:
        function = getattr(item, "originalname", None) or item.name.split("[")[0]
        for case in case_for(item.path.name, function):
            item.add_marker(pytest.mark.isolation)
            item.add_marker(pytest.mark.tc_iso(case))
