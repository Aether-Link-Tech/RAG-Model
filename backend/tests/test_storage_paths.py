"""Isolated unit tests for centralized per-user storage path hardening (AL-253)."""

from __future__ import annotations

import os
import uuid
from pathlib import Path

import pytest

from backend.app.core.config import settings
from backend.app.services import document_ingest
from backend.app.services.storage_paths import (
    UnsafeStoragePathError,
    build_document_storage_path,
    build_public_staging_path,
    build_public_storage_path,
    build_staging_path,
    build_storage_path,
    create_exclusive_public_staging_file,
    create_exclusive_staging_file,
    open_public_file_no_follow,
    open_user_file_no_follow,
    public_storage_dir,
    remove_user_storage_dir,
    resolve_document_file_path,
    resolve_public_file_path,
    resolve_user_file_path,
    user_storage_dir,
    validate_safe_filename,
)


def test_document_ingest_reexports_storage_helpers():
    assert document_ingest.UnsafeStoragePathError is UnsafeStoragePathError
    assert document_ingest.user_storage_dir is user_storage_dir
    assert document_ingest.build_storage_path is build_storage_path


def test_user_storage_dir_layout_and_create_flag(isolate_storage):
    user_id = uuid.uuid4()
    directory = user_storage_dir(user_id, create=False)
    assert directory == Path(settings.UPLOAD_DIR) / "users" / str(user_id) / "documents"
    assert not directory.exists()

    created = user_storage_dir(user_id, create=True)
    assert created == directory
    assert created.is_dir()


@pytest.mark.parametrize("bad_id", ["../other", "..", "not-a-uuid", "x/../../y"])
def test_user_storage_dir_rejects_non_uuid(isolate_storage, bad_id):
    with pytest.raises(ValueError):
        user_storage_dir(bad_id)


@pytest.mark.parametrize(
    "bad_filename",
    [
        None,
        "",
        "   ",
        ".",
        "..",
        "../etc/passwd",
        "..\\..\\evil.txt",
        "a.pdf/../../x",
        "/abs/path.txt",
        "C:\\temp\\x.txt",
        "\\\\server\\share\\x.txt",
        "evil\x00.pdf",
        "bad\nname.txt",
        "bad\x7fname.txt",
        "%00evil.pdf",
        "evil.pdf%00.txt",
        "%2e%2e%2fx.txt",
        "..%2f..%2fetc%2fpasswd.txt",
        "%2e%2e%5cx.txt",
        "%252e%252e%252fsecret.txt",
        "%2e%2e",
        "a" * 256 + ".txt",
    ],
)
def test_validate_safe_filename_rejects_unsafe_inputs(bad_filename):
    with pytest.raises(UnsafeStoragePathError):
        validate_safe_filename(bad_filename)


@pytest.mark.parametrize(
    "good_filename",
    [
        "report.pdf",
        "100% summary.pdf",
        "Q1 50%_growth.txt",
        "Annual.Report.2026.pdf",
        "report%20final.pdf",
        "50%off.csv",
    ],
)
def test_validate_safe_filename_allows_legitimate_percent_names(good_filename):
    assert validate_safe_filename(good_filename) == good_filename


def test_build_storage_path_canonical_and_variant(isolate_storage):
    user_id, doc_id = uuid.uuid4(), uuid.uuid4()
    path = Path(build_storage_path(user_id, doc_id, "100% Report.PDF"))
    assert path == Path(settings.UPLOAD_DIR) / "users" / str(user_id) / "documents" / f"{doc_id}.pdf"
    assert path.parent.is_dir()

    variant_hex = "a1b2c3d4e5f60718"
    variant_path = Path(
        build_storage_path(user_id, doc_id, "scan.png", variant=variant_hex, create_dir=False)
    )
    assert variant_path.name == f"{doc_id}_{variant_hex}.png"


@pytest.mark.parametrize("bad_variant", ["../x", "SHORT", "zzzzzzzzzzzzzzzz", "a" * 65])
def test_build_storage_path_rejects_invalid_variant(isolate_storage, bad_variant):
    with pytest.raises(UnsafeStoragePathError):
        build_storage_path(uuid.uuid4(), uuid.uuid4(), "doc.pdf", variant=bad_variant)


