"""Thread-safe, atomic JSON persistence for runtime System Settings."""
from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from backend.app.core.config import settings
from backend.app.schemas.system_settings import (
    SearchMode,
    SearchSettingsResponse,
    SearchSettingsUpdate,
)

logger = logging.getLogger(__name__)

_VALID_MODES: frozenset[str] = frozenset({"hybrid", "semantic", "keyword"})
_TOP_K_CEILING = 50

_lock = threading.Lock()
# Cache key: (resolved_path_str, mtime_ns, size) -> parsed persisted dict
_cache_key: tuple[str, int, int] | None = None
_cache_data: dict[str, Any] | None = None


def _settings_path() -> Path:
    env_path = (os.getenv("SYSTEM_SETTINGS_PATH") or "").strip()
    if env_path:
        return Path(env_path)
    return Path(settings.UPLOAD_DIR) / "system_settings.json"


def _defaults() -> SearchSettingsResponse:
    max_top_k = max(1, min(int(settings.RETRIEVAL_MAX_TOP_K), _TOP_K_CEILING))
    default_top_k = max(1, min(int(settings.RETRIEVAL_DEFAULT_TOP_K), max_top_k))
    min_similarity = min(1.0, max(0.0, float(settings.RETRIEVAL_MIN_SIMILARITY)))
    min_keyword_relevance = min(1.0, max(0.0, float(settings.RETRIEVAL_MIN_KEYWORD_RELEVANCE)))
    return SearchSettingsResponse(
        search_mode="hybrid",
        min_similarity=min_similarity,
        min_keyword_relevance=min_keyword_relevance,
        default_top_k=default_top_k,
        max_top_k=max_top_k,
        embedding_model=settings.EMBEDDING_MODEL,
        embedding_model_version=settings.EMBEDDING_MODEL_VERSION,
        distance_metric="cosine",
        updated_at=None,
        updated_by=None,
        is_default=True,
    )


def _merge_persisted(data: dict[str, Any], defaults: SearchSettingsResponse) -> SearchSettingsResponse:
    mode_raw = data.get("search_mode", defaults.search_mode)
    search_mode: SearchMode = mode_raw if mode_raw in _VALID_MODES else defaults.search_mode

    min_sim = data.get("min_similarity", defaults.min_similarity)
    min_kw = data.get("min_keyword_relevance", defaults.min_keyword_relevance)
    top_k = data.get("default_top_k", defaults.default_top_k)

    clamped_top_k = max(1, min(int(top_k), defaults.max_top_k))
    return SearchSettingsResponse(
        search_mode=search_mode,
        min_similarity=min(1.0, max(0.0, float(min_sim))),
        min_keyword_relevance=min(1.0, max(0.0, float(min_kw))),
        default_top_k=clamped_top_k,
        max_top_k=defaults.max_top_k,
        embedding_model=defaults.embedding_model,
        embedding_model_version=defaults.embedding_model_version,
        distance_metric="cosine",
        updated_at=data.get("updated_at") if isinstance(data.get("updated_at"), str) else None,
        updated_by=data.get("updated_by") if isinstance(data.get("updated_by"), str) else None,
        is_default=False,
    )


def _read_persisted_unlocked(path: Path) -> dict[str, Any] | None:
    global _cache_key, _cache_data
    try:
        stat = path.stat()
    except FileNotFoundError:
        _cache_key = None
        _cache_data = None
        return None
    except OSError as exc:
        logger.warning("Failed to stat system settings file %s: %s", path, exc)
        return None

    key = (str(path), stat.st_mtime_ns, stat.st_size)
    if _cache_key == key and _cache_data is not None:
        return dict(_cache_data)

    try:
        raw = path.read_text(encoding="utf-8")
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            logger.warning("System settings file %s does not contain a JSON object; ignoring", path)
            return None
    except (OSError, ValueError) as exc:
        logger.warning("Failed to read system settings file %s: %s", path, exc)
        return None

    _cache_key = key
    _cache_data = dict(parsed)
    return dict(parsed)


def get_search_settings() -> SearchSettingsResponse:
    """Return active search settings, reading persisted overrides if present."""
    defaults = _defaults()
    path = _settings_path()
    with _lock:
        persisted = _read_persisted_unlocked(path)
    if persisted is None:
        return defaults
    return _merge_persisted(persisted, defaults)


def update_search_settings(
    update: SearchSettingsUpdate,
    *,
    updated_by: str | None = None,
) -> SearchSettingsResponse:
    """Persist search settings atomically and return the updated response."""
    global _cache_key, _cache_data
    defaults = _defaults()
    path = _settings_path()

    with _lock:
        persisted = _read_persisted_unlocked(path)
        current = _merge_persisted(persisted, defaults) if persisted is not None else defaults

        effective_top_k = (
            update.default_top_k if update.default_top_k is not None else current.default_top_k
        )
        if effective_top_k > defaults.max_top_k:
            raise ValueError(f"default_top_k must be at most {defaults.max_top_k}.")

        effective_min_sim = (
            update.min_similarity if update.min_similarity is not None else current.min_similarity
        )
        effective_min_kw = (
            update.min_keyword_relevance
            if update.min_keyword_relevance is not None
            else current.min_keyword_relevance
        )

        record: dict[str, Any] = {
            "search_mode": update.search_mode,
            "min_similarity": float(effective_min_sim),
            "min_keyword_relevance": float(effective_min_kw),
            "default_top_k": int(effective_top_k),
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "updated_by": updated_by,
        }

        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=path.parent,
                prefix=".system_settings.",
                suffix=".tmp",
                delete=False,
            ) as tmp:
                tmp_path = Path(tmp.name)
                json.dump(record, tmp, indent=2, sort_keys=True)
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(tmp_path, path)
            tmp_path = None
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass

        try:
            stat = path.stat()
            _cache_key = (str(path), stat.st_mtime_ns, stat.st_size)
            _cache_data = dict(record)
        except OSError:
            _cache_key = None
            _cache_data = None

        return _merge_persisted(record, defaults)


def reset_search_settings() -> SearchSettingsResponse:
    """Remove persisted overrides, clear cache, and return environment defaults."""
    global _cache_key, _cache_data
    path = _settings_path()
    with _lock:
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            logger.warning("Failed to remove system settings file %s: %s", path, exc)
        _cache_key = None
        _cache_data = None
    return _defaults()


def clear_cache() -> None:
    """Clear the in-memory settings cache (primarily for tests)."""
    global _cache_key, _cache_data
    with _lock:
        _cache_key = None
        _cache_data = None
