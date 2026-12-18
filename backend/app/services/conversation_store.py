"""Persistent conversation and message store (FR-006 / FR-037).

All reads and writes run under the caller's PostgreSQL RLS context (`SET LOCAL ROLE rag_app`,
`app.user_id`, `app.user_role`) AND carry explicit `user_id == current_user.id` filters for
defense-in-depth. Unknown or foreign conversation IDs always surface as `ConversationNotFoundError`
(HTTP 404), never leaking whether another user owns that UUID.
"""
from __future__ import annotations

import logging
import uuid
from collections.abc import Iterable
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.db.rls import configure_rls_context
from backend.app.models.conversation import Citation, Conversation, Message
from backend.app.models.document import Document
from backend.app.schemas.chat import (
    ChatAnswer,
    ChatSource,
    ClaimCheck,
    Comparison,
    ConversationDetail,
    ConversationMessage,
    ConversationSummary,
)

logger = logging.getLogger(__name__)

MAX_TITLE_LENGTH = 200
DEFAULT_TITLE = "New conversation"
NOT_FOUND = "Conversation not found"
PERSISTENCE_UNAVAILABLE = "Conversation history is unavailable right now. Please try again in a moment."


class ConversationNotFoundError(LookupError):
    """Raised when a conversation does not exist or belongs to another user (maps to 404)."""


class ConversationPersistenceError(RuntimeError):
    """User-safe failure when saving or reading conversation history."""


def derive_title(first_message: str) -> str:
    """Build a concise conversation title from the first user message (<= 200 chars)."""
    collapsed = " ".join((first_message or "").split()).strip()
    if not collapsed:
        return DEFAULT_TITLE
    if len(collapsed) <= MAX_TITLE_LENGTH:
        return collapsed
    return collapsed[: MAX_TITLE_LENGTH - 1].rstrip() + "…"


def format_citation_label(source: ChatSource) -> str:
    """Format a source citation as `[Doc Name, p. X, §Section]` (FR-043 / AL-316)."""
    parts = [source.document_name]
    if source.page is not None:
        parts.append(f"p. {source.page}")
    if source.section:
        parts.append(f"§{source.section}")
    return f"[{', '.join(parts)}]"


def build_citation_rows(
    message_id: uuid.UUID,
    user_id: uuid.UUID,
    answer: ChatAnswer,
    *,
    created_at: datetime | None = None,
) -> list[Citation]:
    """Build normalized `Citation` ORM rows from a completed `ChatAnswer` (FR-043 / AL-316)."""
    chunk_by_marker: dict[int, str] = {}
    for claim in answer.claims:
        if claim.supported and claim.chunk_id:
            for m in claim.markers:
                chunk_by_marker.setdefault(m, claim.chunk_id[:128])

    rows: list[Citation] = []
    seen_markers: set[int] = set()
    for source in answer.sources:
        if source.marker < 1 or source.marker in seen_markers:
            continue
        try:
            doc_uuid = uuid.UUID(str(source.document_id))
        except (ValueError, TypeError):
            logger.debug("Skipping citation with non-UUID document_id: %r", source.document_id)
            continue
        seen_markers.add(source.marker)
        rows.append(
            Citation(
                id=uuid.uuid4(),
                message_id=message_id,
                user_id=user_id,
                marker=source.marker,
                document_id=doc_uuid,
                chunk_id=chunk_by_marker.get(source.marker),
                page=source.page,
                section=source.section[:255] if source.section else None,
                created_at=created_at or datetime.now(timezone.utc),
            )
        )
    return rows


def serialize_answer_metadata(answer: ChatAnswer) -> dict[str, Any]:
    """Extract only safe UI-reconstruction metadata from a completed ChatAnswer.

    Never stores user_id, internal filesystem paths, or raw storage identifiers.
    """
    return {
        "sources": [s.model_dump(mode="json") for s in answer.sources],
        "insufficient": bool(answer.insufficient),
        "uncertain": bool(answer.uncertain),
        "uncertain_reason": answer.uncertain_reason,
        "claims": [c.model_dump(mode="json") for c in answer.claims],
        "removed_claims": int(answer.removed_claims),
        "injection_detected": bool(answer.injection_detected),
        "comparison": answer.comparison.model_dump(mode="json") if answer.comparison else None,
        "intent": answer.intent,
    }