@pytest.mark.parametrize("bad_ext_name", ["file.pdf!", "file.toolongext123", "file.a-b"])
def test_build_storage_path_rejects_invalid_extension(isolate_storage, bad_ext_name):
    with pytest.raises(UnsafeStoragePathError):
        build_storage_path(uuid.uuid4(), uuid.uuid4(), bad_ext_name)


@pytest.mark.parametrize("purpose", ["upload", "replace", "publish", "delete"])
def test_build_staging_path_stays_inside_owner_namespace(isolate_storage, purpose):
    user_id, doc_id = uuid.uuid4(), uuid.uuid4()
    staging = build_staging_path(user_id, doc_id, "100% summary.pdf", purpose=purpose)
    owner_dir = user_storage_dir(user_id).resolve()
    assert staging.resolve().parent == owner_dir
    if purpose == "delete":
        assert staging.name.endswith(".deleting")
    else:
        assert staging.name.startswith(f".{purpose}.{doc_id}.")
        assert staging.name.endswith(".pdf.tmp")


def test_build_staging_path_delete_rejects_foreign_existing_path(isolate_storage):
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    doc_b = uuid.uuid4()
    foreign_path = build_storage_path(user_b, doc_b, "secret.pdf")
    with pytest.raises(UnsafeStoragePathError):
        build_staging_path(user_a, doc_b, purpose="delete", existing_path=foreign_path)


def test_build_staging_path_rejects_invalid_purpose(isolate_storage):
    with pytest.raises(UnsafeStoragePathError):
        build_staging_path(uuid.uuid4(), uuid.uuid4(), "a.pdf", purpose="invalid")  # type: ignore[arg-type]


def test_resolve_user_file_path_accepts_owner_file_and_fails_closed(isolate_storage):
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    doc_a, doc_b = uuid.uuid4(), uuid.uuid4()

    path_a = Path(build_storage_path(user_a, doc_a, "notes.txt"))
    path_a.write_text("alpha", encoding="utf-8")

    path_b = Path(build_storage_path(user_b, doc_b, "secret.txt"))
    path_b.write_text("beta", encoding="utf-8")

    resolved_a = resolve_user_file_path(user_a, path_a, must_exist=True)
    assert resolved_a == path_a.resolve()

    # Cross-user access must fail closed.
    with pytest.raises(UnsafeStoragePathError):
        resolve_user_file_path(user_a, path_b, must_exist=True)

    # Outside UPLOAD_DIR must fail closed.
    with pytest.raises(UnsafeStoragePathError):
        resolve_user_file_path(user_a, "/etc/passwd", must_exist=False)

    # Directory itself must fail closed.
    with pytest.raises(UnsafeStoragePathError):
        resolve_user_file_path(user_a, user_storage_dir(user_a), must_exist=False)

    # Missing/empty/NUL must fail closed.
    for bad in (None, "", "   ", f"{path_a}\x00.txt"):
        with pytest.raises(UnsafeStoragePathError):
            resolve_user_file_path(user_a, bad, must_exist=False)

    # Non-existent file inside owner namespace raises FileNotFoundError when must_exist=True.
    missing = user_storage_dir(user_a) / f"{uuid.uuid4()}.txt"
    with pytest.raises(FileNotFoundError):
        resolve_user_file_path(user_a, missing, must_exist=True)


def test_symlink_escapes_are_rejected(isolate_storage):
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    doc_b = uuid.uuid4()

    dir_a = user_storage_dir(user_a, create=True)
    path_b = Path(build_storage_path(user_b, doc_b, "secret.txt"))
    path_b.write_text("secret", encoding="utf-8")

    # Symlink file inside User A's folder pointing to User B's file.
    symlink_file = dir_a / f"{uuid.uuid4()}.txt"
    os.symlink(path_b, symlink_file)

    with pytest.raises(UnsafeStoragePathError):
        resolve_user_file_path(user_a, symlink_file, must_exist=True)

    with pytest.raises(UnsafeStoragePathError):
        open_user_file_no_follow(user_a, symlink_file)

    # Symlinked documents directory pointing to User B's directory.
    user_c = uuid.uuid4()
    c_parent = Path(settings.UPLOAD_DIR) / "users" / str(user_c)
    c_parent.mkdir(parents=True, exist_ok=True)
    os.symlink(user_storage_dir(user_b, create=True), c_parent / "documents")

    with pytest.raises(UnsafeStoragePathError):
        user_storage_dir(user_c)


