"""Shared sentence splitting, cosine similarity, and cached embedding helpers.

Used by `qa._quote_fallback` and `multi_doc.drop_wrong_relation` without pulling in
a post-LLM claim verification pipeline.
"""
from __future__ import annotations

import logging
import math
import re
from collections import OrderedDict
from typing import Sequence

from backend.app.services import embedding

logger = logging.getLogger(__name__)

_VECTOR_CACHE: "OrderedDict[str, list[float]]" = OrderedDict()
_CACHE_SIZE = 5000


def split_sentences(text: str) -> list[str]:
    """Split at . ! ? followed by whitespace (keeps '2026.txt' and '2.5' intact), and at newlines.
    A trailing [n] or [1, 2] marker after the full stop stays with its sentence."""
    text = re.sub(r"([.!?])\s*((?:\[\d{1,3}(?:\s*,\s*\d{1,3})*\])+)", r" \2\1", text).replace("  ", " ")
    return [s for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na, nb = math.sqrt(sum(x * x for x in a)), math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


async def cached_vectors(texts: list[str]) -> list[list[float]] | None:
    """Batch-embed `texts` with an in-process LRU cache; returns None on embedding failure."""
    missing = [t for t in dict.fromkeys(texts) if t not in _VECTOR_CACHE]
    if missing:
        try:
            fresh = await embedding.embed_texts(missing)
        except Exception as exc:
            logger.warning("Embedding cache lookup failed: %s", exc)
            return None
        for text, vector in zip(missing, fresh):
            _VECTOR_CACHE[text] = vector
            if len(_VECTOR_CACHE) > _CACHE_SIZE:
                _VECTOR_CACHE.popitem(last=False)
    return [_VECTOR_CACHE[t] for t in texts]
