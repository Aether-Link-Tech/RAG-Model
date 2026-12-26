import json
import logging
import time

from fastapi import APIRouter, HTTPException, status

from backend.app.api.deps import CurrentUser, DbSession
from backend.app.core.config import settings
from backend.app.schemas.retrieval import (
    RetrievalQuery,
    RetrievalResponse,
    RetrievedChunkResponse,
)
from backend.app.services.answer_confidence import similarity
from backend.app.services.embedding import EmbeddingError, embed_query
from backend.app.services.hybrid_search import HybridHit, Thresholds, hybrid_search
from backend.app.services.keyword_search import keyword_search
from backend.app.services.reranker import RerankerError, rerank
from backend.app.services.retrieval_filters import CollectionNotFoundError, resolve_document_ids
from backend.app.services.system_settings import get_search_settings
from backend.app.services.vector_store import (
    DatabaseAuthorizationError,
    VectorStoreError,
    query_authorized_chunks,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/retrieval", tags=["Retrieval"])

# Internal ownership metadata never leaves the API, so public hits cannot reveal
# which user uploaded a document.
_INTERNAL_METADATA_KEYS = frozenset({"user_id"})


def _public_metadata(metadata: dict) -> dict:
    return {
        k: v
        for k, v in metadata.items()
        if k not in _INTERNAL_METADATA_KEYS
        and not (k == "section" and isinstance(v, str) and not v.strip())
    }


def _source_fields(metadata: dict) -> dict:
    """FR-061 / AL-246: expose where a chunk came from (text or an image on page X)."""
    bbox = metadata.get("bbox")
    if isinstance(bbox, str):
        try:
            bbox = json.loads(bbox)
        except ValueError:
            bbox = None
    page = metadata.get("page")
    confidence = metadata.get("ocr_confidence")
    return {
        "source_type": "ocr" if metadata.get("source_type") == "ocr" else "text",
        "page": int(page) if isinstance(page, (int, float)) and page > 0 else None,
        "bbox": [float(v) for v in bbox] if isinstance(bbox, list) and len(bbox) == 4 else None,
        "image_id": metadata.get("image_id") if isinstance(metadata.get("image_id"), str) else None,
        "ocr_confidence": float(confidence) if isinstance(confidence, (int, float)) else None,
    }


def _location_fields(metadata: dict) -> dict:
    """FR-022 / AL-217: document, file name, section and chunk position of a hit."""
    section = metadata.get("section")
    filename = metadata.get("filename") or metadata.get("document_name")
    chunk_index = metadata.get("chunk_index")
    document_id = metadata.get("document_id")
    return {
        "document_id": str(document_id) if document_id else None,
        "filename": str(filename) if filename else None,
        "section": section.strip() if isinstance(section, str) and section.strip() else None,
        "chunk_index": int(chunk_index) if isinstance(chunk_index, (int, float)) else None,
    }


def _thresholds(payload: RetrievalQuery, active=None) -> Thresholds:
    if payload.min_relevance is not None:
        return Thresholds(payload.min_relevance, payload.min_relevance)
    if active is None:
        active = get_search_settings()
    return Thresholds(active.min_similarity, active.min_keyword_relevance)


async def _search(db, user_id, payload: RetrievalQuery, active=None) -> list[HybridHit]:
    """Run the requested search mode. Every mode returns only authorized chunks (AL-128)."""
    document_ids = await resolve_document_ids(db, user_id, payload.filters)
    if document_ids is not None and not document_ids:
        return []  # no readable document matches the filters
    sources = {"include_public": payload.include_public, "include_private": payload.include_private}
    if document_ids is not None:
        sources["document_ids"] = document_ids
    limits = _thresholds(payload, active)
    if payload.mode == "keyword":  # needs no embedding model
        _, found = await keyword_search(
            db=db, user_id=user_id, query=payload.query, top_k=payload.top_k, **sources
        )
        return [
            HybridHit(hit.chunk, hit.score, None, None, rank, hit.matched_terms, hit.relevance)
            for rank, hit in enumerate((h for h in found if h.relevance >= limits.keyword), start=1)
        ]

    query_embedding = await embed_query(payload.query)
    if payload.mode == "hybrid":
        return await hybrid_search(
            db=db, user_id=user_id, query=payload.query, query_embedding=query_embedding,
            top_k=payload.top_k, thresholds=limits, **sources
        )
    hits = await query_authorized_chunks(
        db=db, user_id=user_id, query_embedding=query_embedding, n_results=payload.top_k, **sources
    )
    close = [hit for hit in sorted(hits, key=lambda hit: hit.distance) if similarity(hit.distance) >= limits.similarity]
    return [
        HybridHit(chunk, similarity(chunk.distance), chunk.distance, rank, None, (), similarity(chunk.distance))
        for rank, chunk in enumerate(close, start=1)
    ]


async def _rerank(query: str, hits: list[HybridHit], top_k: int) -> tuple[list[HybridHit], dict[str, float]]:
    """FR-026: re-order already authorized hits by cross-encoder score and keep top_k."""
    scores = await rerank(query, [hit.chunk.document for hit in hits])
    order = sorted(range(len(hits)), key=lambda i: (-scores[i], i))[:top_k]
    return [hits[i] for i in order], {hits[i].chunk.chroma_id: scores[i] for i in order}


@router.post("/query", response_model=RetrievalResponse)
async def retrieve_for_current_user(
    payload: RetrievalQuery,
    current_user: CurrentUser,
    db: DbSession,
) -> RetrievalResponse:
    started = time.perf_counter()
    active = get_search_settings()
    effective_mode = (
        payload.mode
        if "mode" in payload.model_fields_set or active.is_default
        else active.search_mode
    )
    if effective_mode != payload.mode:
        payload = payload.model_copy(update={"mode": effective_mode})
    use_reranker = payload.rerank and settings.RERANKER_ENABLED
    rerank_scores: dict[str, float] = {}
    note = None
    try:
        if use_reranker:
            # Search more candidates than requested; the re-ranker picks the best top_k.
            wider = payload.model_copy(update={"top_k": max(payload.top_k, settings.RERANK_CANDIDATES)})
            candidates = await _search(db, current_user.id, wider, active)
            try:
                ranked, rerank_scores = await _rerank(payload.query, candidates, payload.top_k)
            except RerankerError:
                ranked = candidates[: payload.top_k]
                note = "Re-ranking is unavailable right now; results are in search order."
        else:
            ranked = await _search(db, current_user.id, payload, active)
            if payload.rerank:
                note = "Re-ranking is turned off on this server; results are in search order."
    except CollectionNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Collection not found") from exc
    except EmbeddingError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except (VectorStoreError, DatabaseAuthorizationError) as exc:
        logger.exception("Retrieval vector store or database authorization failed")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Vector store unavailable",
        ) from exc
    except Exception as exc:
        # Internal error text can name collections/tenants; log it, don't return it.
        logger.exception("Unexpected error during retrieval")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Retrieval service unavailable",
        ) from exc

    took_ms = round((time.perf_counter() - started) * 1000, 2)
    logger.info("%s search returned %d results in %.1f ms", payload.mode, len(ranked), took_ms)
    return RetrievalResponse(
        query=payload.query,
        top_k=payload.top_k,
        mode=payload.mode,
        took_ms=took_ms,
        private_collection_hit=any(hit.chunk.visibility == "private" for hit in ranked),
        no_relevant_results=not ranked,
        reranked=bool(rerank_scores),
        message=note if ranked else "No relevant passages were found for this query.",
        results=[
            RetrievedChunkResponse(
                chroma_id=hit.chunk.chroma_id,
                document=hit.chunk.document,
                distance=hit.distance,
                # Rank fusion scores are small (about 0.03), so keep more decimals.
                score=round(rerank_scores.get(hit.chunk.chroma_id, hit.score), 6),
                rerank_score=(round(rerank_scores[hit.chunk.chroma_id], 6)
                              if hit.chunk.chroma_id in rerank_scores else None),
                relevance=round(hit.relevance, 4),
                rank=rank,
                semantic_rank=hit.semantic_rank,
                keyword_rank=hit.keyword_rank,
                matched_terms=list(hit.matched_terms),
                visibility=hit.chunk.visibility,
                metadata=_public_metadata(hit.chunk.metadata),
                **_location_fields(hit.chunk.metadata),
                **_source_fields(hit.chunk.metadata),
            )
            for rank, hit in enumerate(ranked, start=1)
        ],
    )
