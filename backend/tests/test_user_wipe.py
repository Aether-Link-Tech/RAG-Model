"""Comprehensive tests for user-scoped data wipe (AL-261)."""
from __future__ import annotations

import asyncio
import hashlib
import io
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from backend.app.core.config import settings
from backend.app.db.chroma import get_private_collection, get_public_collection, private_collection_name
from backend.app.db.rls import clear_rls_context, configure_rls_context
from backend.app.models.audit import SecurityAuditLog
from backend.app.models.collection import Collection
from backend.app.models.conversation import Conversation, Message
from backend.app.models.document import Document
from backend.app.models.document_chunk import DocumentChunk
from backend.app.models.document_image import DocumentImage
from backend.app.models.fingerprint import DocumentFingerprint, DocumentFingerprintBand
from backend.app.models.user import User
from backend.app.services import audit_log, user_wipe
from backend.app.services.document_images import image_folder
from backend.app.services.storage_paths import (
    build_public_storage_path,
    build_quarantine_path,
    build_storage_path,
)
from backend.app.services.user_wipe import UserWipeResult, wipe_user_data
from backend.app.services.vector_store import upsert_chunks
from backend.app.tasks import document_tasks
from backend.tests.conftest import (
    TestingSessionLocal,
    _CleanupSessionLocal,
    bearer,
    fake_embed,
)


@dataclass
class _UserSeed:
    user: User
    collection_id: uuid.UUID
    private_doc_id: uuid.UUID
    public_doc_id: uuid.UUID
    private_file_path: Path
    public_file_path: Path
    private_image_path: Path
    public_image_path: Path
    conversation_id: uuid.UUID
    message_ids: list[uuid.UUID]
    quarantine_file_path: Path


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _snapshot_files(root: Path) -> dict[str, str]:
    """Return {relative_posix_path: sha256} for all regular files under root."""
    if not root.exists():
        return {}
    result: dict[str, str] = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            result[p.relative_to(root).as_posix()] = _sha256_bytes(p.read_bytes())
    return result


def _snapshot_collection_vectors(
    collection: Any, user_id: uuid.UUID | None = None
) -> list[tuple[str, dict, list[float]]]:
    """Capture sorted (id, metadata, embedding) tuples from a Chroma collection."""
    if collection is None:
        return []
    kwargs: dict[str, Any] = {"include": ["metadatas", "embeddings"]}
    if user_id is not None:
        kwargs["where"] = {"user_id": {"$eq": user_id.hex}}
    raw = collection.get(**kwargs)
    ids = raw.get("ids") or []
    metas = raw.get("metadatas") or []
    embs = raw.get("embeddings")
    if embs is None:
        embs = [[] for _ in ids]
    rows = []
    for cid, meta, emb in zip(ids, metas, embs):
        rows.append((cid, dict(meta or {}), [float(x) for x in emb]))
    rows.sort(key=lambda r: r[0])
    return rows


async def _snapshot_user_db(user_id: uuid.UUID) -> dict[str, list[str]]:
    """Capture sorted primary-key / composite-key strings for all user-owned tables."""
    async with _CleanupSessionLocal() as session:
        docs = (
            await session.execute(
                select(Document.id).where(Document.user_id == user_id).order_by(Document.id)
            )
        ).scalars().all()
        chunks = (
            await session.execute(
                select(DocumentChunk.id).where(DocumentChunk.user_id == user_id).order_by(DocumentChunk.id)
            )
        ).scalars().all()
        images = (
            await session.execute(
                select(DocumentImage.id).where(DocumentImage.user_id == user_id).order_by(DocumentImage.id)
            )
        ).scalars().all()
        fps = (
            await session.execute(
                select(DocumentFingerprint.document_id)
                .where(DocumentFingerprint.user_id == user_id)
                .order_by(DocumentFingerprint.document_id)
            )
        ).scalars().all()
        bands = (
            await session.execute(
                select(DocumentFingerprintBand.document_id, DocumentFingerprintBand.band)
                .where(DocumentFingerprintBand.user_id == user_id)
                .order_by(DocumentFingerprintBand.document_id, DocumentFingerprintBand.band)
            )
        ).all()
        colls = (
            await session.execute(
                select(Collection.id).where(Collection.user_id == user_id).order_by(Collection.id)
            )
        ).scalars().all()
        convs = (
            await session.execute(
                select(Conversation.id).where(Conversation.user_id == user_id).order_by(Conversation.id)
            )
        ).scalars().all()
        msgs = (
            await session.execute(
                select(Message.id).where(Message.user_id == user_id).order_by(Message.id)
            )
        ).scalars().all()

    return {
        "documents": [str(x) for x in docs],
        "document_chunks": [str(x) for x in chunks],
        "document_images": [str(x) for x in images],
        "document_fingerprints": [str(x) for x in fps],
        "document_fingerprint_bands": [f"{d}:{b}" for d, b in bands],
        "collections": [str(x) for x in colls],
        "conversations": [str(x) for x in convs],
        "messages": [str(x) for x in msgs],
    }