def _parse_sources(raw_sources: Any) -> list[ChatSource]:
    if not isinstance(raw_sources, list):
        return []
    parsed: list[ChatSource] = []
    for idx, item in enumerate(raw_sources, start=1):
        if not isinstance(item, dict):
            continue
        try:
            if "marker" in item and "document_name" in item and "text" in item:
                parsed.append(ChatSource.model_validate(item))
            elif "document_id" in item:
                # Backwards-compatible handling for minimal citation dicts [{document_id, filename, ...}].
                parsed.append(
                    ChatSource(
                        marker=int(item.get("marker") or idx),
                        document_id=str(item.get("document_id") or ""),
                        document_name=str(item.get("document_name") or item.get("filename") or "Document"),
                        page=item.get("page") if isinstance(item.get("page"), int) else None,
                        section=item.get("section") if isinstance(item.get("section"), str) else None,
                        source_type="ocr" if item.get("source_type") == "ocr" else "text",
                        text=str(item.get("text") or ""),
                        score=float(item.get("score") if isinstance(item.get("score"), (int, float)) else 1.0),
                        highlight=item.get("highlight") if isinstance(item.get("highlight"), str) else None,
                    )
                )
        except Exception:
            logger.debug("Skipping malformed stored citation entry", exc_info=True)
    return parsed


def unpack_message_metadata(raw: Any) -> dict[str, Any]:
    """Reconstruct answer metadata from `Message.citations` JSONB (dict, legacy list, or None)."""
    defaults: dict[str, Any] = {
        "sources": [],
        "insufficient": False,
        "uncertain": False,
        "uncertain_reason": None,
        "claims": [],
        "removed_claims": 0,
        "injection_detected": False,
        "comparison": None,
        "intent": None,
    }
    if raw is None:
        return defaults
    if isinstance(raw, list):
        defaults["sources"] = _parse_sources(raw)
        return defaults
    if not isinstance(raw, dict):
        return defaults

    defaults["sources"] = _parse_sources(raw.get("sources"))
    defaults["insufficient"] = bool(raw.get("insufficient", False))
    defaults["uncertain"] = bool(raw.get("uncertain", False))
    reason = raw.get("uncertain_reason")
    defaults["uncertain_reason"] = str(reason) if isinstance(reason, str) and reason else None
    defaults["removed_claims"] = int(raw.get("removed_claims") or 0)
    defaults["injection_detected"] = bool(raw.get("injection_detected", False))

    raw_claims = raw.get("claims")
    if isinstance(raw_claims, list):
        claims: list[ClaimCheck] = []
        for item in raw_claims:
            if isinstance(item, dict):
                try:
                    claims.append(ClaimCheck.model_validate(item))
                except Exception:
                    logger.debug("Skipping malformed stored claim check", exc_info=True)
        defaults["claims"] = claims

    raw_comp = raw.get("comparison")
    if isinstance(raw_comp, dict):
        try:
            defaults["comparison"] = Comparison.model_validate(raw_comp)
        except Exception:
            logger.debug("Skipping malformed stored comparison", exc_info=True)

    raw_intent = raw.get("intent")
    if isinstance(raw_intent, str) and raw_intent in (
        "conversational",
        "document_query",
        "out_of_scope",
    ):
        defaults["intent"] = raw_intent

    return defaults


def _parse_doc_uuid(raw_id: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(raw_id))
    except (ValueError, TypeError):
        return None


async def _accessible_document_ids(
    db: AsyncSession,
    user_id: uuid.UUID,
    document_ids: Iterable[Any],
    *,
    user_role: str = "user",
) -> set[uuid.UUID]:
    """Re-check cited document IDs against `documents` PostgreSQL RLS (FR-047 / AL-319)."""
    parsed_ids = {doc_uuid for raw in document_ids if (doc_uuid := _parse_doc_uuid(raw)) is not None}
    if not parsed_ids:
        return set()
    await configure_rls_context(db, user_id, user_role)
    result = await db.execute(select(Document.id).where(Document.id.in_(parsed_ids)))
    return set(result.scalars().all())


def _filter_sources_and_claims(
    sources: list[ChatSource],
    claims: list[ClaimCheck],
    accessible_ids: set[uuid.UUID],
) -> tuple[list[ChatSource], list[ClaimCheck]]:
    """Drop inaccessible citations and claims pointing only to dropped markers (AL-319 / AL-320)."""
    kept_sources: list[ChatSource] = []
    for source in sources:
        doc_uuid = _parse_doc_uuid(source.document_id)
        if doc_uuid is None or doc_uuid not in accessible_ids:
            continue
        # Re-validate through ChatSource(extra="ignore") so internal fields never survive.
        kept_sources.append(ChatSource.model_validate(source.model_dump()))

    kept_markers = {s.marker for s in kept_sources}
    kept_claims: list[ClaimCheck] = []
    for claim in claims:
        if claim.markers and not any(m in kept_markers for m in claim.markers):
            continue
        kept_claims.append(claim.model_copy())
    return kept_sources, kept_claims