def test_race_resistant_helpers_open_and_create(isolate_storage):
    user_id, doc_id = uuid.uuid4(), uuid.uuid4()
    staging_path, handle = create_exclusive_staging_file(user_id, doc_id, "data.txt", purpose="upload")
    try:
        handle.write(b"hello world")
    finally:
        handle.close()

    assert staging_path.is_file()
    with open_user_file_no_follow(user_id, staging_path) as reader:
        assert reader.read() == b"hello world"


def test_public_storage_dir_layout_and_create_flag(isolate_storage):
    expected = (Path(isolate_storage) / "public" / "documents").resolve()
    directory = public_storage_dir(create=False)
    assert directory.resolve() == expected
    assert not directory.exists()

    created = public_storage_dir(create=True)
    assert created.resolve() == expected
    assert created.is_dir()


def test_build_public_storage_path_canonical_and_variant(isolate_storage):
    doc_id = uuid.uuid4()
    path = Path(build_public_storage_path(doc_id, "Shared Report.PDF"))
    assert path.parent.resolve() == public_storage_dir().resolve()
    assert path.name == f"{doc_id}.pdf"

    variant = uuid.uuid4().hex
    variant_path = Path(
        build_public_storage_path(doc_id, "Shared Report.PDF", variant=variant)
    )
    assert variant_path.parent.resolve() == public_storage_dir().resolve()
    assert variant_path.name == f"{doc_id}_{variant}.pdf"

    staging_path, handle = create_exclusive_public_staging_file(
        doc_id, "shared.txt", purpose="publish"
    )
    try:
        handle.write(b"public bytes")
    finally:
        handle.close()
    assert staging_path.parent.resolve() == public_storage_dir().resolve()
    with open_public_file_no_follow(staging_path) as reader:
        assert reader.read() == b"public bytes"


def test_public_storage_blocks_path_traversal_and_symlinks(isolate_storage):
    doc_id = uuid.uuid4()
    user_id = uuid.uuid4()
    pub_dir = public_storage_dir(create=True)

    # Traversal and encoded traversal filenames are rejected.
    for bad_name in (
        "../etc/passwd",
        "%2e%2e%2fsecret.txt",
        "%252e%252e%252fsecret.txt",
        "/abs/path.txt",
        "evil\x00.pdf",
    ):
        with pytest.raises(UnsafeStoragePathError):
            build_public_storage_path(doc_id, bad_name)

    # User-private file path must not resolve as a public file.
    private_path = Path(build_storage_path(user_id, uuid.uuid4(), "private.txt"))
    private_path.write_text("private secret", encoding="utf-8")
    with pytest.raises(UnsafeStoragePathError):
        resolve_public_file_path(private_path, must_exist=False)
    with pytest.raises(UnsafeStoragePathError):
        open_public_file_no_follow(private_path)
    with pytest.raises(UnsafeStoragePathError):
        build_public_staging_path(
            doc_id, purpose="delete", existing_path=private_path
        )

    # Traversal and NUL paths are rejected by resolve_public_file_path.
    for bad_path in (
        str(pub_dir / ".." / "users" / str(user_id) / "documents" / private_path.name),
        "/etc/passwd",
        f"{pub_dir / 'ok.txt'}\x00.txt",
        "",
        None,
    ):
        with pytest.raises(UnsafeStoragePathError):
            resolve_public_file_path(bad_path, must_exist=False)

    # Symlink inside public/documents pointing to a private user file is rejected.
    symlink_file = pub_dir / f"{uuid.uuid4()}.txt"
    os.symlink(private_path, symlink_file)
    with pytest.raises(UnsafeStoragePathError):
        resolve_public_file_path(symlink_file, must_exist=True)
    with pytest.raises(UnsafeStoragePathError):
        open_public_file_no_follow(symlink_file)

    # Symlinked public/documents directory is rejected.
    alt_root = Path(isolate_storage) / "alt_root"
    (alt_root / "public").mkdir(parents=True)
    os.symlink(user_storage_dir(user_id, create=True), alt_root / "public" / "documents")
    with pytest.raises(UnsafeStoragePathError):
        public_storage_dir(base_dir=alt_root)