async def _seed_full_user_data(
    user: User,
    *,
    tag: str,
    create_vectors: bool = True,
    create_files: bool = True,
) -> _UserSeed:
    """Populate private + public docs, chunks, images, fingerprints, collections, conversations, messages, Chroma, FS, and quarantine."""
    coll_id = uuid.uuid4()
    priv_doc_id = uuid.uuid4()
    pub_doc_id = uuid.uuid4()
    conv_id = uuid.uuid4()
    msg1_id = uuid.uuid4()
    msg2_id = uuid.uuid4()

    priv_filename = f"{tag}_private_secret.txt"
    pub_filename = f"{tag}_public_report.txt"
    priv_file_path = Path(build_storage_path(user.id, priv_doc_id, priv_filename))
    pub_file_path = Path(build_public_storage_path(pub_doc_id, pub_filename))

    priv_img_dir = image_folder(user.id, priv_doc_id, visibility="private")
    pub_img_dir = image_folder(user.id, pub_doc_id, visibility="public")
    priv_img_path = priv_img_dir / "img_0.png"
    pub_img_path = pub_img_dir / "img_0.png"

    if create_files:
        priv_file_path.write_bytes(f"private-body-{tag}-{user.id}".encode())
        pub_file_path.write_bytes(f"public-body-{tag}-{user.id}".encode())
        priv_img_dir.mkdir(parents=True, exist_ok=True)
        pub_img_dir.mkdir(parents=True, exist_ok=True)
        priv_img_path.write_bytes(b"\x89PNG\r\n\x1a\nprivate-" + tag.encode())
        pub_img_path.write_bytes(b"\x89PNG\r\n\x1a\npublic-" + tag.encode())

    quarantine_path = Path(build_quarantine_path(user.id, uuid.uuid4()))
    quarantine_path.write_bytes(f"quarantine-evidence-{tag}-{user.id}".encode())

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, user.id, user.role)
        session.add(Collection(id=coll_id, user_id=user.id, name=f"coll-{tag}-{coll_id.hex[:6]}"))
        await session.flush()

        priv_doc = Document(
            id=priv_doc_id,
            user_id=user.id,
            collection_id=coll_id,
            filename=priv_filename,
            file_path=str(priv_file_path),
            mime_type="text/plain",
            file_size=64,
            file_hash=_sha256_bytes(f"priv-{priv_doc_id}".encode()),
            status="indexed",
            visibility="private",
        )
        pub_doc = Document(
            id=pub_doc_id,
            user_id=user.id,
            collection_id=coll_id,
            filename=pub_filename,
            file_path=str(pub_file_path),
            mime_type="text/plain",
            file_size=64,
            file_hash=_sha256_bytes(f"pub-{pub_doc_id}".encode()),
            status="indexed",
            visibility="public",
        )
        session.add_all([priv_doc, pub_doc])
        await session.flush()

        priv_img = DocumentImage(
            id=uuid.uuid4(),
            document_id=priv_doc_id,
            user_id=user.id,
            image_index=0,
            page=1,
            size_bytes=16,
            file_path=str(priv_img_path),
            ocr_status="done",
            ocr_text=f"ocr private {tag}",
        )
        pub_img = DocumentImage(
            id=uuid.uuid4(),
            document_id=pub_doc_id,
            user_id=user.id,
            image_index=0,
            page=1,
            size_bytes=16,
            file_path=str(pub_img_path),
            ocr_status="done",
            ocr_text=f"ocr public {tag}",
        )
        session.add_all([priv_img, pub_img])
        await session.flush()

        session.add_all(
            [
                DocumentChunk(
                    id=uuid.uuid4(),
                    document_id=priv_doc_id,
                    user_id=user.id,
                    visibility="private",
                    chunk_index=0,
                    content=f"private chunk content {tag}",
                    chroma_id=f"{priv_doc_id}:0",
                ),
                DocumentChunk(
                    id=uuid.uuid4(),
                    document_id=pub_doc_id,
                    user_id=user.id,
                    visibility="public",
                    chunk_index=0,
                    content=f"public chunk content {tag}",
                    chroma_id=f"{pub_doc_id}:0",
                ),
            ]
        )

        session.add_all(
            [
                DocumentFingerprint(
                    document_id=priv_doc_id,
                    user_id=user.id,
                    visibility="private",
                    num_perm=4,
                    signature=b"\x01" * 32,
                ),
                DocumentFingerprint(
                    document_id=pub_doc_id,
                    user_id=user.id,
                    visibility="public",
                    num_perm=4,
                    signature=b"\x02" * 32,
                ),
                DocumentFingerprintBand(
                    document_id=priv_doc_id,
                    band=0,
                    hash=12345,
                    user_id=user.id,
                    visibility="private",
                ),
                DocumentFingerprintBand(
                    document_id=pub_doc_id,
                    band=0,
                    hash=67890,
                    user_id=user.id,
                    visibility="public",
                ),
            ]
        )

        session.add(Conversation(id=conv_id, user_id=user.id, title=f"conv-{tag}"))
        await session.flush()
        session.add_all(
            [
                Message(
                    id=msg1_id,
                    conversation_id=conv_id,
                    user_id=user.id,
                    role="user",
                    content=f"hello {tag}",
                ),
                Message(
                    id=msg2_id,
                    conversation_id=conv_id,
                    user_id=user.id,
                    role="assistant",
                    content=f"reply {tag}",
                ),
            ]
        )
        await session.commit()

    if create_vectors:
        upsert_chunks(
            user_id=user.id,
            ids=[f"{priv_doc_id}:0"],
            embeddings=[fake_embed(f"private chunk content {tag}")],
            documents=[f"private chunk content {tag}"],
            metadatas=[{"document_id": str(priv_doc_id), "chunk_index": 0}],
            visibility="private",
        )
        upsert_chunks(
            user_id=user.id,
            ids=[f"{pub_doc_id}:0"],
            embeddings=[fake_embed(f"public chunk content {tag}")],
            documents=[f"public chunk content {tag}"],
            metadatas=[{"document_id": str(pub_doc_id), "chunk_index": 0}],
            visibility="public",
        )

    return _UserSeed(
        user=user,
        collection_id=coll_id,
        private_doc_id=priv_doc_id,
        public_doc_id=pub_doc_id,
        private_file_path=priv_file_path,
        public_file_path=pub_file_path,
        private_image_path=priv_img_path,
        public_image_path=pub_img_path,
        conversation_id=conv_id,
        message_ids=[msg1_id, msg2_id],
        quarantine_file_path=quarantine_path,
    )


async def _clear_audit_logs(*user_ids: uuid.UUID) -> None:
    if not user_ids:
        return
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("DELETE FROM security_audit_log WHERE user_id = ANY(:uids)"),
            {"uids": list(user_ids)},
        )
        await session.commit()


async def _fetch_audit_rows(user_id: uuid.UUID) -> list[Any]:
    async with _CleanupSessionLocal() as session:
        rows = await session.execute(
            select(SecurityAuditLog)
            .where(SecurityAuditLog.user_id == user_id)
            .order_by(SecurityAuditLog.created_at)
        )
        return list(rows.scalars().all())


@pytest.fixture(autouse=True)
def _use_nullpool_session_for_wipe(monkeypatch):
    """Ensure user_wipe's internal session factory uses NullPool for per-test event loops."""
    monkeypatch.setattr(user_wipe, "AsyncSessionLocal", TestingSessionLocal)


@pytest.fixture
def isolated_quarantine_dir(tmp_path, monkeypatch) -> Path:
    qdir = tmp_path / "clamav_quarantine"
    qdir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(settings, "CLAMAV_QUARANTINE_DIR", str(qdir))
    return qdir


