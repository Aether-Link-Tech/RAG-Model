"""Centralized, fail-closed per-user storage path builder and validator (AL-253)."""

from __future__ import annotations

import errno
import os
import re
import stat
import uuid
from pathlib import Path
from typing import BinaryIO, Literal
from urllib.parse import unquote

from backend.app.core.config import settings

_SAFE_EXTENSION_RE = re.compile(r"^\.[a-z0-9]{1,10}$")
_SAFE_VARIANT_RE = re.compile(r"^[a-f0-9]{16,64}$")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_MAX_FILENAME_LEN = 255
_UNQUOTE_PASSES = 3
_STAGING_PURPOSES = frozenset({"upload", "replace", "publish", "delete"})
StorageVisibility = Literal["private", "public"]


def _validate_visibility(visibility: str) -> StorageVisibility:
    if visibility not in ("private", "public"):
        raise UnsafeStoragePathError(f"Unsupported storage visibility: {visibility!r}")
    return visibility  # type: ignore[return-value]


class UnsafeStoragePathError(ValueError):
    """A storage path would leave the owner's namespace or is otherwise unsafe."""


def _check_no_symlinks(root: Path, relative_parts: tuple[str, ...]) -> None:
    """Reject symlinks at ``root`` or any descendant component in ``relative_parts``.

    Ancestors above ``root`` (such as ``/var`` -> ``/private/var`` on macOS) are
    intentionally not checked so system temp directories work normally.
    """
    if root.is_symlink():
        raise UnsafeStoragePathError("Storage root must not be a symlink.")
    current = root
    for part in relative_parts:
        current = current / part
        if current.is_symlink():
            raise UnsafeStoragePathError("Symlinks are not permitted inside user storage.")


def _assert_contained(target: Path, directory: Path) -> Path:
    """Resolve ``target`` and verify it stays strictly inside ``directory``."""
    resolved_dir = directory.resolve()
    resolved_target = target.resolve()
    if resolved_target == resolved_dir or not resolved_target.is_relative_to(resolved_dir):
        raise UnsafeStoragePathError("Storage path escapes the user namespace.")
    return resolved_target


def validate_safe_filename(filename: str | None) -> str:
    """Validate that a client-supplied filename cannot trigger path traversal.

    Rejects empty names, NUL bytes, ASCII control characters, path separators,
    ``..`` traversal segments, Windows drive/UNC prefixes, and URL-encoded or
    double-encoded equivalents, while allowing ordinary percent characters such
    as ``"100% summary.pdf"``.
    """
    if not isinstance(filename, str) or not filename or not filename.strip():
        raise UnsafeStoragePathError("Filename must be a non-empty string.")
    if len(filename) > _MAX_FILENAME_LEN:
        raise UnsafeStoragePathError("Filename exceeds maximum allowed length.")

    candidate = filename
    for _ in range(_UNQUOTE_PASSES + 1):
        if "\x00" in candidate or any(ord(ch) < 32 or ord(ch) == 127 for ch in candidate):
            raise UnsafeStoragePathError("Filename contains illegal control characters.")
        if "/" in candidate or "\\" in candidate:
            raise UnsafeStoragePathError("Filename must not contain path separators.")
        if candidate in {".", ".."} or ".." in candidate:
            raise UnsafeStoragePathError("Filename must not contain traversal sequences.")
        if _WINDOWS_DRIVE_RE.match(candidate):
            raise UnsafeStoragePathError("Filename must not contain a drive prefix.")

        decoded = unquote(candidate)
        if decoded == candidate:
            break
        candidate = decoded

    return filename


def user_storage_dir(
    user_id: uuid.UUID | str,
    *,
    base_dir: str | Path | None = None,
    create: bool = False,
) -> Path:
    """Return ``<UPLOAD_DIR>/users/<user_id>/documents`` with symlink checks."""
    owner_id = uuid.UUID(str(user_id))
    root = Path(base_dir) if base_dir is not None else Path(settings.UPLOAD_DIR)
    rel_parts = ("users", str(owner_id), "documents")
    _check_no_symlinks(root, rel_parts)

    directory = root.joinpath(*rel_parts)
    expected_resolved = root.resolve().joinpath(*rel_parts)
    if directory.resolve() != expected_resolved:
        raise UnsafeStoragePathError("User storage directory escapes upload root.")

    if create:
        os.makedirs(directory, exist_ok=True)
    return directory


