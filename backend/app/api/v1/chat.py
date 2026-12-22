"""Q&A and persistent conversation endpoints (FR-028 / FR-037).

POST   /api/v1/chat/ask                           -> ChatAnswer (JSON or SSE)
GET    /api/v1/chat/conversations                 -> list[ConversationSummary]
GET    /api/v1/chat/conversations/{conversation_id} -> ConversationDetail
DELETE /api/v1/chat/conversations/{conversation_id} -> 204 No Content

Only the caller's private passages and public passages can be used (`query_authorized_chunks`).
Conversations and messages are strictly owner-isolated via PostgreSQL FORCE RLS and explicit
`user_id == current_user.id` checks; foreign or missing conversation IDs always return 404.
Error responses never contain internal exception text.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
import json
import logging
import time
import uuid
from typing import AsyncIterator

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.api.deps import CurrentUser, DbSession
from backend.app.core.config import settings
from backend.app.core.redis import get_redis
from backend.app.db.locks import (
    check_user_can_mutate,
    require_active_user_for_mutation,
    user_advisory_lock,
)
from backend.app.db.rls import configure_rls_context
from backend.app.db.session import get_db
from backend.app.schemas.chat import (
    ChatAnswer,
    ChatAskRequest,
    ConversationDetail,
    ConversationSummary,
)
from backend.app.services import conversation_store, qa, query_intent, query_rewriter
from backend.app.services.conversation_store import (
    ConversationNotFoundError,
    ConversationPersistenceError,
)
from backend.app.services.embedding import EmbeddingError
from backend.app.services.llm import UNAVAILABLE, LLMError
from backend.app.services.vector_store import DatabaseAuthorizationError, VectorStoreError

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/chat", tags=["Chat"])

SEARCH_UNAVAILABLE = "Search is unavailable right now. Please try again in a moment."


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _ms_since(start: float) -> float:
    return round((time.perf_counter() - start) * 1000.0, 1)


def _log_chat_summary(mode: str, answer: ChatAnswer, timings_ms: dict[str, float]) -> None:
    logger.info(
        "chat.ask complete mode=%s intent=%s answer_source=%s router_ms=%.1f "
        "retrieval_ms=%.1f ttft_ms=%.1f total_ms=%.1f sources=%d",
        mode,
        answer.intent,
        getattr(answer, "answer_source", None),
        timings_ms["router_ms"],
        timings_ms["retrieval_ms"],
        timings_ms["ttft_ms"],
        timings_ms["total_ms"],
        len(answer.sources),
    )


async def _enforce_chat_rate_limit(user_id: uuid.UUID) -> None:
    """Apply a per-user 60s Redis rate limit on POST /api/v1/chat/ask.

    Fails open with a warning log if Redis is unavailable so dev/tests without Redis keep working.
    """
    limit = settings.CHAT_RATE_LIMIT_PER_MINUTE
    if limit <= 0:
        return
    key = f"chat:rate:{user_id}"
    try:
        redis = get_redis()
        count = await redis.incr(key)
        if count == 1:
            await redis.expire(key, 60)
        if count > limit:
            ttl = await redis.ttl(key)
            retry_after = max(1, ttl if isinstance(ttl, int) and ttl > 0 else 60)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many messages sent. Please wait a moment before trying again.",
                headers={"Retry-After": str(retry_after)},
            )
    except HTTPException:
        raise
    except (RedisError, OSError) as exc:
        logger.warning("Chat rate limit unavailable; failing open: %s", exc)


@asynccontextmanager
async def _open_rls_session(
    request: Request,
    user_id: uuid.UUID,
    user_role: str,
) -> AsyncIterator[AsyncSession]:
    """Open a fresh AsyncSession safe to use inside a StreamingResponse generator.

    Respects `app.dependency_overrides[get_db]` so test NullPool sessions and production
    sessions follow the exact same lifecycle and RLS cleanup guarantees.
    """
    provider = request.app.dependency_overrides.get(get_db, get_db)
    gen = provider()
    try:
        session = await anext(gen)
        await configure_rls_context(session, user_id, user_role)
        yield session
    finally:
        try:
            await anext(gen)
        except StopAsyncIteration:
            pass


async def _prepare_turn(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    question: str,
    conversation_id: uuid.UUID | None,
    include_public: bool,
    include_private: bool,
) -> tuple[query_intent.IntentDecision, list, str, str | None, float]:
    """Load recent history, run semantic routing, and handle disabled-router rewrite fallback."""
    history_limit = max(settings.ROUTER_HISTORY_TURNS, settings.CONVERSATION_HISTORY_TURNS)
    history = (
        await query_rewriter.recent_turns(db, user_id, conversation_id, history_limit)
        if conversation_id is not None
        else []
    )

    t_router = time.perf_counter()
    decision = await query_intent.route_query(
        db,
        user_id,
        question,
        history=history,
        include_public=include_public,
        include_private=include_private,
    )

    # Unified router provides standalone_query in one LLM call; fall back to query_rewriter
    # only when the router is disabled (FR-029 compatibility).
    effective_question = question
    rewritten_question = decision.standalone_query
    if decision.reason == "disabled":
        rewrite = await query_rewriter.rewrite(db, user_id, conversation_id, question)
        effective_question = rewrite.query
        rewritten_question = rewrite.query if rewrite.rewritten else None
        if rewrite.reason not in ("no_history", "not_needed", "disabled"):
            logger.info("Query rewrite: %s in %.0f ms", rewrite.reason, rewrite.took_ms)
    router_ms = _ms_since(t_router)
    return decision, history, effective_question, rewritten_question, router_ms


async def _events(
    request: Request,
    *,
    question: str,
    conversation_id: uuid.UUID | None,
    include_public: bool,
    include_private: bool,
    user_id: uuid.UUID,
    user_role: str,
    create_if_missing: bool,
    expected_wipe_epoch: int | None = None,
) -> AsyncIterator[str]:
    t_start = time.perf_counter()
    message_id: uuid.UUID | None = None
    router_ms = 0.0
    retrieval_ms = 0.0
    ttft_ms: float | None = None
    try:
        yield _sse("status", {"stage": "routing"})
        async with _open_rls_session(request, user_id, user_role) as stream_db:
            decision, history, effective_question, rewritten_question, router_ms = await _prepare_turn(
                stream_db,
                user_id=user_id,
                question=question,
                conversation_id=conversation_id,
                include_public=include_public,
                include_private=include_private,
            )

            is_doc_query = decision.intent == query_intent.QueryIntent.DOCUMENT_QUERY
            if is_doc_query:
                yield _sse("status", {"stage": "searching"})
            t_retrieval = time.perf_counter()
            try:
                prepared = await qa.prepare(
                    stream_db,
                    user_id,
                    effective_question,
                    conversation_id=conversation_id,
                    include_public=include_public,
                    include_private=include_private,
                    decision=decision,
                    history=history,
                )
            except EmbeddingError:
                yield _sse("error", {"detail": SEARCH_UNAVAILABLE})
                return
            except (VectorStoreError, DatabaseAuthorizationError):
                logger.exception("Q&A retrieval failed")
                yield _sse("error", {"detail": SEARCH_UNAVAILABLE})
                return
            retrieval_ms = _ms_since(t_retrieval) if is_doc_query else 0.0
            message_id = prepared.message_id

        yield _sse("status", {"stage": "generating"})
        async for kind, value in qa.stream_answer(prepared):
            if kind == "token":
                if ttft_ms is None:
                    ttft_ms = _ms_since(t_start)
                yield _sse("token", {"text": value})
            else:
                assert isinstance(value, ChatAnswer)
                total_ms = _ms_since(t_start)
                timings_ms = {
                    "router_ms": router_ms,
                    "retrieval_ms": retrieval_ms,
                    "ttft_ms": ttft_ms if ttft_ms is not None else total_ms,
                    "total_ms": total_ms,
                }
                value = value.model_copy(
                    update={"rewritten_question": rewritten_question, "timings_ms": timings_ms}
                )
                async with _open_rls_session(request, user_id, user_role) as stream_db:
                    async with user_advisory_lock(
                        user_id, exclusive=False, bind=stream_db.get_bind()
                    ):
                        if not await check_user_can_mutate(
                            stream_db,
                            user_id,
                            expected_wipe_epoch=expected_wipe_epoch,
                        ):
                            yield _sse("error", {"detail": "User account is quarantined or inactive"})
                            return
                        value = await conversation_store.sanitize_answer_citations(
                            stream_db,
                            user_id,
                            value,
                            user_role=user_role,
                        )
                        await conversation_store.save_turn(
                            stream_db,
                            user_id=user_id,
                            user_role=user_role,
                            question=question,  # what the user typed, not the rewrite
                            answer=value,
                            create_if_missing=create_if_missing,
                        )
                _log_chat_summary("sse", value, timings_ms)
                yield _sse("done", value.model_dump(mode="json"))
    except ConversationNotFoundError as exc:
        yield _sse("error", {"detail": str(exc)})
    except ConversationPersistenceError as exc:
        yield _sse("error", {"detail": str(exc)})
    except LLMError as exc:
        yield _sse("error", {"detail": str(exc)})
    except Exception:
        logger.exception("Unexpected error while streaming answer %s", message_id)
        yield _sse("error", {"detail": UNAVAILABLE})


@router.post("/ask", response_model=ChatAnswer)
async def ask(payload: ChatAskRequest, request: Request, current_user: CurrentUser, db: DbSession):
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Question is empty.")

    create_if_missing = payload.conversation_id is None
    if payload.conversation_id is not None:
        try:
            await conversation_store.require_owned_conversation(
                db,
                current_user.id,
                payload.conversation_id,
                user_role=current_user.role,
            )
        except ConversationNotFoundError as exc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    await _enforce_chat_rate_limit(current_user.id)

    if "text/event-stream" in request.headers.get("accept", ""):
        return StreamingResponse(
            _events(
                request,
                question=question,
                conversation_id=payload.conversation_id,
                include_public=payload.include_public,
                include_private=payload.include_private,
                user_id=current_user.id,
                user_role=current_user.role,
                create_if_missing=create_if_missing,
                expected_wipe_epoch=getattr(current_user, "wipe_epoch", None),
            ),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    t_start = time.perf_counter()
    expected_wipe_epoch = getattr(current_user, "wipe_epoch", None)
    decision, history, effective_question, rewritten_question, router_ms = await _prepare_turn(
        db,
        user_id=current_user.id,
        question=question,
        conversation_id=payload.conversation_id,
        include_public=payload.include_public,
        include_private=payload.include_private,
    )

    is_doc_query = decision.intent == query_intent.QueryIntent.DOCUMENT_QUERY
    t_retrieval = time.perf_counter()
    try:
        prepared = await qa.prepare(
            db,
            current_user.id,
            effective_question,
            conversation_id=payload.conversation_id,
            include_public=payload.include_public,
            include_private=payload.include_private,
            decision=decision,
            history=history,
        )
    except EmbeddingError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=SEARCH_UNAVAILABLE) from exc
    except (VectorStoreError, DatabaseAuthorizationError) as exc:
        logger.exception("Q&A retrieval failed")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=SEARCH_UNAVAILABLE) from exc
    retrieval_ms = _ms_since(t_retrieval) if is_doc_query else 0.0

    try:
        result = await qa.answer(prepared)
        total_ms = _ms_since(t_start)
        timings_ms = {
            "router_ms": router_ms,
            "retrieval_ms": retrieval_ms,
            "ttft_ms": total_ms,
            "total_ms": total_ms,
        }
        result = result.model_copy(
            update={"rewritten_question": rewritten_question, "timings_ms": timings_ms}
        )
        async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
            await require_active_user_for_mutation(db, current_user)
            if not await check_user_can_mutate(
                db,
                current_user.id,
                expected_wipe_epoch=expected_wipe_epoch,
            ):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="User account is quarantined or inactive",
                )
            result = await conversation_store.sanitize_answer_citations(
                db,
                current_user.id,
                result,
                user_role=current_user.role,
            )
            await conversation_store.save_turn(
                db,
                user_id=current_user.id,
                user_role=current_user.role,
                question=question,
                answer=result,
                create_if_missing=create_if_missing,
            )
        _log_chat_summary("json", result, timings_ms)
        return result
    except ConversationNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ConversationPersistenceError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except LLMError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/conversations", response_model=list[ConversationSummary])
async def list_conversations(current_user: CurrentUser, db: DbSession) -> list[ConversationSummary]:
    return await conversation_store.list_conversations(
        db,
        current_user.id,
        user_role=current_user.role,
    )


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
async def get_conversation(
    conversation_id: uuid.UUID,
    current_user: CurrentUser,
    db: DbSession,
) -> ConversationDetail:
    try:
        return await conversation_store.get_conversation_detail(
            db,
            current_user.id,
            conversation_id,
            user_role=current_user.role,
        )
    except ConversationNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.delete("/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: uuid.UUID,
    current_user: CurrentUser,
    db: DbSession,
) -> Response:
    expected_wipe_epoch = getattr(current_user, "wipe_epoch", None)
    try:
        async with user_advisory_lock(current_user.id, exclusive=False, bind=db.get_bind()):
            await require_active_user_for_mutation(db, current_user)
            if not await check_user_can_mutate(
                db,
                current_user.id,
                expected_wipe_epoch=expected_wipe_epoch,
            ):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="User account is quarantined or inactive",
                )
            await conversation_store.delete_conversation(
                db,
                current_user.id,
                conversation_id,
                user_role=current_user.role,
            )
    except ConversationNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except ConversationPersistenceError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
