"""Hybrid search: semantic and BM25 results merged by rank (FR-024 / AL-224).

Both sides return only chunks already authorized against PostgreSQL (AL-128), so fusion
can never add a chunk the caller may not see.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Collection, Optional, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.services.keyword_search import keyword_search
from backend.app.services.rank_fusion import reciprocal_rank_fusion
from backend.app.services.vector_store import RetrievedChunk, query_authorized_chunks


@dataclass(frozen=True)
class HybridHit:
    chunk: RetrievedChunk
    score: float  # meaning depends on the search mode
    distance: Optional[float]  # None when only keyword search found the chunk
    semantic_rank: Optional[int]
    keyword_rank: Optional[int]
    matched_terms: tuple[str, ...]


async def hybrid_search(
    *,
    db: AsyncSession,
    user_id: uuid.UUID | str,
    query: str,
    query_embedding: Sequence[float],
    top_k: int,
    include_public: bool = True,
    include_private: bool = True,
    document_ids: Optional[Collection[str]] = None,
) -> list[HybridHit]:
    if top_k < 1:
        raise ValueError("top_k must be at least 1")
    # Each side returns more than top_k so a chunk ranked moderately by both can still win.
    candidates = max(top_k * settings.HYBRID_CANDIDATE_MULTIPLIER, 20)
    semantic = await query_authorized_chunks(
        db=db, user_id=user_id, query_embedding=query_embedding, n_results=candidates,
        include_public=include_public, include_private=include_private, document_ids=document_ids,
    )
    _, keyword = await keyword_search(
        db=db, user_id=user_id, query=query, top_k=candidates,
        include_public=include_public, include_private=include_private, document_ids=document_ids,
    )

    semantic_ranks = {chunk.chroma_id: rank for rank, chunk in enumerate(semantic, start=1)}
    keyword_ranks = {hit.chunk.chroma_id: rank for rank, hit in enumerate(keyword, start=1)}
    matched = {hit.chunk.chroma_id: hit.matched_terms for hit in keyword}
    distances = {chunk.chroma_id: chunk.distance for chunk in semantic}
    chunks = {hit.chunk.chroma_id: hit.chunk for hit in keyword}
    chunks.update({chunk.chroma_id: chunk for chunk in semantic})

    fused = reciprocal_rank_fusion([list(semantic_ranks), list(keyword_ranks)], k=settings.RRF_K)
    return [
        HybridHit(
            chunk=chunks[chunk_id],
            score=score,
            distance=distances.get(chunk_id),
            semantic_rank=semantic_ranks.get(chunk_id),
            keyword_rank=keyword_ranks.get(chunk_id),
            matched_terms=matched.get(chunk_id, ()),
        )
        for chunk_id, score in fused[:top_k]
    ]