def public_storage_dir(
    *,
    base_dir: str | Path | None = None,
    create: bool = False,
) -> Path:
    """Return ``<UPLOAD_DIR>/public/documents`` with symlink checks."""
    root = Path(base_dir) if base_dir is not None else Path(settings.UPLOAD_DIR)
    rel_parts = ("public", "documents")
    _check_no_symlinks(root, rel_parts)

    directory = root.joinpath(*rel_parts)
    expected_resolved = root.resolve().joinpath(*rel_parts)
    if directory.resolve() != expected_resolved:
        raise UnsafeStoragePathError("Public storage directory escapes upload root.")

    if create:
        os.makedirs(directory, exist_ok=True)
    return directory


def document_storage_dir(
    user_id: uuid.UUID | str,
    *,
    visibility: StorageVisibility = "private",
    base_dir: str | Path | None = None,
    create: bool = False,
) -> Path:
    """Return the storage directory for a private or public document."""
    vis = _validate_visibility(visibility)
    if vis == "public":
        return public_storage_dir(base_dir=base_dir, create=create)
    return user_storage_dir(user_id, base_dir=base_dir, create=create)


def _build_file_path_in_dir(
    directory: Path,
    document_id: uuid.UUID | str,
    filename: str,
    *,
    variant: str | None = None,
    create_dir: bool = True,
) -> str:
    doc_id = uuid.UUID(str(document_id))
    safe_name = validate_safe_filename(filename)

    extension = Path(safe_name).suffix.lower()
    if extension and not _SAFE_EXTENSION_RE.match(extension):
        raise UnsafeStoragePathError("Unsupported file extension.")

    if variant is not None:
        if not isinstance(variant, str) or not _SAFE_VARIANT_RE.match(variant):
            raise UnsafeStoragePathError("Invalid storage path variant.")
        leaf = f"{doc_id}_{variant}{extension}"
    else:
        leaf = f"{doc_id}{extension}"

    _check_no_symlinks(directory, (leaf,))
    target = directory / leaf
    _assert_contained(target, directory)

    if create_dir:
        os.makedirs(directory, exist_ok=True)
    return str(target)


def build_storage_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str,
    *,
    variant: str | None = None,
    create_dir: bool = True,
) -> str:
    """Return ``<UPLOAD_DIR>/users/<user_id>/documents/<document_id>[_<variant>][<.ext>]``.

    Validates the owner and document UUIDs, sanitizes the filename and its
    extension, rejects symlinks, and verifies canonical containment inside the
    owner's directory.
    """
    owner_id = uuid.UUID(str(user_id))
    directory = user_storage_dir(owner_id, create=False)
    return _build_file_path_in_dir(
        directory, document_id, filename, variant=variant, create_dir=create_dir
    )


def build_public_storage_path(
    document_id: uuid.UUID | str,
    filename: str,
    *,
    variant: str | None = None,
    create_dir: bool = True,
) -> str:
    """Return ``<UPLOAD_DIR>/public/documents/<document_id>[_<variant>][<.ext>]``."""
    directory = public_storage_dir(create=False)
    return _build_file_path_in_dir(
        directory, document_id, filename, variant=variant, create_dir=create_dir
    )


def build_document_storage_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str,
    *,
    visibility: StorageVisibility = "private",
    variant: str | None = None,
    create_dir: bool = True,
) -> str:
    """Build a canonical storage path in either the owner's or shared public directory."""
    vis = _validate_visibility(visibility)
    if vis == "public":
        return build_public_storage_path(
            document_id, filename, variant=variant, create_dir=create_dir
        )
    return build_storage_path(
        user_id, document_id, filename, variant=variant, create_dir=create_dir
    )


def _build_staging_path_in_dir(
    directory: Path,
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
    create_dir: bool = True,
) -> Path:
    if purpose not in _STAGING_PURPOSES:
        raise UnsafeStoragePathError(f"Unsupported staging purpose: {purpose!r}")

    doc_id = uuid.UUID(str(document_id))
    if purpose == "delete":
        leaf = f"{doc_id}.{uuid.uuid4().hex}.deleting"
    else:
        extension = ""
        if filename:
            safe_name = validate_safe_filename(filename)
            extension = Path(safe_name).suffix.lower()
            if extension and not _SAFE_EXTENSION_RE.match(extension):
                raise UnsafeStoragePathError("Unsupported file extension.")
        leaf = f".{purpose}.{doc_id}.{uuid.uuid4().hex}{extension}.tmp"

    _check_no_symlinks(directory, (leaf,))
    target = directory / leaf
    _assert_contained(target, directory)

    if create_dir:
        os.makedirs(directory, exist_ok=True)
    return target


