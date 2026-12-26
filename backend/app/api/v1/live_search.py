"""POST /api/v1/retrieval/live: results while the user types (FR-097 / AL-407).

Searches the caller's own and public documents and returns the best passage of each
document. The last word may still be half typed ("handb" finds "handbook"). Short
queries use keyword search only (no embedding call), so the first results come fast;
longer ones use hybrid search (keyword + semantic). If the embedding service is down,
the search falls back to keyword results instead of failing.

Every result comes from `hybrid_search` / `keyword_search`, which return only chunks
authorized against PostgreSQL (AL-128): never another user's private document.
The frontend debounces requests and cancels the previous one. The server also limits
every user (services/live_search_limits.py): too many searches get 429, and past the
embedding budget the search uses keywords only.
"""
import logging
import time
import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select

from backend.app.api.deps import CurrentUser, DbSession
from backend.app.core.config import settings
from backend.app.models.document import Document
from backend.app.schemas.live_search import LiveSearchHit, LiveSearchQuery, LiveSearchResponse
from backend.app.services.answer_confidence import similarity
from backend.app.services.embedding import EmbeddingError, embed_query
from backend.app.services.hybrid_search import HybridHit, Thresholds, hybrid_search
from backend.app.services.keyword_search import keyword_search
from backend.app.services.live_search_limits import count_live_search
from backend.app.services.system_settings import get_search_settings
from backend.app.services.vector_store import (
    DatabaseAuthorizationError,
    VectorStoreError,
    query_authorized_chunks,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/retrieval", tags=["Retrieval"])

# Shorter queries are searched by keyword only: a few letters carry no meaning to embed.
SEMANTIC_MIN_CHARS = 4
# Passages searched per requested document, so grouping by document still fills the list.
PASSAGES_PER_RESULT = 3
SNIPPET_CHARS = 220

KEYWORD_FALLBACK_NOTE = "Meaning-based search is unavailable right now; showing keyword matches."
EMBEDDING_LIMIT_NOTE = "Meaning-based search is paused for a moment after many searches; showing keyword matches."


def snippet(text: str, terms: list[str], width: int = SNIPPET_CHARS) -> str:
    """A window of `text` around the first matched term, cut at word boundaries."""
    flat = " ".join(text.split())
    if len(flat) <= width:
        return flat
    lower = flat.casefold()
    found = [position for position in (lower.find(term.casefold()) for term in terms if term) if position >= 0]
    start = max(0, min(found) - width // 3) if found else 0
    if start > 0:
        space = flat.find(" ", start)
        start = space + 1 if 0 <= space < start + 20 else start
    end = min(len(flat), start + width)
    if end < len(flat):
        space = flat.rfind(" ", start, end)
        end = space if space > start else end
    return ("…" if start > 0 else "") + flat[start:end].strip() + ("…" if end < len(flat) else "")


async def _keyword_hits(db, user_id, payload: LiveSearchQuery, top_k: int) -> list[HybridHit]:
    _, found = await keyword_search(
        db=db, user_id=user_id, query=payload.query, top_k=top_k,
        include_public=payload.include_public, include_private=payload.include_private,
        complete_last_term=True,
    )
    return [
        HybridHit(hit.chunk, hit.score, None, None, rank, hit.matched_terms, hit.relevance)
        for rank, hit in enumerate(found, start=1)
    ]


def _best_per_document(hits: list[HybridHit], limit: int) -> list[HybridHit]:
    best: dict[str, HybridHit] = {}
    for hit in hits:  # already ranked, best first
        document_id = hit.chunk.metadata.get("document_id")
        if document_id and str(document_id) not in best:
            best[str(document_id)] = hit
            if len(best) == limit:
                break
    return list(best.values())


async def _owned(db, user_id: uuid.UUID, document_ids: list[str]) -> set[str]:
    """Which of these documents belong to the caller (decides if the file can be opened)."""
    ids = []
    for value in document_ids:
        try:
            ids.append(uuid.UUID(value))
        except ValueError:
            continue
    if not ids:
        return set()
    rows = await db.scalars(select(Document.id).where(Document.id.in_(ids), Document.user_id == user_id))
    return {str(document_id) for document_id in rows}


def _result(hit: HybridHit, owned: set[str]) -> LiveSearchHit:
    metadata = hit.chunk.metadata
    document_id = str(metadata["document_id"])
    filename = metadata.get("filename") or metadata.get("document_name")
    page = metadata.get("page")
    section = metadata.get("section")
    chunk_index = metadata.get("chunk_index")
    terms = list(hit.matched_terms)
    return LiveSearchHit(
        document_id=document_id,
        filename=str(filename) if filename else None,
        visibility=hit.chunk.visibility,
        is_owner=hit.chunk.visibility == "private" or document_id in owned,
        page=int(page) if isinstance(page, (int, float)) and page > 0 else None,
        section=section.strip() if isinstance(section, str) and section.strip() else None,
        chunk_index=int(chunk_index) if isinstance(chunk_index, (int, float)) else None,
        source_type="ocr" if metadata.get("source_type") == "ocr" else "text",
        snippet=snippet(hit.chunk.document, terms),
        text=hit.chunk.document,
        matched_terms=terms,
        relevance=round(hit.relevance, 4),
    )


@router.post("/live", response_model=LiveSearchResponse)
async def live_search_for_current_user(
    payload: LiveSearchQuery,
    current_user: CurrentUser,
    db: DbSession,
) -> LiveSearchResponse:
    started = time.perf_counter()
    top_k = payload.limit * PASSAGES_PER_RESULT
    active = get_search_settings()
    if len(payload.query) < SEMANTIC_MIN_CHARS or active.search_mode == "keyword":
        mode = "keyword"
    else:
        mode = active.search_mode
    note = None
    needs_embedding = mode in ("hybrid", "semantic")
    # Checked before any search work; raises 429 past the user's search limit.
    may_embed = await count_live_search(current_user.id, needs_embedding=needs_embedding)
    if needs_embedding and not may_embed:
        mode, note = "keyword", EMBEDDING_LIMIT_NOTE
    try:
        hits = None
        if mode in ("hybrid", "semantic"):
            try:
                embedding = await embed_query(payload.query)
            except EmbeddingError:
                logger.warning("Live search: embedding unavailable, using keyword search")
                mode, note = "keyword", KEYWORD_FALLBACK_NOTE
            else:
                if mode == "hybrid":
                    hits = await hybrid_search(
                        db=db, user_id=current_user.id, query=payload.query, query_embedding=embedding,
                        top_k=top_k, include_public=payload.include_public,
                        include_private=payload.include_private,
                        # Any keyword match counts (the user typed that word); semantic-only
                        # passages must be as similar as in normal retrieval.
                        thresholds=Thresholds(similarity=active.min_similarity, keyword=0.0),
                        complete_last_term=True,
                    )
                else:
                    vec_hits = await query_authorized_chunks(
                        db=db, user_id=current_user.id, query_embedding=embedding,
                        n_results=top_k, include_public=payload.include_public,
                        include_private=payload.include_private,
                    )
                    close = [
                        hit for hit in sorted(vec_hits, key=lambda h: h.distance)
                        if similarity(hit.distance) >= active.min_similarity
                    ]
                    hits = [
                        HybridHit(
                            chunk, similarity(chunk.distance), chunk.distance,
                            rank, None, (), similarity(chunk.distance),
                        )
                        for rank, chunk in enumerate(close, start=1)
                    ]
        if hits is None:
            hits = await _keyword_hits(db, current_user.id, payload, top_k)
        best = _best_per_document(hits, payload.limit)
        owned = await _owned(db, current_user.id, [str(hit.chunk.metadata["document_id"]) for hit in best])
    except (VectorStoreError, DatabaseAuthorizationError) as exc:
        logger.exception("Live search: vector store or authorization failed")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Search index unavailable",
        ) from exc
    except Exception as exc:
        # Internal error text can name collections/tenants; log it, don't return it.
        logger.exception("Unexpected error during live search")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Search unavailable",
        ) from exc

    took_ms = round((time.perf_counter() - started) * 1000, 2)
    return LiveSearchResponse(
        query=payload.query,
        mode=mode,
        took_ms=took_ms,
        results=[_result(hit, owned) for hit in best],
        message=note if best else (note or "No matching documents."),
    )
