
"""Conversation history selection and token budgeting (FR-040 / AL-337–AL-339)."""
from __future__ import annotations

import logging
import math
import re
import uuid
from dataclasses import dataclass
from typing import Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from backend.app.core.config import settings
from backend.app.models.conversation import Message
from backend.app.services.context_window import count_tokens, truncate_to_tokens
from backend.app.services.embedding import embed_texts

logger = logging.getLogger(__name__)

# Approximate allowance for each message's role and formatting.
MESSAGE_OVERHEAD = 4

# "[1]" or "[1, 3]": citation markers of an earlier answer point at that turn's passages,
# not the current ones, so they are dropped before the answer goes back to the model.
_CITATION_MARKER = re.compile(r"\s*\[\d+(?:\s*,\s*\d+)*\]")


def _without_citation_markers(answer: str) -> str:
    return _CITATION_MARKER.sub("", answer)


@dataclass(frozen=True)
class ConversationTurn:
    question: str
    answer: str


def _turn_text(turn: ConversationTurn) -> str:
    return f"User: {turn.question}\nAssistant: {turn.answer}"


def _truncate_history_text(text: str, max_tokens: int) -> str:
    """Truncate at a sentence boundary, falling back to a safe prefix."""
    if max_tokens <= 0:
        return ""

    truncated = truncate_to_tokens(text, max_tokens)
    if truncated:
        return truncated

    # Handle a single long sentence with no usable sentence boundary.
    low, high = 0, len(text)
    best = ""

    while low <= high:
        middle = (low + high) // 2
        candidate = text[:middle].rstrip()

        if candidate and count_tokens(candidate) <= max_tokens:
            best = candidate
            low = middle + 1
        else:
            high = middle - 1

    return best


def _cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or len(a) != len(b):
        return 0.0

    dot = sum(x * y for x, y in zip(a, b))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))

    if not norm_a or not norm_b:
        return 0.0

    return dot / (norm_a * norm_b)


async def _load_turns(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: Optional[uuid.UUID],
) -> list[ConversationTurn]:
    """Load complete user/assistant pairs, oldest first."""
    if conversation_id is None:
        return []

    max_turns = max(1, settings.CONVERSATION_MAX_HISTORY_TURNS)

    rows = (
        await db.execute(
            select(Message.role, Message.content)
            .where(
                Message.conversation_id == conversation_id,
                Message.user_id == user_id,
                Message.role.in_(("user", "assistant")),
            )
            .order_by(Message.created_at.desc(), Message.id.desc())
            .limit(max_turns * 2 + 1)
        )
    ).all()

    turns: list[ConversationTurn] = []
    pending_answer: Optional[str] = None

    for role, content in rows:
        content = content or ""

        if role == "assistant":
            pending_answer = _without_citation_markers(content)
        elif role == "user" and pending_answer is not None:
            turns.append(ConversationTurn(content, pending_answer))
            pending_answer = None

        if len(turns) >= max_turns:
            break

    return list(reversed(turns))


async def _rank_older_turns(
    query: str,
    turns: list[ConversationTurn],
) -> list[ConversationTurn]:
    """Return older turns ranked by semantic similarity to the current query."""
    if not turns:
        return []

    texts = [_turn_text(turn)[:4000] for turn in turns]

    try:
        vectors = await embed_texts([query[:4000], *texts])
    except Exception:
        logger.warning(
            "Conversation history embedding failed; using recent turns only",
            exc_info=True,
        )
        return []

    if len(vectors) != len(texts) + 1:
        logger.warning("Unexpected embedding count; skipping older history ranking")
        return []

    query_vector = vectors[0]

    ranked = [
        ( _cosine_similarity(query_vector, vector), index, turn)
        for index, (turn, vector) in enumerate(zip(turns, vectors[1:]))
    ]

    ranked.sort(key=lambda item: (-item[0], -item[1]))

    limit = max(0, settings.CONVERSATION_MAX_RELEVANT_TURNS)
    return [turn for score, _, turn in ranked[:limit] if score > 0]


def _fit_turn(
    turn: ConversationTurn,
    remaining: int,
) -> tuple[list[dict[str, str]], int]:
    """Fit a complete user/assistant turn within the remaining token budget."""
    available = remaining - (MESSAGE_OVERHEAD * 2)

    if available <= 0:
        return [], 0

    question = turn.question.strip()
    answer = turn.answer.strip()

    if not question or not answer:
        return [], 0

    # Reserve tokens for both messages before truncating either.
    question_tokens = count_tokens(question)
    answer_tokens = count_tokens(answer)

    if question_tokens + answer_tokens <= available:
        fitted_question = question
        fitted_answer = answer
    else:
        # Keep both parts represented, prioritizing the user's question.
        question_budget = max(1, available * 2 // 3)
        answer_budget = available - question_budget

        if answer_budget <= 0:
            return [], 0

        fitted_question = _truncate_history_text(question, question_budget)
        fitted_answer = _truncate_history_text(answer, answer_budget)

        if not fitted_question or not fitted_answer:
            return [], 0

    used = (
        count_tokens(fitted_question)
        + count_tokens(fitted_answer)
        + MESSAGE_OVERHEAD * 2
    )

    if used > remaining:
        return [], 0

    return [
        {"role": "user", "content": fitted_question},
        {"role": "assistant", "content": fitted_answer},
    ], used




async def select_history(
    db: AsyncSession,
    user_id: uuid.UUID,
    conversation_id: Optional[uuid.UUID],
    query: str,
    *,
    semantic: bool = True,
) -> list[dict[str, str]]:
    """Select relevant recent history and enforce its independent token budget."""
    if conversation_id is None:
        return []

    turns = await _load_turns(db, user_id, conversation_id)

    if not turns:
        return []

    recent_count = max(0, settings.CONVERSATION_RECENT_TURNS)
    recent = turns[-recent_count:] if recent_count else []
    older = turns[:-recent_count] if recent_count else turns

    relevant: list[ConversationTurn] = []

    if semantic and older:
        relevant = await _rank_older_turns(query, older)

        # Newest recent turns first, followed by older turns in relevance order.
    recent_start = max(0, len(turns) - recent_count)
    recent_priority = [
        (index, turns[index])
        for index in range(len(turns) - 1, recent_start - 1, -1)
    ]

    older_indices = {id(turn): index for index, turn in enumerate(turns)}
    relevant_priority = [
        (older_indices[id(turn)], turn)
        for turn in relevant
    ]

    priority = recent_priority + relevant_priority

    budget = max(0, settings.CONVERSATION_MAX_CONTEXT_TOKENS)
    used = 0
    selected: list[tuple[int, list[dict[str, str]]]] = []

    for index, turn in priority:
        messages, cost = _fit_turn(turn, budget - used)

        if messages:
            selected.append((index, messages))
            used += cost

        if used >= budget:
            break

    # Restore chronological order for the LLM.
    selected.sort(key=lambda item: item[0])
    history = [message for _, pair in selected for message in pair]

    logger.info(
        "Conversation context: %d turns, approximately %d/%d tokens",
        len(history) // 2,
        used,
        budget,
    )

    return history