async def sanitize_answer_citations(
    db: AsyncSession,
    user_id: uuid.UUID,
    answer: ChatAnswer,
    *,
    user_role: str = "user",
) -> ChatAnswer:
    """Filter live `ChatAnswer` citations against `documents` RLS and strip internal fields."""
    if not answer.sources:
        return answer
    accessible_ids = await _accessible_document_ids(
        db,
        user_id,
        (s.document_id for s in answer.sources),
        user_role=user_role,
    )
    kept_sources, kept_claims = _filter_sources_and_claims(
        answer.sources,
        answer.claims,
        accessible_ids,
    )
    return answer.model_copy(update={"sources": kept_sources, "claims": kept_claims})


def _to_message_schema(
    msg: Message,
    *,
    accessible_ids: set[uuid.UUID] | None = None,
) -> ConversationMessage:
    meta = unpack_message_metadata(msg.citations) if msg.role == "assistant" else unpack_message_metadata(None)
    sources = meta["sources"]
    claims = meta["claims"]
    if accessible_ids is not None and (sources or claims):
        sources, claims = _filter_sources_and_claims(sources, claims, accessible_ids)
    role = msg.role if msg.role in ("user", "assistant", "system") else "assistant"
    return ConversationMessage(
        id=msg.id,
        conversation_id=msg.conversation_id,
        role=role,
        content=msg.content,
        sources=sources,
        insufficient=meta["insufficient"],
        uncertain=meta["uncertain"],
        uncertain_reason=meta["uncertain_reason"],
        claims=claims,
        removed_claims=meta["removed_claims"],
        injection_detected=meta["injection_detected"],
        comparison=meta["comparison"],
        intent=meta["intent"],
        created_at=msg.created_at,
    )


async def get_owned_conversation(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    user_role: str = "user",
) -> Conversation | None:
    await configure_rls_context(db, user_id, user_role)
    result = await db.execute(
        select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.user_id == user_id,
        )
    )
    return result.scalar_one_or_none()


async def require_owned_conversation(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    user_role: str = "user",
) -> Conversation:
    conversation = await get_owned_conversation(db, user_id, conversation_id, user_role=user_role)
    if conversation is None:
        raise ConversationNotFoundError(NOT_FOUND)
    return conversation


async def create_conversation(
    db: AsyncSession,
    user_id: uuid.UUID,
    title: str | None = None,
    *,
    user_role: str = "user",
    conversation_id: uuid.UUID | None = None,
) -> Conversation:
    """Create and persist an empty conversation owned by `user_id`."""
    try:
        await configure_rls_context(db, user_id, user_role)
        now = datetime.now(timezone.utc)
        conversation = Conversation(
            id=conversation_id or uuid.uuid4(),
            user_id=user_id,
            title=derive_title(title or ""),
            created_at=now,
            updated_at=now,
        )
        db.add(conversation)
        await db.commit()
        await db.refresh(conversation)
        return conversation
    except Exception as exc:
        await db.rollback()
        logger.exception("Failed to create conversation for user %s", user_id)
        raise ConversationPersistenceError(PERSISTENCE_UNAVAILABLE) from exc


