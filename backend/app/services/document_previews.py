"""Storage of safe preview copies (FR-091 / AL-376).

A preview copy is built inside the parser sandbox (see document_parser.build_preview) and
written here only after the original passed the malware scan and the sandbox parse. Each
document has at most one preview: ``<owner or public storage>/previews/<document id>.<ext>``.

The preview, never the original, is what the document viewer serves (AL-386).
"""
from __future__ import annotations

import os
import secrets
import uuid
from pathlib import Path
from typing import BinaryIO

from backend.app.services.document_parser import SafePreview
from backend.app.services.storage_paths import (
    StorageVisibility,
    UnsafeStoragePathError,
    _assert_contained,
    _check_no_symlinks,
    _open_resolved_no_follow,
    _resolve_file_path_in_dir,
    document_storage_dir,
)

PREVIEW_DIRNAME = "previews"
PREVIEW_EXTENSIONS = ("pdf", "png", "jpg", "txt")


def preview_folder(
    user_id: uuid.UUID | str,
    *,
    visibility: StorageVisibility = "private",
    create: bool = False,
) -> Path:
    owner_id = uuid.UUID(str(user_id))
    base = document_storage_dir(owner_id, visibility=visibility, create=create)
    _check_no_symlinks(base, (PREVIEW_DIRNAME,))
    folder = base / PREVIEW_DIRNAME
    _assert_contained(folder, base)
    if create:
        os.makedirs(folder, exist_ok=True)
    return folder


def preview_file_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    ext: str,
    *,
    visibility: StorageVisibility = "private",
) -> Path:
    if ext not in PREVIEW_EXTENSIONS:
        raise UnsafeStoragePathError("Unsupported preview type.")
    doc_id = uuid.UUID(str(document_id))
    folder = preview_folder(user_id, visibility=visibility)
    leaf = f"{doc_id}.{ext}"
    _check_no_symlinks(folder, (leaf,))
    target = folder / leaf
    _assert_contained(target, folder)
    return target


def remove_preview_files(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    *,
    visibility: StorageVisibility = "private",
) -> int:
    """Delete every preview copy of a document; returns how many files were removed."""
    removed = 0
    for ext in PREVIEW_EXTENSIONS:
        target = preview_file_path(user_id, document_id, ext, visibility=visibility)
        try:
            target.unlink()
            removed += 1
        except FileNotFoundError:
            pass
    return removed


def write_preview(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    preview: SafePreview,
    *,
    visibility: StorageVisibility = "private",
) -> str:
    """Store a preview copy atomically (temp file + rename) and return its path.

    Older previews of the document (possibly another type, after a replace) are removed first.
    """
    doc_id = uuid.UUID(str(document_id))
    remove_preview_files(user_id, doc_id, visibility=visibility)
    folder = preview_folder(user_id, visibility=visibility, create=True)
    target = preview_file_path(user_id, doc_id, preview.ext, visibility=visibility)
    temp = folder / f".{doc_id}.{secrets.token_hex(8)}.tmp"
    flags = (
        os.O_WRONLY | os.O_CREAT | os.O_EXCL
        | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    )
    fd = os.open(temp, flags, 0o640)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(preview.data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, target)
    except BaseException:
        try:
            temp.unlink()
        except FileNotFoundError:
            pass
        raise
    return str(target)


def resolve_preview_path(
    user_id: uuid.UUID | str,
    stored_path: str | Path | None,
    *,
    visibility: StorageVisibility = "private",
    must_exist: bool = True,
) -> Path:
    """Resolve a stored preview path and fail closed if it leaves the previews folder."""
    folder = preview_folder(user_id, visibility=visibility)
    return _resolve_file_path_in_dir(folder, stored_path, must_exist=must_exist)


def open_preview_no_follow(
    user_id: uuid.UUID | str,
    stored_path: str | Path | None,
    *,
    visibility: StorageVisibility = "private",
) -> BinaryIO:
    """Open a stored preview for reading without following symlinks (for AL-386)."""
    return _open_resolved_no_follow(
        resolve_preview_path(user_id, stored_path, visibility=visibility, must_exist=True)
    )
