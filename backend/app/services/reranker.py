"""Cross-encoder re-ranking of search results (FR-026 / AL-230).

The model (default BAAI/bge-reranker-v2-m3) reads the query and each passage together and
scores how well the passage answers the query. It is slower than vector or BM25 search,
so it only re-orders a short list of candidates that search already authorized.

The model is loaded once per process, from the local Hugging Face cache first (AL-231);
it is downloaded only when missing and RERANKER_ALLOW_DOWNLOAD is on.
"""
from __future__ import annotations

import asyncio
import logging
import threading
from typing import Any, Sequence

from backend.app.core.config import settings

logger = logging.getLogger(__name__)


class RerankerError(RuntimeError):
    """The re-ranker could not be loaded or failed while scoring."""


_model: Any = None
_lock = threading.Lock()


def model_repo() -> str:
    """Hugging Face repo id. Older .env files say "bge-reranker-v2-m3" without the owner."""
    name = settings.RERANKER_MODEL.strip()
    return name if "/" in name else f"BAAI/{name}"


def _load_model() -> Any:
    from sentence_transformers import CrossEncoder

    repo = model_repo()
    kwargs = {"max_length": settings.RERANKER_MAX_LENGTH, "device": "cpu"}
    try:
        return CrossEncoder(repo, local_files_only=True, **kwargs)
    except OSError:
        if not settings.RERANKER_ALLOW_DOWNLOAD:
            raise
        logger.info("Re-ranker %s not in the local cache; downloading it once", repo)
        return CrossEncoder(repo, **kwargs)


def get_model() -> Any:
    global _model
    if _model is None:
        with _lock:
            if _model is None:
                try:
                    _model = _load_model()
                except Exception as exc:  # missing model, no network, broken cache
                    logger.exception("Could not load the re-ranker model")
                    raise RerankerError("Re-ranker model unavailable") from exc
    return _model


def score_passages(query: str, passages: Sequence[str]) -> list[float]:
    """Relevance of each passage to the query, 0 to 1 (higher is better)."""
    if not passages:
        return []
    model = get_model()
    try:
        scores = model.predict([(query, passage) for passage in passages], batch_size=8, show_progress_bar=False)
    except Exception as exc:
        logger.exception("Re-ranker scoring failed")
        raise RerankerError("Re-ranker scoring failed") from exc
    return [float(value) for value in scores]


async def rerank(query: str, passages: Sequence[str]) -> list[float]:
    return await asyncio.to_thread(score_passages, query, list(passages))