def test_document_storage_dispatch_routes_by_visibility(isolate_storage):
    user_id, doc_id = uuid.uuid4(), uuid.uuid4()
    priv = Path(
        build_document_storage_path(user_id, doc_id, "a.txt", visibility="private")
    )
    pub = Path(
        build_document_storage_path(user_id, doc_id, "a.txt", visibility="public")
    )
    assert priv.parent.resolve() == user_storage_dir(user_id).resolve()
    assert pub.parent.resolve() == public_storage_dir().resolve()
    assert resolve_document_file_path(user_id, priv, visibility="private") == priv.resolve()
    assert resolve_document_file_path(user_id, pub, visibility="public") == pub.resolve()
    with pytest.raises(UnsafeStoragePathError):
        resolve_document_file_path(user_id, priv, visibility="public")
    with pytest.raises(UnsafeStoragePathError):
        resolve_document_file_path(user_id, pub, visibility="private")
    with pytest.raises(UnsafeStoragePathError):
        build_document_storage_path(user_id, doc_id, "a.txt", visibility="invalid")  # type: ignore[arg-type]


def test_remove_user_storage_dir_removes_only_target_user_and_images(isolate_storage, tmp_path, monkeypatch):
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    doc_a, doc_b, doc_pub = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    # User A private document + extracted images
    file_a = Path(build_storage_path(user_a, doc_a, "private_a.pdf"))
    file_a.write_bytes(b"user-a-pdf")
    img_dir_a = user_storage_dir(user_a) / "images" / str(doc_a)
    img_dir_a.mkdir(parents=True, exist_ok=True)
    (img_dir_a / "0.png").write_bytes(b"img-a")

    # User B private document + extracted images
    file_b = Path(build_storage_path(user_b, doc_b, "private_b.pdf"))
    file_b.write_bytes(b"user-b-pdf")
    img_dir_b = user_storage_dir(user_b) / "images" / str(doc_b)
    img_dir_b.mkdir(parents=True, exist_ok=True)
    (img_dir_b / "0.png").write_bytes(b"img-b")

    # Public document + extracted images
    file_pub = Path(build_public_storage_path(doc_pub, "shared.pdf"))
    file_pub.write_bytes(b"public-pdf")
    img_dir_pub = public_storage_dir() / "images" / str(doc_pub)
    img_dir_pub.mkdir(parents=True, exist_ok=True)
    (img_dir_pub / "0.png").write_bytes(b"img-pub")

    # Quarantine evidence for User A is preserved for security forensics
    q_root = tmp_path / "quarantine"
    monkeypatch.setattr(settings, "CLAMAV_QUARANTINE_DIR", str(q_root))
    q_file_a = q_root / str(user_a) / str(doc_a)
    q_file_a.parent.mkdir(parents=True, exist_ok=True)
    q_file_a.write_bytes(b"quarantined-malware")

    assert remove_user_storage_dir(user_a) is True

    # User A's canonical namespace (<UPLOAD_DIR>/users/<user_a>/) is completely gone
    assert not (Path(isolate_storage) / "users" / str(user_a)).exists()
    # User B, public storage, and quarantine evidence remain untouched
    assert file_b.read_bytes() == b"user-b-pdf"
    assert (img_dir_b / "0.png").read_bytes() == b"img-b"
    assert file_pub.read_bytes() == b"public-pdf"
    assert (img_dir_pub / "0.png").read_bytes() == b"img-pub"
    assert q_file_a.read_bytes() == b"quarantined-malware"

    # Idempotent when already removed / missing
    assert remove_user_storage_dir(user_a) is False