def build_staging_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
    existing_path: str | Path | None = None,
    create_dir: bool = True,
) -> Path:
    """Generate a unique temporary or deletion-staging path inside ``user_storage_dir``."""
    owner_id = uuid.UUID(str(user_id))
    directory = user_storage_dir(owner_id, create=False)
    if purpose == "delete" and existing_path is not None:
        resolve_user_file_path(owner_id, existing_path, must_exist=False)
    return _build_staging_path_in_dir(
        directory, document_id, filename, purpose=purpose, create_dir=create_dir
    )


def build_public_staging_path(
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
    existing_path: str | Path | None = None,
    create_dir: bool = True,
) -> Path:
    """Generate a unique temporary or deletion-staging path inside ``public_storage_dir``."""
    directory = public_storage_dir(create=False)
    if purpose == "delete" and existing_path is not None:
        resolve_public_file_path(existing_path, must_exist=False)
    return _build_staging_path_in_dir(
        directory, document_id, filename, purpose=purpose, create_dir=create_dir
    )


def build_document_staging_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    visibility: StorageVisibility = "private",
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
    existing_path: str | Path | None = None,
    create_dir: bool = True,
) -> Path:
    """Generate a staging path inside the private owner directory or shared public directory."""
    vis = _validate_visibility(visibility)
    if vis == "public":
        return build_public_staging_path(
            document_id,
            filename,
            purpose=purpose,
            existing_path=existing_path,
            create_dir=create_dir,
        )
    return build_staging_path(
        user_id,
        document_id,
        filename,
        purpose=purpose,
        existing_path=existing_path,
        create_dir=create_dir,
    )


# FR-091 / AL-373: an upload waits in this sub-folder of its documents directory until the
# worker has scanned it (ClamAV) and parsed it (sandbox). Only then is it promoted to the
# permanent path. The file keeps its real extension, so the parser and the image checks work.
STAGING_DIRNAME = "staging"


def build_upload_staging_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str,
    *,
    visibility: StorageVisibility = "private",
    create_dir: bool = True,
) -> str:
    """Return ``<documents dir>/staging/<document_id>[<.ext>]`` (owner's or public directory)."""
    vis = _validate_visibility(visibility)
    if vis == "public":
        base = public_storage_dir(create=False)
    else:
        base = user_storage_dir(uuid.UUID(str(user_id)), create=False)
    _check_no_symlinks(base, (STAGING_DIRNAME,))
    return _build_file_path_in_dir(
        base / STAGING_DIRNAME, document_id, filename, create_dir=create_dir
    )


def is_staged_path(stored_path: str | Path | None) -> bool:
    """True when ``stored_path`` is an upload that has not been verified and promoted yet."""
    if not stored_path:
        return False
    return Path(str(stored_path)).parent.name == STAGING_DIRNAME


def promote_staged_file(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    staged_path: str | Path,
    filename: str,
    *,
    visibility: StorageVisibility = "private",
) -> str:
    """Move a verified upload from staging to its permanent path and return that path."""
    if not is_staged_path(staged_path):
        raise UnsafeStoragePathError("Only a staged upload can be promoted.")
    source = resolve_document_file_path(
        user_id, staged_path, visibility=visibility, must_exist=True
    )
    target = build_document_storage_path(user_id, document_id, filename, visibility=visibility)
    os.replace(source, target)
    return target


def _resolve_file_path_in_dir(
    directory: Path,
    stored_path: str | Path | None,
    *,
    must_exist: bool = False,
) -> Path:
    if stored_path is None:
        raise UnsafeStoragePathError("Storage path is missing.")
    raw = str(stored_path)
    if not raw or not raw.strip() or "\x00" in raw:
        raise UnsafeStoragePathError("Invalid storage path.")

    resolved_dir = directory.resolve()

    candidate = Path(raw)
    if candidate.is_symlink():
        raise UnsafeStoragePathError("Symlinks are not permitted in user storage.")

    # Check intermediate components if the candidate is lexically under directory or resolved_dir.
    for base in (directory, resolved_dir):
        if candidate.is_relative_to(base):
            rel = candidate.relative_to(base)
            if rel.parts:
                _check_no_symlinks(base, rel.parts)
            break

    resolved_target = _assert_contained(candidate, directory)
    if resolved_target.is_symlink():
        raise UnsafeStoragePathError("Symlinks are not permitted in user storage.")

    if must_exist and not resolved_target.is_file():
        raise FileNotFoundError(f"Storage file not found: {resolved_target.name}")

    return resolved_target


