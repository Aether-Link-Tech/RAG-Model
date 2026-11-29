"""Reciprocal Rank Fusion (FR-024 / AL-223)."""
from __future__ import annotations

from typing import Sequence


def reciprocal_rank_fusion(rankings: Sequence[Sequence[str]], k: int = 60) -> list[tuple[str, float]]:
    """Merge several ranked lists of chunk ids into one.

    Each list adds 1 / (k + rank) to an id's score, where rank starts at 1.
    Returns (id, score) pairs, highest score first; equal scores are ordered by id.
    """
    if k < 0:
        raise ValueError("k must not be negative")
    scores: dict[str, float] = {}
    for ranking in rankings:
        # dict.fromkeys: an id repeated inside one list counts once, at its best rank.
        for rank, item in enumerate(dict.fromkeys(ranking), start=1):
            scores[item] = scores.get(item, 0.0) + 1.0 / (k + rank)
    return sorted(scores.items(), key=lambda pair: (-pair[1], pair[0]))
