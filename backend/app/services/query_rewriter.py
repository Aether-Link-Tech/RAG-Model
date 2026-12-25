"""Query interpretation and rewriting (FR-029).

Before retrieval, a follow-up such as "Tell me about it" or "What about its price?" is
rewritten into a standalone question using the last turns of the conversation and the
names of the documents those turns cited.

Rules:
- Only follow-ups are rewritten: the conversation must have history and the question must
  look incomplete (it refers back, or is very short). Other questions skip the LLM entirely.
- The rewrite has a hard time budget (REWRITE_TIMEOUT_MS, default 500 ms). On timeout,
  LLM error or an unusable result, the original question is used.
- History is read only for the caller's own conversation (user_id and RLS).
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from dataclasses import dataclass
from typing import Optional, Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.models.conversation import Message
from backend.app.services import llm
from backend.app.services.grounded_prompt import no_think_suffix, strip_reasoning
from backend.app.services.keyword_tokenizer import tokenize

logger = logging.getLogger(__name__)

# Words that point back to something said earlier.
_REFERRING = re.compile(
    r"\b(it|its|it's|itself|this|that|these|those|they|them|their|theirs|he|him|his|she|her|hers"
    r"|there|then|one|ones|same|former|latter|above|previous|also|else|elsewhere)\b",
    re.IGNORECASE,
)
_FOLLOW_UP_START = re.compile(r"^\s*(and|but|so|or|what about|how about|why|what else|more)\b", re.IGNORECASE)

SYSTEM_PROMPT = (
    "You rewrite a user's follow-up question into one standalone question for a document search.\n"
    "Replace pronouns and vague words with the specific names, entities or topics from the conversation.\n"
    "Do not answer the question. Do not add facts that are not in the conversation.\n"
    "If the question is already standalone, return it unchanged.\n"
    "Output ONLY the rewritten question on a single line. No explanation, no preamble, "
    "no label, no quotes, no notes."
)


@dataclass(frozen=True)
class Turn:
    question: str
    answer: str
    documents: tuple[str, ...] = ()
    intent: Optional[str] = None


@dataclass(frozen=True)
class RewriteResult:
    query: str  # what retrieval should use
    rewritten: bool
    reason: str  # rewritten | not_needed | no_history | disabled | timeout | failed | unusable
    took_ms: float = 0.0


def needs_rewrite(question: str, has_history: bool, *, intent: Optional[str] = None) -> bool:
    if not has_history:
        return False
    if intent in ("conversational", "out_of_scope"):
        return False
    if _REFERRING.search(question) or _FOLLOW_UP_START.search(question):
        return True
    stripped = (question or "").strip()
    return stripped.endswith("?") and len(tokenize(stripped)) <= 2  # e.g. "Price?", "And Germany?"


async def recent_turns(
    db: AsyncSession, user_id: uuid.UUID, conversation_id: Optional[uuid.UUID], limit: int
) -> list[Turn]:
    """The last `limit` question/answer pairs of the caller's own conversation, oldest first."""
    if conversation_id is None or limit < 1:
        return []
    rows = (
        await db.execute(
            select(Message.role, Message.content, Message.citations)
            .where(Message.conversation_id == conversation_id, Message.user_id == user_id)
            .order_by(Message.created_at.desc())
            .limit(limit * 2 + 1)
        )
    ).all()
    turns: list[Turn] = []
    pending_answer: Optional[tuple[str, tuple[str, ...], Optional[str]]] = None
    for role, content, citations in rows:  # newest first
        if role == "assistant":
            pending_answer = (content or "", _document_names(citations), _turn_intent(citations))
        elif role == "user" and pending_answer is not None:
            turns.append(Turn(content or "", pending_answer[0], pending_answer[1], pending_answer[2]))
            pending_answer = None
        if len(turns) == limit:
            break
    return list(reversed(turns))


def _turn_intent(citations) -> Optional[str]:
    if isinstance(citations, dict):
        intent = citations.get("intent")
        if isinstance(intent, str) and intent.strip():
            return intent.strip().lower()
    return None


def _document_names(citations) -> tuple[str, ...]:
    sources = citations.get("sources", []) if isinstance(citations, dict) else citations or []
    names = []
    for source in sources if isinstance(sources, list) else []:
        name = source.get("document_name") if isinstance(source, dict) else None
        if isinstance(name, str) and name and name not in names:
            names.append(name)
    return tuple(names)


def build_messages(question: str, turns: Sequence[Turn]) -> list[dict[str, str]]:
    lines = []
    for turn in turns:
        lines.append(f"User: {turn.question.strip()}")
        answer = turn.answer.strip().replace("\n", " ")
        lines.append(f"Assistant: {answer[: settings.REWRITE_ANSWER_CHARS]}")
        if turn.documents:
            lines.append(f"(Documents used: {', '.join(turn.documents)})")
    conversation = "\n".join(lines)
    user = (
        f"<conversation>\n{conversation}\n</conversation>\n\n"
        f"Follow-up question: {question.strip()}\n\nStandalone question:"
        f"{no_think_suffix(settings.LLM_MODEL)}"
    )
    return [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user}]


def clean_rewrite(raw: str, original: str) -> Optional[str]:
    """The model's reply as one question, or None when it is unusable."""
    text = strip_reasoning(raw or "").strip()
    text = text.splitlines()[0].strip() if text else ""
    text = re.sub(r"^(standalone question|rewritten question|question)\s*:\s*", "", text, flags=re.IGNORECASE)
    text = text.strip().strip('"').strip("'").strip()
    if not text or len(text) > max(settings.REWRITE_MAX_CHARS, len(original)) or len(text) > 4000:
        return None
    return text


async def rewrite(
    db: AsyncSession, user_id: uuid.UUID, conversation_id: Optional[uuid.UUID], question: str
) -> RewriteResult:
    if not settings.REWRITE_ENABLED:
        return RewriteResult(question, False, "disabled")
    started = time.perf_counter()

    def done(query: str, rewritten: bool, reason: str) -> RewriteResult:
        return RewriteResult(query, rewritten, reason, round((time.perf_counter() - started) * 1000, 1))

    turns = await recent_turns(db, user_id, conversation_id, settings.REWRITE_HISTORY_TURNS)
    if not needs_rewrite(question, bool(turns)):
        return done(question, False, "not_needed" if turns else "no_history")

    def logged(result: RewriteResult) -> RewriteResult:
        """One log line per LLM rewrite, so the 500 ms target can be measured on the server."""
        outcome = "fallback" if result.reason in ("timeout", "failed", "unusable") else "finished"
        logger.info(
            "Query rewrite %s: reason=%s took_ms=%.1f budget_ms=%d",
            outcome, result.reason, result.took_ms, settings.REWRITE_TIMEOUT_MS,
        )
        return result

    try:
        raw = await asyncio.wait_for(
            llm.complete(
                build_messages(question, turns),
                retries=0,
                options={"num_predict": settings.REWRITE_NUM_PREDICT},
                keep_alive=settings.REWRITE_KEEP_ALIVE,
            ),
            timeout=settings.REWRITE_TIMEOUT_MS / 1000,
        )
    except asyncio.TimeoutError:
        return logged(done(question, False, "timeout"))
    except Exception:  # LLM down or any error: never block the answer
        logger.warning("Query rewrite failed; using the original question", exc_info=True)
        return logged(done(question, False, "failed"))

    standalone = clean_rewrite(raw, question)
    if standalone is None:
        return logged(done(question, False, "unusable"))
    reason = "rewritten" if standalone != question else "not_needed"
    return logged(done(standalone, standalone != question, reason))