# ---------------------------------------------------------------------------
# Tests 1-8: Full end-to-end wipe, User B integrity, quarantine preservation, idempotency
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_wipe_removes_all_user_a_data_and_preserves_user_b_and_quarantine(
    test_user: User,
    test_user_2: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """Covers mandatory criteria 1, 2, 3, 4, 5, 6, 7, 8."""
    try:
        seed_a = await _seed_full_user_data(test_user, tag="alpha")
        seed_b = await _seed_full_user_data(test_user_2, tag="beta")

        # Capture User B before-snapshots across DB, filesystem, vectors, and quarantine.
        b_db_before = await _snapshot_user_db(test_user_2.id)
        b_priv_files_before = _snapshot_files(Path(settings.UPLOAD_DIR) / "users" / str(test_user_2.id))
        b_pub_file_hash_before = _sha256_bytes(seed_b.public_file_path.read_bytes())
        b_pub_img_hash_before = _sha256_bytes(seed_b.public_image_path.read_bytes())
        b_priv_vecs_before = _snapshot_collection_vectors(get_private_collection(test_user_2.id))
        b_pub_vecs_before = _snapshot_collection_vectors(get_public_collection(), user_id=test_user_2.id)
        quarantine_before = _snapshot_files(isolated_quarantine_dir)

        assert len(b_priv_vecs_before) == 1
        assert len(b_pub_vecs_before) == 1
        assert len(quarantine_before) == 2

        # Execute wipe for User A
        result = await wipe_user_data(test_user.id)
        assert isinstance(result, UserWipeResult)
        assert result.target_user_id == test_user.id
        assert result.status == "active"
        assert result.documents_deleted == 2
        assert result.collections_deleted == 1
        assert result.conversations_deleted == 1
        assert result.private_collection_deleted is True
        assert result.public_vectors_deleted == 1
        assert result.private_storage_deleted is True
        assert result.public_files_deleted == 1
        assert result.public_image_dirs_deleted == 1
        assert result.is_retry is False
        assert result.already_clean is False

        # (1) User A's DB rows are completely removed; User A row itself is preserved & active.
        a_db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in a_db_after.values()), f"Residual User A DB rows: {a_db_after}"
        async with _CleanupSessionLocal() as session:
            user_a_row = await session.get(User, test_user.id)
            assert user_a_row is not None
            assert user_a_row.status == "active"

        # (2) User A's private Chroma collection is removed.
        assert get_private_collection(test_user.id) is None
        coll_names = {getattr(c, "name", c) for c in chroma_client.list_collections()}
        assert private_collection_name(test_user.id) not in coll_names

        # (3) Only User A's public vectors are removed from public_knowledge.
        a_pub_vecs_after = _snapshot_collection_vectors(get_public_collection(), user_id=test_user.id)
        assert a_pub_vecs_after == []

        # User A's private & public files are removed.
        assert not (Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)).exists()
        assert not seed_a.public_file_path.exists()
        assert not seed_a.public_image_path.exists()

        # (4) User B's DB rows remain identical (counts & sorted IDs).
        b_db_after = await _snapshot_user_db(test_user_2.id)
        assert b_db_after == b_db_before

        # (5) User B's private and public files remain byte-identical.
        b_priv_files_after = _snapshot_files(Path(settings.UPLOAD_DIR) / "users" / str(test_user_2.id))
        assert b_priv_files_after == b_priv_files_before
        assert seed_b.public_file_path.exists()
        assert _sha256_bytes(seed_b.public_file_path.read_bytes()) == b_pub_file_hash_before
        assert seed_b.public_image_path.exists()
        assert _sha256_bytes(seed_b.public_image_path.read_bytes()) == b_pub_img_hash_before

        # (6) User B's private and public vectors remain identical (IDs, metadata, embeddings).
        b_priv_vecs_after = _snapshot_collection_vectors(get_private_collection(test_user_2.id))
        b_pub_vecs_after = _snapshot_collection_vectors(get_public_collection(), user_id=test_user_2.id)
        assert b_priv_vecs_after == b_priv_vecs_before
        assert b_pub_vecs_after == b_pub_vecs_before

        # (7) Quarantine evidence for both users remains untouched.
        quarantine_after = _snapshot_files(isolated_quarantine_dir)
        assert quarantine_after == quarantine_before

        # (8) Repeated wipe is safe and idempotent.
        retry_res = await wipe_user_data(test_user.id)
        assert retry_res.status == "active"
        assert retry_res.already_clean is True
        assert retry_res.documents_deleted == 0
        assert retry_res.collections_deleted == 0
        assert retry_res.conversations_deleted == 0
        assert retry_res.private_collection_deleted is False
        assert retry_res.public_vectors_deleted == 0
        assert retry_res.private_storage_deleted is False
        assert retry_res.public_files_deleted == 0
        assert retry_res.public_image_dirs_deleted == 0
        assert await _snapshot_user_db(test_user_2.id) == b_db_before
        assert _snapshot_collection_vectors(get_public_collection(), user_id=test_user_2.id) == b_pub_vecs_before
    finally:
        await _clear_audit_logs(test_user.id, test_user_2.id)