def resolve_user_file_path(
    user_id: uuid.UUID | str,
    stored_path: str | Path | None,
    *,
    base_dir: str | Path | None = None,
    must_exist: bool = False,
) -> Path:
    """Resolve ``stored_path`` and fail closed if it leaves ``user_storage_dir(user_id)``."""
    owner_id = uuid.UUID(str(user_id))
    directory = user_storage_dir(owner_id, base_dir=base_dir, create=False)
    return _resolve_file_path_in_dir(directory, stored_path, must_exist=must_exist)


def resolve_public_file_path(
    stored_path: str | Path | None,
    *,
    base_dir: str | Path | None = None,
    must_exist: bool = False,
) -> Path:
    """Resolve ``stored_path`` and fail closed if it leaves ``public_storage_dir()``."""
    directory = public_storage_dir(base_dir=base_dir, create=False)
    return _resolve_file_path_in_dir(directory, stored_path, must_exist=must_exist)


def resolve_document_file_path(
    user_id: uuid.UUID | str,
    stored_path: str | Path | None,
    *,
    visibility: StorageVisibility = "private",
    base_dir: str | Path | None = None,
    must_exist: bool = False,
) -> Path:
    """Resolve ``stored_path`` inside either ``user_storage_dir`` or ``public_storage_dir``."""
    vis = _validate_visibility(visibility)
    if vis == "public":
        return resolve_public_file_path(stored_path, base_dir=base_dir, must_exist=must_exist)
    return resolve_user_file_path(
        user_id, stored_path, base_dir=base_dir, must_exist=must_exist
    )


def _open_resolved_no_follow(resolved: Path) -> BinaryIO:
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(resolved, flags)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise UnsafeStoragePathError("Target is not a regular file.")
        return os.fdopen(fd, "rb")
    except Exception:
        os.close(fd)
        raise


def open_user_file_no_follow(
    user_id: uuid.UUID | str,
    stored_path: str | Path | None,
) -> BinaryIO:
    """Open a user's stored file for reading with ``O_NOFOLLOW`` where supported."""
    resolved = resolve_user_file_path(user_id, stored_path, must_exist=True)
    return _open_resolved_no_follow(resolved)


def open_public_file_no_follow(stored_path: str | Path | None) -> BinaryIO:
    """Open a shared public document file for reading with ``O_NOFOLLOW`` where supported."""
    resolved = resolve_public_file_path(stored_path, must_exist=True)
    return _open_resolved_no_follow(resolved)


def open_document_file_no_follow(
    user_id: uuid.UUID | str,
    stored_path: str | Path | None,
    *,
    visibility: StorageVisibility = "private",
) -> BinaryIO:
    """Open a private or public document file for reading with ``O_NOFOLLOW``."""
    resolved = resolve_document_file_path(
        user_id, stored_path, visibility=visibility, must_exist=True
    )
    return _open_resolved_no_follow(resolved)


def _open_exclusive_staging(staging_path: Path) -> tuple[Path, BinaryIO]:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(staging_path, flags, 0o600)
    try:
        return staging_path, os.fdopen(fd, "wb")
    except Exception:
        os.close(fd)
        raise


def create_exclusive_staging_file(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
) -> tuple[Path, BinaryIO]:
    """Create a new staging file exclusively (``O_CREAT | O_EXCL | O_NOFOLLOW``)."""
    staging_path = build_staging_path(
        user_id,
        document_id,
        filename,
        purpose=purpose,
        create_dir=True,
    )
    return _open_exclusive_staging(staging_path)


def create_exclusive_public_staging_file(
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
) -> tuple[Path, BinaryIO]:
    """Create a new staging file exclusively inside ``public_storage_dir``."""
    staging_path = build_public_staging_path(
        document_id,
        filename,
        purpose=purpose,
        create_dir=True,
    )
    return _open_exclusive_staging(staging_path)


def create_exclusive_document_staging_file(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    filename: str = "",
    *,
    visibility: StorageVisibility = "private",
    purpose: Literal["upload", "replace", "publish", "delete"] = "upload",
) -> tuple[Path, BinaryIO]:
    """Create a new exclusive staging file in the private or public storage directory."""
    vis = _validate_visibility(visibility)
    if vis == "public":
        return create_exclusive_public_staging_file(
            document_id, filename, purpose=purpose
        )
    return create_exclusive_staging_file(
        user_id, document_id, filename, purpose=purpose
    )