async def save_turn(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    user_role: str = "user",
    question: str,
    answer: ChatAnswer,
    create_if_missing: bool,
) -> tuple[Conversation, Message, Message]:
    """Atomically persist a completed (user question, assistant answer) turn.

    When `create_if_missing` is True (initial message of a new conversation), the `Conversation`
    row and both `Message` rows are inserted in one transaction. When False, `answer.conversation_id`
    must belong to `user_id` or `ConversationNotFoundError` is raised.
    """
    try:
        await configure_rls_context(db, user_id, user_role)
        user_ts = datetime.now(timezone.utc)
        assistant_ts = user_ts + timedelta(microseconds=1)

        conversation = await get_owned_conversation(
            db, user_id, answer.conversation_id, user_role=user_role
        )
        if conversation is None:
            if not create_if_missing:
                raise ConversationNotFoundError(NOT_FOUND)
            conversation = Conversation(
                id=answer.conversation_id,
                user_id=user_id,
                title=derive_title(question),
                created_at=user_ts,
                updated_at=assistant_ts,
            )
            db.add(conversation)
            await db.flush()
        else:
            # Ensure monotonic activity timestamps even if system clock ticks within the same microsecond.
            prev_ts = conversation.updated_at or conversation.created_at
            if prev_ts is not None and user_ts <= prev_ts:
                user_ts = prev_ts + timedelta(microseconds=1)
                assistant_ts = user_ts + timedelta(microseconds=1)
            conversation.updated_at = assistant_ts
            if not conversation.title or conversation.title == DEFAULT_TITLE:
                conversation.title = derive_title(question)
            await db.flush()

        user_message = Message(
            id=uuid.uuid4(),
            conversation_id=conversation.id,
            user_id=user_id,
            role="user",
            content=question,
            citations=None,
            created_at=user_ts,
        )
        assistant_message = Message(
            id=answer.message_id,
            conversation_id=conversation.id,
            user_id=user_id,
            role="assistant",
            content=answer.answer,
            citations=serialize_answer_metadata(answer),
            created_at=assistant_ts,
        )
        db.add(user_message)
        db.add(assistant_message)
        await db.flush()
        citation_rows = build_citation_rows(
            assistant_message.id,
            user_id,
            answer,
            created_at=assistant_ts,
        )
        if citation_rows:
            db.add_all(citation_rows)
        await db.commit()
        return conversation, user_message, assistant_message
    except ConversationNotFoundError:
        await db.rollback()
        raise
    except Exception as exc:
        await db.rollback()
        logger.exception("Failed to persist turn for conversation %s", answer.conversation_id)
        raise ConversationPersistenceError(PERSISTENCE_UNAVAILABLE) from exc


async def list_conversations(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    user_role: str = "user",
) -> list[ConversationSummary]:
    """List the caller's conversations ordered by most recent activity descending."""
    await configure_rls_context(db, user_id, user_role)
    last_activity = func.coalesce(Conversation.updated_at, Conversation.created_at)
    msg_count = (
        select(func.count(Message.id))
        .where(
            Message.conversation_id == Conversation.id,
            Message.user_id == user_id,
        )
        .correlate(Conversation)
        .scalar_subquery()
    )
    result = await db.execute(
        select(Conversation, msg_count.label("message_count"))
        .where(Conversation.user_id == user_id)
        .order_by(last_activity.desc(), Conversation.created_at.desc(), Conversation.id.desc())
    )
    summaries: list[ConversationSummary] = []
    for conv, count in result.all():
        summaries.append(
            ConversationSummary(
                id=conv.id,
                title=conv.title,
                created_at=conv.created_at,
                updated_at=conv.updated_at or conv.created_at,
                message_count=int(count or 0),
            )
        )
    return summaries


async def get_conversation_detail(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    user_role: str = "user",
) -> ConversationDetail:
    """Load one owned conversation and all of its messages in chronological order."""
    conversation = await require_owned_conversation(db, user_id, conversation_id, user_role=user_role)
    role_order = case(
        (Message.role == "user", 0),
        (Message.role == "assistant", 1),
        else_=2,
    )
    msg_result = await db.execute(
        select(Message)
        .where(
            Message.conversation_id == conversation.id,
            Message.user_id == user_id,
        )
        .order_by(Message.created_at.asc(), role_order.asc(), Message.id.asc())
    )
    rows = msg_result.scalars().all()
    cited_doc_ids = [
        source.document_id
        for m in rows
        if m.role == "assistant"
        for source in unpack_message_metadata(m.citations)["sources"]
    ]
    accessible_ids = await _accessible_document_ids(
        db,
        user_id,
        cited_doc_ids,
        user_role=user_role,
    )
    messages = [_to_message_schema(m, accessible_ids=accessible_ids) for m in rows]
    return ConversationDetail(
        id=conversation.id,
        title=conversation.title,
        created_at=conversation.created_at,
        updated_at=conversation.updated_at or conversation.created_at,
        message_count=len(messages),
        messages=messages,
    )


async def delete_conversation(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    *,
    user_role: str = "user",
) -> None:
    """Delete an owned conversation (`fk_messages_conversation_owner` cascades messages)."""
    conversation = await require_owned_conversation(db, user_id, conversation_id, user_role=user_role)
    try:
        await db.delete(conversation)
        await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.exception("Failed to delete conversation %s", conversation_id)
        raise ConversationPersistenceError(PERSISTENCE_UNAVAILABLE) from exc