# ---------------------------------------------------------------------------
# Tests 9-10: Simulated failure recovery & resume
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_simulated_failure_after_vector_deletion_resumes_safely(
    test_user: User,
    test_user_2: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """Covers mandatory criterion 9: failure right after Chroma deletion leaves user quarantined and resumes safely."""
    try:
        seed_a = await _seed_full_user_data(test_user, tag="failvec")
        await _seed_full_user_data(test_user_2, tag="keepvec")
        b_db_before = await _snapshot_user_db(test_user_2.id)

        real_fs_delete = user_wipe._delete_user_filesystem_data

        def _boom_fs(*args, **kwargs):
            raise RuntimeError("simulated filesystem outage")

        monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", _boom_fs)
        with pytest.raises(RuntimeError, match="simulated filesystem outage"):
            await wipe_user_data(test_user.id)

        # User A must remain quarantined; vectors are already gone, DB/files still exist.
        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "quarantined"
        assert get_private_collection(test_user.id) is None
        assert seed_a.public_file_path.exists()

        # Restore FS delete and resume.
        monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", real_fs_delete)
        resumed = await wipe_user_data(test_user.id)
        assert resumed.is_retry is True
        assert resumed.status == "active"
        assert resumed.documents_deleted == 2
        assert not seed_a.public_file_path.exists()
        assert all(v == [] for v in (await _snapshot_user_db(test_user.id)).values())
        assert await _snapshot_user_db(test_user_2.id) == b_db_before
    finally:
        await _clear_audit_logs(test_user.id, test_user_2.id)


@pytest.mark.asyncio
async def test_simulated_failure_after_filesystem_deletion_resumes_safely(
    test_user: User,
    test_user_2: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """Covers mandatory criterion 10: failure after filesystem deletion leaves user quarantined and resumes safely."""
    try:
        seed_a = await _seed_full_user_data(test_user, tag="failfs")
        await _seed_full_user_data(test_user_2, tag="keepfs")
        b_db_before = await _snapshot_user_db(test_user_2.id)

        real_record = audit_log.record_security_event
        fail_next_completed = True

        async def _flaky_audit(*args, **kwargs):
            nonlocal fail_next_completed
            if kwargs.get("event_type") == audit_log.USER_WIPE_DATA_DELETED and fail_next_completed:
                fail_next_completed = False
                raise RuntimeError("simulated audit sink failure")
            return await real_record(*args, **kwargs)

        monkeypatch.setattr(audit_log, "record_security_event", _flaky_audit)
        with pytest.raises(RuntimeError, match="simulated audit sink failure"):
            await wipe_user_data(test_user.id)

        # User A must still be quarantined; files & vectors are deleted.
        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "quarantined"
        assert not seed_a.public_file_path.exists()
        assert not (Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)).exists()

        # Resume wipe; completes cleanly and restores active status.
        resumed = await wipe_user_data(test_user.id)
        assert resumed.is_retry is True
        assert resumed.status == "active"
        assert all(v == [] for v in (await _snapshot_user_db(test_user.id)).values())
        assert await _snapshot_user_db(test_user_2.id) == b_db_before
    finally:
        await _clear_audit_logs(test_user.id, test_user_2.id)


# ---------------------------------------------------------------------------
# Tests 11-12: Missing resources & invalid UUID rejection
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_missing_private_collection_and_missing_files_succeed_safely(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """Covers mandatory criterion 11: missing Chroma collection or missing files on disk do not error."""
    try:
        await _seed_full_user_data(
            test_user,
            tag="missing",
            create_vectors=False,
            create_files=False,
        )
        shutil.rmtree(Path(settings.UPLOAD_DIR) / "users" / str(test_user.id), ignore_errors=True)
        res = await wipe_user_data(test_user.id)
        assert res.status == "active"
        assert res.private_collection_deleted is False
        assert res.public_vectors_deleted == 0
        assert res.private_storage_deleted is False
        assert res.public_files_deleted == 0
        assert res.documents_deleted == 2
        assert all(v == [] for v in (await _snapshot_user_db(test_user.id)).values())
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
@pytest.mark.parametrize("bad_id", ["", "   ", "not-a-uuid", "../etc/passwd", "12345"])
async def test_invalid_uuid_rejected_before_any_destructive_operation(
    test_user: User,
    bad_id: str,
):
    """Covers mandatory criterion 12: malformed UUIDs raise ValueError before DB/FS/Chroma/audit access."""
    before_audit = await _fetch_audit_rows(test_user.id)
    with pytest.raises(ValueError, match="valid UUID"):
        await wipe_user_data(bad_id)
    assert await _fetch_audit_rows(test_user.id) == before_audit


# ---------------------------------------------------------------------------
# Tests 13-14: RLS enforcement & SECURITY DEFINER scoping
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_direct_rag_app_access_remains_constrained_by_rls(
    test_user: User,
    test_user_2: User,
    isolated_quarantine_dir: Path,
):
    """Covers mandatory criterion 13: rag_app cannot see another user's private data via RLS."""
    seed_a = await _seed_full_user_data(test_user, tag="rls_a", create_vectors=False)
    seed_b = await _seed_full_user_data(test_user_2, tag="rls_b", create_vectors=False)

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user_2.id, "user")
        visible_docs = (
            await session.execute(select(Document.id).where(Document.id == seed_a.private_doc_id))
        ).scalars().all()
        visible_convs = (
            await session.execute(select(Conversation.id).where(Conversation.id == seed_a.conversation_id))
        ).scalars().all()
        visible_colls = (
            await session.execute(select(Collection.id).where(Collection.id == seed_a.collection_id))
        ).scalars().all()
        own_doc = (
            await session.execute(select(Document.id).where(Document.id == seed_b.private_doc_id))
        ).scalars().all()

        assert visible_docs == []
        assert visible_convs == []
        assert visible_colls == []
        assert own_doc == [seed_b.private_doc_id]
        clear_rls_context(session)


@pytest.mark.asyncio
async def test_security_definer_functions_cannot_delete_different_users_data(
    test_user: User,
    test_user_2: User,
    isolated_quarantine_dir: Path,
):
    """Covers mandatory criterion 14: SECURITY DEFINER functions scope strictly to p_target_user_id and reject missing users."""
    await _seed_full_user_data(test_user, tag="sd_a", create_vectors=False)
    await _seed_full_user_data(test_user_2, tag="sd_b", create_vectors=False)
    b_db_before = await _snapshot_user_db(test_user_2.id)

    async with TestingSessionLocal() as session:
        # Even with RLS set to user B, calling functions for user A only affects user A, never user B.
        await configure_rls_context(session, test_user_2.id, "user")
        await session.execute(text("SELECT * FROM public.begin_user_wipe(:uid)"), {"uid": test_user.id})
        counts = (
            await session.execute(
                text("SELECT * FROM public.delete_user_owned_records(:uid)"),
                {"uid": test_user.id},
            )
        ).one()
        await session.execute(text("SELECT public.complete_user_wipe(:uid)"), {"uid": test_user.id})
        await session.commit()

        assert counts.documents_deleted == 2
        assert counts.collections_deleted == 1
        assert counts.conversations_deleted == 1

        # Unknown user raises P0002.
        with pytest.raises(DBAPIError) as exc_info:
            await session.execute(
                text("SELECT * FROM public.delete_user_owned_records(:uid)"),
                {"uid": uuid.uuid4()},
            )
        orig = getattr(exc_info.value, "orig", None)
        sqlstate = getattr(orig, "sqlstate", None) or getattr(orig, "pgcode", None)
        assert sqlstate == "P0002"
        await session.rollback()

    assert await _snapshot_user_db(test_user_2.id) == b_db_before


# ---------------------------------------------------------------------------
# Tests 15-16: Re-upload after wipe & Celery worker blocked while quarantined
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_user_a_becomes_active_and_can_reupload_after_wipe(
    async_client,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """Covers mandatory criterion 15: User A is active and can upload a new document after wipe."""
    try:
        await _seed_full_user_data(test_user, tag="reupload")
        res = await wipe_user_data(test_user.id)
        assert res.status == "active"

        upload = await async_client.post(
            "/api/v1/documents",
            headers=bearer(test_user),
            data={"visibility": "private"},
            files={"file": ("fresh_upload.txt", io.BytesIO(b"fresh content after wipe"), "text/plain")},
        )
        assert upload.status_code in (200, 201), upload.text
        payload = upload.json()
        assert payload["filename"] == "fresh_upload.txt"
    finally:
        await _clear_audit_logs(test_user.id)


async def _user_state(user_id: uuid.UUID) -> tuple[str, bool]:
    async with _CleanupSessionLocal() as session:
        row = (
            await session.execute(
                text("SELECT status, wipe_in_progress FROM public.users WHERE id = :uid"),
                {"uid": user_id},
            )
        ).one()
    return row[0], row[1]


async def _set_security_quarantine(user_id: uuid.UUID) -> None:
    """Quarantine the way an admin or the FR-074 trigger does: status only, no wipe mark."""
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE public.users SET status = 'quarantined' WHERE id = :uid"),
            {"uid": user_id},
        )
        await session.commit()


async def _wipe_completed_reasons(user_id: uuid.UUID) -> list[str]:
    async with _CleanupSessionLocal() as session:
        rows = await session.execute(
            select(SecurityAuditLog.reason).where(
                SecurityAuditLog.user_id == user_id,
                SecurityAuditLog.event_type == audit_log.USER_WIPE_COMPLETED,
            )
        )
        return [r or "" for r in rows.scalars().all()]


def _upload(async_client, user: User, name: str):
    return async_client.post(
        "/api/v1/documents",
        headers=bearer(user),
        data={"visibility": "private"},
        files={"file": (name, io.BytesIO(f"content of {name}".encode()), "text/plain")},
    )


@pytest.mark.asyncio
async def test_wipe_of_active_user_reports_active_and_logs_status_for_admins(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """AL-263: a normal wipe gives 'active' back, clears its mark and tells admins the outcome."""
    try:
        await _seed_full_user_data(test_user, tag="active-status")
        res = await wipe_user_data(test_user.id)

        assert res.status == "active"
        assert await _user_state(test_user.id) == ("active", False)
        reasons = await _wipe_completed_reasons(test_user.id)
        assert len(reasons) == 1 and "status_after=active" in reasons[0]
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_wipe_keeps_a_security_quarantine_until_an_admin_lifts_it(
    async_client,
    test_user: User,
    admin_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """AL-263: wiping a quarantined user removes the data but does not unlock the account.

    The user can upload again only after an admin lifts the quarantine.
    """
    try:
        await _seed_full_user_data(test_user, tag="security-quarantine")
        await _set_security_quarantine(test_user.id)

        res = await wipe_user_data(test_user.id, actor_user_id=admin_user.id)

        assert res.status == "quarantined"
        assert res.documents_deleted > 0
        assert await _user_state(test_user.id) == ("quarantined", False)
        reasons = await _wipe_completed_reasons(test_user.id)
        assert len(reasons) == 1 and "status_after=quarantined" in reasons[0]

        blocked = await _upload(async_client, test_user, "too_early.txt")
        assert blocked.status_code == 401

        lifted = await async_client.post(
            f"/api/v1/admin/users/{test_user.id}/unquarantine", headers=bearer(admin_user)
        )
        assert lifted.status_code == 200, lifted.text

        after = await _upload(async_client, test_user, "after_unlock.txt")
        assert after.status_code in (200, 201), after.text
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_admin_wipe_endpoint_reports_kept_quarantine(
    async_client,
    test_user: User,
    admin_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """AL-263: the admin API returns the final status, so the admin sees the user is still locked."""
    try:
        await _set_security_quarantine(test_user.id)
        resp = await async_client.post(
            f"/api/v1/admin/users/{test_user.id}/wipe",
            headers=bearer(admin_user),
            json={"confirm": True},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == "quarantined"
        assert await _user_state(test_user.id) == ("quarantined", False)
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_failed_wipe_lifted_by_admin_does_not_hide_a_later_security_quarantine(
    async_client,
    test_user: User,
    admin_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """AL-263: unquarantine clears the mark a failed wipe left, so a later security
    quarantine is not lifted by the next wipe."""
    try:
        # A wipe starts (marks its own quarantine) and stops before completing.
        async with TestingSessionLocal() as session:
            await session.execute(text("SELECT * FROM public.begin_user_wipe(:uid)"), {"uid": test_user.id})
            await session.commit()
        assert await _user_state(test_user.id) == ("quarantined", True)

        lifted = await async_client.post(
            f"/api/v1/admin/users/{test_user.id}/unquarantine", headers=bearer(admin_user)
        )
        assert lifted.status_code == 200, lifted.text
        assert await _user_state(test_user.id) == ("active", False)

        await _set_security_quarantine(test_user.id)
        res = await wipe_user_data(test_user.id)
        assert res.status == "quarantined"
        assert await _user_state(test_user.id) == ("quarantined", False)
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_security_quarantine_during_a_wipe_is_kept_when_the_wipe_ends(
    monkeypatch,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """AL-263: malware found while the wipe holds its own lock takes the lock over,
    so the end of the wipe does not unlock the account."""
    from backend.app.services import quarantine

    # The app's session pool may hold connections from another test's event loop (CI).
    monkeypatch.setattr(quarantine, "AsyncSessionLocal", TestingSessionLocal)
    try:
        async with TestingSessionLocal() as session:
            await session.execute(text("SELECT * FROM public.begin_user_wipe(:uid)"), {"uid": test_user.id})
            await session.commit()
        assert await _user_state(test_user.id) == ("quarantined", True)

        assert await quarantine.quarantine_user(test_user.id, "malware detected (test)") is True
        assert await _user_state(test_user.id) == ("quarantined", False)

        res = await wipe_user_data(test_user.id)
        assert res.status == "quarantined"
        assert await _user_state(test_user.id) == ("quarantined", False)

        async with _CleanupSessionLocal() as session:
            events = (
                await session.execute(
                    select(SecurityAuditLog.reason).where(
                        SecurityAuditLog.user_id == test_user.id,
                        SecurityAuditLog.event_type == audit_log.USER_QUARANTINED,
                    )
                )
            ).scalars().all()
        assert len(events) == 1
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_retry_of_a_failed_wipe_still_gives_active_back(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """AL-263 must not break FR-073 retries: a wipe that stopped half-way still unlocks on retry."""
    try:
        async with TestingSessionLocal() as session:
            await session.execute(text("SELECT * FROM public.begin_user_wipe(:uid)"), {"uid": test_user.id})
            await session.commit()

        res = await wipe_user_data(test_user.id)
        assert res.is_retry is True
        assert res.status == "active"
        assert await _user_state(test_user.id) == ("active", False)
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_celery_worker_cannot_recreate_data_while_user_is_quarantined(
    test_user: User,
    chroma_client,
    fake_embeddings,
    monkeypatch,
):
    """Covers mandatory criterion 16: _process_document aborts cleanly when User.status == 'quarantined'."""
    monkeypatch.setattr(document_tasks, "WorkerSessionLocal", TestingSessionLocal)

    doc_id = uuid.uuid4()
    file_path = Path(build_storage_path(test_user.id, doc_id, "quarantined_doc.txt"))
    file_path.write_bytes(b"should never be indexed while quarantined")

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, "user")
        session.add(
            Document(
                id=doc_id,
                user_id=test_user.id,
                filename="quarantined_doc.txt",
                file_path=str(file_path),
                mime_type="text/plain",
                file_size=40,
                file_hash=_sha256_bytes(b"should never be indexed while quarantined"),
                status="pending",
                visibility="private",
            )
        )
        await session.commit()

    # Transition user to quarantined.
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE public.users SET status = 'quarantined' WHERE id = :uid"),
            {"uid": test_user.id},
        )
        await session.commit()

    await document_tasks._process_document(doc_id, test_user.id, "user")

    async with _CleanupSessionLocal() as session:
        doc = await session.get(Document, doc_id)
        assert doc is not None
        assert doc.status == "pending"
        chunks = (
            await session.execute(select(DocumentChunk).where(DocumentChunk.document_id == doc_id))
        ).scalars().all()
        assert chunks == []
    assert get_private_collection(test_user.id) is None


# ---------------------------------------------------------------------------
# Test 17: Audit records without PII/path/filename leakage
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_audit_records_represent_wipe_lifecycle_without_leaking_paths_or_pii(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """Covers mandatory criterion 17: started, failed, and completed audit events without sensitive leakage."""
    try:
        await _seed_full_user_data(test_user, tag="auditleak")

        real_fs_delete = user_wipe._delete_user_filesystem_data
        monkeypatch.setattr(
            user_wipe,
            "_delete_user_filesystem_data",
            lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("sensitive/path/secret.txt")),
        )
        with pytest.raises(RuntimeError):
            await wipe_user_data(test_user.id, actor_user_id=test_user.id)

        monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", real_fs_delete)
        await wipe_user_data(test_user.id, actor_user_id=test_user.id)

        rows = await _fetch_audit_rows(test_user.id)
        event_types = [r.event_type for r in rows]
        assert audit_log.USER_WIPE_STARTED in event_types
        assert audit_log.USER_WIPE_FAILED in event_types
        assert audit_log.USER_WIPE_DATA_DELETED in event_types
        assert audit_log.USER_WIPE_COMPLETED in event_types

        for row in rows:
            assert row.filename is None
            assert row.ip_address is None
            assert "correlation_id=" in row.reason
            assert "auditleak_private_secret.txt" not in row.reason
            assert "auditleak_public_report.txt" not in row.reason
            assert "secret.txt" not in row.reason
            assert settings.UPLOAD_DIR not in row.reason
            assert test_user.email not in row.reason
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_advisory_lock_serializes_wipe_and_indexing_worker(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """Advisory lock prevents wipe from running concurrently with an active shared-lock holder."""
    import asyncio
    from backend.app.db.locks import user_advisory_lock, user_advisory_lock_key
    from backend.tests.conftest import test_engine

    assert user_advisory_lock_key(test_user.id) == user_advisory_lock_key(str(test_user.id))

    events: list[str] = []
    shared_acquired = asyncio.Event()
    release_shared = asyncio.Event()

    async def _hold_shared() -> None:
        async with user_advisory_lock(test_user.id, exclusive=False, bind=test_engine):
            events.append("shared_acquired")
            shared_acquired.set()
            await release_shared.wait()
            events.append("shared_releasing")

    try:
        await _seed_full_user_data(test_user, tag="lockrace")
        holder = asyncio.create_task(_hold_shared())
        await shared_acquired.wait()

        wipe_task = asyncio.create_task(wipe_user_data(test_user.id))
        await asyncio.sleep(0.15)
        # Wipe must still be waiting on the exclusive advisory lock.
        assert not wipe_task.done()

        release_shared.set()
        await holder
        result = await wipe_task
        events.append("wipe_done")

        assert result.status == "active"
        assert events == ["shared_acquired", "shared_releasing", "wipe_done"]
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_exclusive_wipe_lock_blocks_new_indexing_until_wipe_completes(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """While wipe holds the exclusive advisory lock, a new indexing worker cannot enter until wipe finishes."""
    import asyncio
    from backend.app.db.locks import user_advisory_lock
    from backend.tests.conftest import test_engine

    wipe_in_critical_section = asyncio.Event()
    allow_wipe_to_proceed = asyncio.Event()
    events: list[str] = []

    real_fs_delete = user_wipe._delete_user_filesystem_data

    def _paused_fs_delete(*args, **kwargs):
        # Signal that wipe is inside the exclusive lock, then block briefly on a threading event?
        # Since _delete_user_filesystem_data runs in asyncio.to_thread, use threading.Event.
        raise AssertionError("replaced below")

    import threading
    fs_entered = threading.Event()
    fs_release = threading.Event()

    def _blocking_fs_delete(*args, **kwargs):
        fs_entered.set()
        fs_release.wait(timeout=5)
        events.append("wipe_still_holding_lock")
        return real_fs_delete(*args, **kwargs)

    monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", _blocking_fs_delete)

    async def _attempt_shared_index() -> None:
        async with user_advisory_lock(test_user.id, exclusive=False, bind=test_engine):
            events.append("shared_entered")

    try:
        await _seed_full_user_data(test_user, tag="exclblock")
        wipe_task = asyncio.create_task(wipe_user_data(test_user.id))
        while not fs_entered.is_set():
            await asyncio.sleep(0.02)

        index_task = asyncio.create_task(_attempt_shared_index())
        await asyncio.sleep(0.15)
        assert not index_task.done(), "Indexing must wait while wipe holds exclusive advisory lock"

        fs_release.set()
        res = await wipe_task
        await index_task

        assert res.status == "active"
        assert events == ["wipe_still_holding_lock", "shared_entered"]
    finally:
        fs_release.set()
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_two_users_can_hold_locks_and_wipe_concurrently(
    test_user: User,
    test_user_2: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """Holding an exclusive advisory lock for User A does not block User B's wipe."""
    from backend.app.db.locks import user_advisory_lock
    from backend.tests.conftest import test_engine

    try:
        await _seed_full_user_data(test_user, tag="conc_a")
        await _seed_full_user_data(test_user_2, tag="conc_b")

        async with user_advisory_lock(test_user.id, exclusive=True, bind=test_engine):
            res_b = await wipe_user_data(test_user_2.id)
            assert res_b.status == "active"
            assert res_b.documents_deleted == 2
    finally:
        await _clear_audit_logs(test_user.id, test_user_2.id)


@pytest.mark.asyncio
async def test_failed_operation_releases_advisory_lock(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """An exception inside user_advisory_lock or wipe_user_data releases the advisory lock."""
    from backend.app.db.locks import user_advisory_lock
    from backend.tests.conftest import test_engine

    with pytest.raises(RuntimeError, match="boom"):
        async with user_advisory_lock(test_user.id, exclusive=True, bind=test_engine):
            raise RuntimeError("boom")

    try:
        await _seed_full_user_data(test_user, tag="lockrel")
        real_fs_delete = user_wipe._delete_user_filesystem_data
        monkeypatch.setattr(
            user_wipe,
            "_delete_user_filesystem_data",
            lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("fs-fail")),
        )
        with pytest.raises(RuntimeError, match="fs-fail"):
            await wipe_user_data(test_user.id)

        # Lock must be released so a subsequent exclusive lock + wipe succeeds immediately.
        monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", real_fs_delete)
        res = await wipe_user_data(test_user.id)
        assert res.status == "active"
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_failure_at_complete_user_wipe_keeps_quarantined_and_resumes(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """Failure at complete_user_wipe logs DATA_DELETED + FAILED(complete_user_wipe), omits COMPLETED, keeps quarantined, and resumes."""
    try:
        await _seed_full_user_data(test_user, tag="failcomplete")

        real_execute = TestingSessionLocal.kw["bind"]  # unused; wrap AsyncSession.execute
        from sqlalchemy.ext.asyncio import AsyncSession

        orig_execute = AsyncSession.execute
        fail_once = True

        async def _fail_on_complete(self, statement, *args, **kwargs):
            nonlocal fail_once
            if fail_once and "complete_user_wipe" in str(statement):
                fail_once = False
                raise RuntimeError("simulated complete_user_wipe failure")
            return await orig_execute(self, statement, *args, **kwargs)

        monkeypatch.setattr(AsyncSession, "execute", _fail_on_complete)
        with pytest.raises(RuntimeError, match="simulated complete_user_wipe failure"):
            await wipe_user_data(test_user.id)

        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "quarantined"

        rows = await _fetch_audit_rows(test_user.id)
        events = [r.event_type for r in rows]
        assert audit_log.USER_WIPE_DATA_DELETED in events
        assert audit_log.USER_WIPE_FAILED in events
        assert audit_log.USER_WIPE_COMPLETED not in events
        failed_row = [r for r in rows if r.event_type == audit_log.USER_WIPE_FAILED][-1]
        assert "phase=complete_user_wipe" in failed_row.reason

        resumed = await wipe_user_data(test_user.id)
        assert resumed.is_retry is True
        assert resumed.status == "active"
        events_after = [r.event_type for r in await _fetch_audit_rows(test_user.id)]
        assert audit_log.USER_WIPE_COMPLETED in events_after
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_failure_at_audit_completed_logs_failed_and_raises(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """Failure when recording USER_WIPE_COMPLETED logs USER_WIPE_FAILED (phase=audit_completed) and raises."""
    try:
        await _seed_full_user_data(test_user, tag="failauditcomp")
        real_record = audit_log.record_security_event

        async def _fail_completed(*args, **kwargs):
            if kwargs.get("event_type") == audit_log.USER_WIPE_COMPLETED:
                raise RuntimeError("simulated audit completed failure")
            return await real_record(*args, **kwargs)

        monkeypatch.setattr(audit_log, "record_security_event", _fail_completed)
        with pytest.raises(RuntimeError, match="simulated audit completed failure"):
            await wipe_user_data(test_user.id)

        rows = await _fetch_audit_rows(test_user.id)
        failed_rows = [r for r in rows if r.event_type == audit_log.USER_WIPE_FAILED]
        assert len(failed_rows) == 1
        assert "phase=audit_completed" in failed_rows[0].reason
        assert not any(r.event_type == audit_log.USER_WIPE_COMPLETED for r in rows)
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_wipe_epoch_increments_once_per_wipe_and_is_idempotent_on_retry(
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """wipe_epoch increments on fresh begin_user_wipe, stays unchanged on retry, and increments on next wipe."""
    try:
        assert test_user.wipe_epoch == 0

        async with TestingSessionLocal() as session:
            await session.execute(text("SELECT * FROM public.begin_user_wipe(:uid)"), {"uid": test_user.id})
            await session.commit()
        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "quarantined" and u.wipe_epoch == 1

        # Retry begin_user_wipe while already quarantined -> wipe_epoch stays 1.
        async with TestingSessionLocal() as session:
            await session.execute(text("SELECT * FROM public.begin_user_wipe(:uid)"), {"uid": test_user.id})
            await session.commit()
        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "quarantined" and u.wipe_epoch == 1

        # Complete wipe, then run a second full wipe -> wipe_epoch becomes 2.
        res = await wipe_user_data(test_user.id)
        assert res.status == "active"
        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "active" and u.wipe_epoch == 1

        res2 = await wipe_user_data(test_user.id)
        assert res2.status == "active"
        async with _CleanupSessionLocal() as session:
            u = await session.get(User, test_user.id)
            assert u is not None and u.status == "active" and u.wipe_epoch == 2
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_stale_pre_wipe_http_request_rejected_by_wipe_epoch_after_wipe_completes(
    async_client,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
):
    """A request authenticated before wipe (wipe_epoch=0) is rejected with 401 after wipe completes (wipe_epoch=1)."""
    from backend.app.api.deps import get_current_user
    from backend.app.main import app

    try:
        await _seed_full_user_data(test_user, tag="epochstale")
        stale_user = User(
            id=test_user.id,
            email=test_user.email,
            hashed_password=test_user.hashed_password,
            role=test_user.role,
            is_verified=True,
            is_deleted=False,
            status="active",
            wipe_epoch=0,
        )

        # Complete wipe -> status returns to 'active', wipe_epoch increments to 1.
        res = await wipe_user_data(test_user.id)
        assert res.status == "active"

        app.dependency_overrides[get_current_user] = lambda: stale_user
        try:
            doc_resp = await async_client.post(
                "/api/v1/documents",
                data={"visibility": "private"},
                files={"file": ("stale_upload.txt", io.BytesIO(b"should not persist"), "text/plain")},
            )
            assert doc_resp.status_code == 401

            coll_resp = await async_client.post(
                "/api/v1/collections",
                json={"name": "stale-collection"},
            )
            assert coll_resp.status_code == 401
        finally:
            app.dependency_overrides.pop(get_current_user, None)

        # Nothing was written by the stale request.
        db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in db_after.values())
        assert not (Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)).exists()
    finally:
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_quarantined_user_http_mutations_rejected_with_401(
    async_client,
    test_user: User,
):
    """HTTP mutations while User.status == 'quarantined' fail with 401 before writing DB or FS."""
    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE public.users SET status = 'quarantined' WHERE id = :uid"),
            {"uid": test_user.id},
        )
        await session.commit()

    doc_resp = await async_client.post(
        "/api/v1/documents",
        headers=bearer(test_user),
        data={"visibility": "private"},
        files={"file": ("blocked.txt", io.BytesIO(b"blocked"), "text/plain")},
    )
    assert doc_resp.status_code == 401

    coll_resp = await async_client.post(
        "/api/v1/collections",
        headers=bearer(test_user),
        json={"name": "blocked-coll"},
    )
    assert coll_resp.status_code == 401

    db_after = await _snapshot_user_db(test_user.id)
    assert all(v == [] for v in db_after.values())


# ---------------------------------------------------------------------------
# HTTP-vs-wipe concurrency tests
# ---------------------------------------------------------------------------


async def _wait_for_flag(flag, task, *, label: str, timeout: float = 5.0) -> None:
    import asyncio
    import time

    deadline = time.monotonic() + timeout
    while not flag.is_set():
        if task.done():
            exc = task.exception()
            if exc is not None:
                raise exc
            resp = task.result()
            raise AssertionError(f"{label} exited early before reaching hook: {getattr(resp, 'status_code', resp)} {getattr(resp, 'text', '')}")
        if time.monotonic() > deadline:
            raise TimeoutError(f"Timed out waiting for {label}")
        await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_http_upload_pauses_then_wipe_waits_and_removes_uploaded_data(
    async_client,
    test_user: User,
    chroma_client,
    fake_embeddings,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """1. upload_document holds shared lock while paused; wipe_user_data waits on exclusive lock and removes the upload."""
    import asyncio
    import threading
    from backend.app.api.v1 import documents as documents_api

    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)

    entered = threading.Event()
    release = threading.Event()
    real_check_storage = documents_api.upload_limits.check_storage

    # FR-091: the upload no longer scans in the request; pause it at its storage check instead.
    async def _blocking_check_storage(*args, **kwargs):
        entered.set()
        await asyncio.to_thread(release.wait, 5)
        return await real_check_storage(*args, **kwargs)

    monkeypatch.setattr(documents_api.upload_limits, "check_storage", _blocking_check_storage)
    monkeypatch.setattr(document_tasks, "WorkerSessionLocal", TestingSessionLocal)
    bg_tasks: list[asyncio.Task] = []

    def _async_delay(doc_id: str, uid: str, role: str = "user"):
        bg_tasks.append(
            asyncio.create_task(
                document_tasks._process_document(uuid.UUID(doc_id), uuid.UUID(uid), role)
            )
        )

    monkeypatch.setattr(document_tasks.process_document, "delay", _async_delay)

    try:
        upload_task = asyncio.create_task(
            async_client.post(
                "/api/v1/documents",
                headers=bearer(test_user),
                data={"visibility": "private"},
                files={"file": ("concurrent_up.txt", io.BytesIO(b"hello concurrent upload"), "text/plain")},
            )
        )
        await _wait_for_flag(entered, upload_task, label="upload_document check_storage")

        wipe_task = asyncio.create_task(wipe_user_data(test_user.id))
        await asyncio.sleep(0.1)
        assert not wipe_task.done(), "wipe_user_data must wait for in-flight upload_document shared lock"

        release.set()
        up_resp = await asyncio.wait_for(upload_task, timeout=10)
        assert up_resp.status_code in (200, 201), up_resp.text

        wipe_res = await asyncio.wait_for(wipe_task, timeout=10)
        if bg_tasks:
            await asyncio.wait_for(asyncio.gather(*bg_tasks), timeout=10)
        assert wipe_res.status == "active"
        assert wipe_res.documents_deleted == 1

        db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in db_after.values())
        assert not (Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)).exists()
    finally:
        release.set()
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_wipe_holds_exclusive_lock_while_concurrent_upload_waits_and_rejects_401(
    async_client,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """2. wipe_user_data holds exclusive lock; pre-authed POST /documents waits on shared lock and rejects with 401."""
    import asyncio
    import threading
    from backend.app.api.deps import get_current_user
    from backend.app.main import app

    fs_entered = threading.Event()
    fs_release = threading.Event()
    real_fs_delete = user_wipe._delete_user_filesystem_data

    def _blocking_fs(*args, **kwargs):
        fs_entered.set()
        fs_release.wait(timeout=5)
        return real_fs_delete(*args, **kwargs)

    monkeypatch.setattr(user_wipe, "_delete_user_filesystem_data", _blocking_fs)

    pre_authed_user = User(
        id=test_user.id,
        email=test_user.email,
        hashed_password=test_user.hashed_password,
        role=test_user.role,
        is_verified=True,
        is_deleted=False,
        status="active",
        wipe_epoch=test_user.wipe_epoch,
    )

    try:
        await _seed_full_user_data(test_user, tag="wipefirst")
        wipe_task = asyncio.create_task(wipe_user_data(test_user.id))
        await _wait_for_flag(fs_entered, wipe_task, label="wipe_user_data filesystem_delete")

        app.dependency_overrides[get_current_user] = lambda: pre_authed_user
        try:
            up_task = asyncio.create_task(
                async_client.post(
                    "/api/v1/documents",
                    data={"visibility": "private"},
                    files={"file": ("raced_up.txt", io.BytesIO(b"should reject 401"), "text/plain")},
                )
            )
            await asyncio.sleep(0.1)
            assert not up_task.done(), "upload_document must wait while wipe holds exclusive lock"

            fs_release.set()
            wipe_res = await wipe_task
            assert wipe_res.status == "active"

            up_resp = await up_task
            assert up_resp.status_code == 401
        finally:
            app.dependency_overrides.pop(get_current_user, None)

        db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in db_after.values())
        assert not (Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)).exists()
    finally:
        fs_release.set()
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_http_update_pauses_then_wipe_waits_and_removes_updated_data(
    async_client,
    test_user: User,
    chroma_client,
    fake_embeddings,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """3. update_document (replace) holds shared lock while paused; wipe_user_data waits and cleans everything."""
    import asyncio
    import threading
    from backend.app.api.v1 import documents as documents_api

    monkeypatch.setattr(settings, "PARSER_SANDBOX_ENABLED", False)

    entered = threading.Event()
    release = threading.Event()

    def _blocking_scan(*args, **kwargs):
        entered.set()
        release.wait(timeout=5)

    monkeypatch.setattr(documents_api, "scan_and_quarantine", _blocking_scan)
    monkeypatch.setattr(document_tasks, "WorkerSessionLocal", TestingSessionLocal)
    bg_tasks: list[asyncio.Task] = []

    def _async_delay(doc_id: str, uid: str, role: str = "user"):
        bg_tasks.append(
            asyncio.create_task(
                document_tasks._process_document(uuid.UUID(doc_id), uuid.UUID(uid), role)
            )
        )

    monkeypatch.setattr(document_tasks.process_document, "delay", _async_delay)

    try:
        seed = await _seed_full_user_data(test_user, tag="updconc")
        upd_task = asyncio.create_task(
            async_client.put(
                f"/api/v1/documents/{seed.private_doc_id}",
                headers=bearer(test_user),
                files={"file": ("replaced.txt", io.BytesIO(b"new replaced content"), "text/plain")},
            )
        )
        await _wait_for_flag(entered, upd_task, label="upload_document scan_and_quarantine")

        wipe_task = asyncio.create_task(wipe_user_data(test_user.id))
        await asyncio.sleep(0.1)
        assert not wipe_task.done(), "wipe_user_data must wait for in-flight update_document shared lock"

        release.set()
        upd_resp = await asyncio.wait_for(upd_task, timeout=10)
        assert upd_resp.status_code in (200, 202), upd_resp.text

        wipe_res = await asyncio.wait_for(wipe_task, timeout=10)
        if bg_tasks:
            await asyncio.wait_for(asyncio.gather(*bg_tasks), timeout=10)
        assert wipe_res.status == "active"
        db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in db_after.values())
        assert not (Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)).exists()
    finally:
        release.set()
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_http_delete_pauses_then_wipe_serializes_safely(
    async_client,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """4. delete_document holds shared lock while paused; wipe_user_data serializes and leaves user fully wiped."""
    import asyncio
    from backend.app.api.v1 import documents as documents_api

    entered = asyncio.Event()
    release = asyncio.Event()

    def _blocking_del_chunks(*args, **kwargs):
        entered.set()
        # Synchronous hook inside delete_document; release is set from another task,
        # so use threading.Event for cross-task blocking without blocking the event loop?
        # delete_document calls delete_document_chunks synchronously on the event loop,
        # so we instead hook run_in_threadpool or use a short-lived threading.Event? No:
        # if it's synchronous on the event loop, blocking it blocks wipe_task!
        raise AssertionError("replaced below")

    import threading
    del_entered = threading.Event()
    del_release = threading.Event()
    orig_unlink = Path.unlink

    # Hook documents_api._unlink_if_exists or run_in_threadpool? Let's check: delete_document runs
    # `await run_in_threadpool(delete_document_chunks, ...)` or sync? Let's wrap delete_document_chunks
    # only if it's in threadpool, or wrap os.unlink / Path.unlink? Even simpler: wrap
    # documents_api.remove_image_files which is called inside delete_document!
    # Wait: if remove_image_files is sync on event loop, blocking it blocks the loop.
    # Instead, let's check: if we pause wipe_user_data? No, the test wants delete_document to start first!
    # Let's wrap `user_advisory_lock`? No, we want real `delete_document`!
    # Let's use a tiny async hook on `AsyncSession.commit` ONLY for the DELETE request's session!
    from sqlalchemy.ext.asyncio import AsyncSession

    orig_commit = AsyncSession.commit
    paused_once = False

    async def _pausing_commit(self, *args, **kwargs):
        nonlocal paused_once
        rls_uid = self.sync_session.info.get("rls_user_id")
        if not paused_once and rls_uid is not None and str(rls_uid) == str(test_user.id):
            paused_once = True
            entered.set()
            await release.wait()
        return await orig_commit(self, *args, **kwargs)

    try:
        seed = await _seed_full_user_data(test_user, tag="delconc")
        monkeypatch.setattr(AsyncSession, "commit", _pausing_commit)

        del_task = asyncio.create_task(
            async_client.delete(
                f"/api/v1/documents/{seed.private_doc_id}",
                headers=bearer(test_user),
            )
        )
        await asyncio.wait_for(entered.wait(), timeout=5)

        wipe_task = asyncio.create_task(wipe_user_data(test_user.id))
        await asyncio.sleep(0.1)
        assert not wipe_task.done(), "wipe_user_data must wait for in-flight delete_document shared lock"

        release.set()
        del_resp = await asyncio.wait_for(del_task, timeout=10)
        assert del_resp.status_code == 204, del_resp.text

        wipe_res = await asyncio.wait_for(wipe_task, timeout=10)
        assert wipe_res.status == "active"
        db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in db_after.values())
    finally:
        release.set()
        await _clear_audit_logs(test_user.id)


@pytest.mark.asyncio
async def test_pre_authed_http_request_aborts_401_if_user_quarantined_before_lock(
    async_client,
    test_user: User,
):
    """5. Request that passed get_current_user before quarantine aborts 401 on require_active_user_for_mutation."""
    from backend.app.api.deps import get_current_user
    from backend.app.main import app

    stale_user = User(
        id=test_user.id,
        email=test_user.email,
        hashed_password=test_user.hashed_password,
        role=test_user.role,
        is_verified=True,
        is_deleted=False,
        status="active",
        wipe_epoch=test_user.wipe_epoch,
    )

    async with _CleanupSessionLocal() as session:
        await session.execute(
            text("UPDATE public.users SET status = 'quarantined' WHERE id = :uid"),
            {"uid": test_user.id},
        )
        await session.commit()

    app.dependency_overrides[get_current_user] = lambda: stale_user
    try:
        resp = await async_client.post(
            "/api/v1/documents",
            data={"visibility": "private"},
            files={"file": ("pre_auth_quar.txt", io.BytesIO(b"should abort"), "text/plain")},
        )
        assert resp.status_code == 401
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    db_after = await _snapshot_user_db(test_user.id)
    assert all(v == [] for v in db_after.values())


@pytest.mark.asyncio
async def test_http_mutation_exception_releases_lock_and_leaves_no_orphans(
    async_client,
    test_user: User,
    chroma_client,
    isolated_quarantine_dir: Path,
    monkeypatch,
):
    """6. Exception during HTTP upload releases advisory lock and leaves no orphaned staged/final files."""
    from backend.app.api.v1 import documents as documents_api

    real_check_storage = documents_api.upload_limits.check_storage
    calls = []

    # FR-091: the upload no longer scans in the request; crash at the final storage check,
    # after the file was written to its temporary staging file.
    async def _boom_check_storage(*args, **kwargs):
        calls.append(1)
        if len(calls) == 2:
            raise RuntimeError("simulated crash")
        return await real_check_storage(*args, **kwargs)

    monkeypatch.setattr(documents_api.upload_limits, "check_storage", _boom_check_storage)

    try:
        with pytest.raises(RuntimeError, match="simulated crash"):
            await async_client.post(
                "/api/v1/documents",
                headers=bearer(test_user),
                data={"visibility": "private"},
                files={"file": ("crash_up.txt", io.BytesIO(b"crash body"), "text/plain")},
            )

        # No orphaned files in user's storage dir.
        user_dir = Path(settings.UPLOAD_DIR) / "users" / str(test_user.id)
        assert _snapshot_files(user_dir) == {}
        db_after = await _snapshot_user_db(test_user.id)
        assert all(v == [] for v in db_after.values())

        # Advisory lock was released so wipe_user_data acquires and completes immediately.
        wipe_res = await asyncio.wait_for(wipe_user_data(test_user.id), timeout=5)
        assert wipe_res.status == "active"
        assert wipe_res.documents_deleted == 0
        assert wipe_res.public_files_deleted == 0
    finally:
        await _clear_audit_logs(test_user.id)