def build_quarantine_path(
    user_id: uuid.UUID | str,
    document_id: uuid.UUID | str,
    *,
    create_dir: bool = True,
) -> Path:
    """Return ``<CLAMAV_QUARANTINE_DIR>/<user_id>/<document_id>`` with symlink checks."""
    owner_id = uuid.UUID(str(user_id))
    doc_id = uuid.UUID(str(document_id))
    q_root = Path(settings.CLAMAV_QUARANTINE_DIR)
    _check_no_symlinks(q_root, (str(owner_id), str(doc_id)))

    q_dir = q_root / str(owner_id)
    target = q_dir / str(doc_id)
    _assert_contained(target, q_dir)
    if q_dir.resolve() != q_root.resolve() / str(owner_id):
        raise UnsafeStoragePathError("Quarantine directory escapes quarantine root.")

    if create_dir:
        os.makedirs(q_dir, exist_ok=True)
    return target


def safe_rmtree_fd(dir_fd: int) -> None:
    """Recursively clear a directory via an already-opened ``O_NOFOLLOW`` descriptor."""
    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    with os.scandir(dir_fd) as entries:
        for entry in entries:
            if entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                os.unlink(entry.name, dir_fd=dir_fd)
            else:
                sub_fd = os.open(entry.name, dir_flags, dir_fd=dir_fd)
                try:
                    safe_rmtree_fd(sub_fd)
                finally:
                    os.close(sub_fd)
                os.rmdir(entry.name, dir_fd=dir_fd)


def safe_remove_dir(
    folder: Path,
    *,
    symlink_error_msg: str = "Target directory must not be a symlink.",
) -> bool:
    """Safely remove ``folder`` and its contents without following symlinks.

    Returns True if the directory existed and was removed, False if it did not exist.
    Raises ``UnsafeStoragePathError`` if ``folder`` or its parent is a symlink or not a directory.
    """
    dir_flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        dir_fd = os.open(folder, dir_flags)
    except FileNotFoundError:
        return False
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.ENOTDIR):
            raise UnsafeStoragePathError(symlink_error_msg) from exc
        raise

    try:
        safe_rmtree_fd(dir_fd)
    finally:
        os.close(dir_fd)

    try:
        parent_fd = os.open(folder.parent, dir_flags)
    except OSError as exc:
        if exc.errno in (errno.ELOOP, errno.ENOTDIR):
            raise UnsafeStoragePathError(symlink_error_msg) from exc
        raise
    try:
        os.rmdir(folder.name, dir_fd=parent_fd)
    except FileNotFoundError:
        pass
    finally:
        os.close(parent_fd)
    return True


def _validate_and_remove_user_namespace_dir(
    root: Path,
    rel_parts: tuple[str, ...],
) -> bool:
    """Validate containment & symlink safety for ``root.joinpath(*rel_parts)``, then remove it."""
    _check_no_symlinks(root, rel_parts)
    target = root.joinpath(*rel_parts)
    expected_resolved = root.resolve().joinpath(*rel_parts)
    if target.resolve() != expected_resolved:
        raise UnsafeStoragePathError("User storage directory escapes upload root.")
    return safe_remove_dir(
        target,
        symlink_error_msg="Symlinks are not permitted inside user storage.",
    )


def remove_user_storage_dir(
    user_id: uuid.UUID | str,
    *,
    base_dir: str | Path | None = None,
    remove_legacy: bool = True,
) -> bool:
    """Remove only ``<UPLOAD_DIR>/users/<user_id>/`` (and optional legacy ``<UPLOAD_DIR>/<user_id>/``).

    Never touches ``<UPLOAD_DIR>/public/`` or any other user's directory.
    Rejects invalid UUIDs, path escapes, and symlinks via ``O_NOFOLLOW`` descriptors.
    Returns True if at least one directory was removed, False if none existed.
    """
    try:
        owner_id = uuid.UUID(str(user_id))
    except (ValueError, TypeError, AttributeError) as exc:
        raise UnsafeStoragePathError("Invalid user ID for storage cleanup.") from exc

    root = Path(base_dir) if base_dir is not None else Path(settings.UPLOAD_DIR)
    if root.is_symlink():
        raise UnsafeStoragePathError("Storage root must not be a symlink.")

    removed = _validate_and_remove_user_namespace_dir(root, ("users", str(owner_id)))
    if remove_legacy:
        removed_legacy = _validate_and_remove_user_namespace_dir(root, (str(owner_id),))
        removed = removed or removed_legacy
    return removed