def test_remove_user_storage_dir_handles_legacy_layout_safely(isolate_storage):
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    legacy_a = Path(isolate_storage) / str(user_a)
    legacy_b = Path(isolate_storage) / str(user_b)
    legacy_a.mkdir(parents=True)
    legacy_b.mkdir(parents=True)
    (legacy_a / "old.txt").write_text("legacy-a", encoding="utf-8")
    (legacy_b / "old.txt").write_text("legacy-b", encoding="utf-8")

    # remove_legacy=False leaves legacy folder intact
    assert remove_user_storage_dir(user_a, remove_legacy=False) is False
    assert (legacy_a / "old.txt").exists()

    # remove_legacy=True removes only User A's legacy folder
    assert remove_user_storage_dir(user_a, remove_legacy=True) is True
    assert not legacy_a.exists()
    assert (legacy_b / "old.txt").read_text(encoding="utf-8") == "legacy-b"


@pytest.mark.parametrize("bad_id", [None, "", "   ", "../other", "..", "not-a-uuid", "users/../../etc"])
def test_remove_user_storage_dir_rejects_invalid_user_id(isolate_storage, bad_id):
    with pytest.raises(UnsafeStoragePathError):
        remove_user_storage_dir(bad_id)  # type: ignore[arg-type]


def test_remove_user_storage_dir_blocks_symlink_escapes(isolate_storage, tmp_path):
    user_a, user_b = uuid.uuid4(), uuid.uuid4()
    file_b = Path(build_storage_path(user_b, uuid.uuid4(), "secret.txt"))
    file_b.write_text("user-b-secret", encoding="utf-8")

    outside_dir = tmp_path / "outside_victim"
    outside_dir.mkdir()
    outside_file = outside_dir / "keep.txt"
    outside_file.write_text("must-survive", encoding="utf-8")

    # Case 1: Symlinked <UPLOAD_DIR>/users/<user_a> pointing to User B's namespace
    users_root = Path(isolate_storage) / "users"
    users_root.mkdir(parents=True, exist_ok=True)
    os.symlink(users_root / str(user_b), users_root / str(user_a))
    with pytest.raises(UnsafeStoragePathError):
        remove_user_storage_dir(user_a)
    assert file_b.read_text(encoding="utf-8") == "user-b-secret"
    (users_root / str(user_a)).unlink()

    # Case 2: Symlinked <UPLOAD_DIR>/users/<user_a>/documents pointing to outside_dir
    dir_a_root = users_root / str(user_a)
    dir_a_root.mkdir(parents=True)
    os.symlink(outside_dir, dir_a_root / "documents")
    # safe_rmtree_fd unlinks the symlink itself without recursing into outside_dir
    assert remove_user_storage_dir(user_a) is True
    assert not dir_a_root.exists()
    assert outside_file.read_text(encoding="utf-8") == "must-survive"

    # Case 3: Symlinked file inside User A's documents pointing to User B's secret
    dir_a_docs = user_storage_dir(user_a, create=True)
    os.symlink(file_b, dir_a_docs / "leak.txt")
    assert remove_user_storage_dir(user_a) is True
    assert not dir_a_root.exists()
    assert file_b.read_text(encoding="utf-8") == "user-b-secret"

    # Case 4: Symlinked <UPLOAD_DIR>/users parent directory pointing outside UPLOAD_DIR
    outside_users = tmp_path / "outside_users"
    outside_user_a = outside_users / str(user_a)
    outside_user_a.mkdir(parents=True)
    outside_user_file = outside_user_a / "keep_parent.txt"
    outside_user_file.write_text("must-survive-parent-symlink", encoding="utf-8")

    alt_base = tmp_path / "alt_upload_base"
    alt_base.mkdir()
    os.symlink(outside_users, alt_base / "users")
    with pytest.raises(UnsafeStoragePathError):
        remove_user_storage_dir(user_a, base_dir=alt_base)
    assert outside_user_file.read_text(encoding="utf-8") == "must-survive-parent-symlink"
