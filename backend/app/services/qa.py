"""Question answering pipeline (FR-028 / AL-286) with balanced 4-mode routing.

Semantic intent classification (`query_intent.route_query`) dispatches each turn to:
- CONVERSATIONAL: ordinary social conversation, assistant identity/usage questions, or safe
  clarification for ambiguous messages (never retrieves documents).
- GENERAL_KNOWLEDGE: everyday factual questions, date/time, math, coding, definitions, and
  general explanations without document retrieval or [n] citation markers.
- DOCUMENT_QUERY: authorized retrieval -> relevance cut -> context window -> strict grounded
  prompt -> local LLM -> citation check -> claim verification -> confidence -> ChatAnswer.
- OUT_OF_SCOPE: controlled refusal response for blocked/prompt-injection inputs or live
  external actions without document retrieval or LLM generation.

Retrieval always goes through query_authorized_chunks / hybrid_search (or query_showcase_chunks
for guests), so only authorized chunks can ever reach any prompt.
"""
from __future__ import annotations

import logging
import re
import time
import uuid
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, AsyncIterator, Optional, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.schemas.chat import ChatAnswer, ChatSource
from backend.app.services import (
    answer_confidence,
    grounded_prompt,
    hybrid_search,
    keyword_search,
    llm,
    multi_doc,
    prompt_injection,
    query_intent,
    source_highlight,
)
from backend.app.services.context_window import Passage, select_passages
from backend.app.services.embedding import embed_query
from backend.app.services.system_settings import get_search_settings
from backend.app.services.vector_store import RetrievedChunk, query_authorized_chunks, query_showcase_chunks

if TYPE_CHECKING:
    from backend.app.services.query_rewriter import Turn

logger = logging.getLogger(__name__)


@dataclass
class PreparedQuestion:
    question: str
    conversation_id: uuid.UUID
    message_id: uuid.UUID
    passages: list[Passage]          # what the model sees, numbered [1]..[n]
    messages: list[dict[str, str]]   # empty when there is nothing relevant to answer from
    injection_detected: bool = False  # FR-051: instruction-like text was removed from a passage
    comparison: bool = False          # EP-06: passages from several documents are compared
    intent: query_intent.QueryIntent = query_intent.QueryIntent.DOCUMENT_QUERY
    direct_answer: Optional[str] = None  # controlled refusal for OUT_OF_SCOPE (zero LLM call)
    needs_clarification: bool = False
    guest_mode: bool = False
    timings_ms: Optional[dict[str, float]] = None

    @property
    def conversational(self) -> bool:
        return self.intent == query_intent.QueryIntent.CONVERSATIONAL


def _to_passage(hit: RetrievedChunk) -> Passage:
    meta = hit.metadata or {}
    page = meta.get("page")
    section = meta.get("section")
    return Passage(
        chunk_id=hit.chroma_id,
        document_id=str(meta.get("document_id", "")),
        document_name=str(meta.get("filename") or meta.get("document_name") or "Document"),
        text=hit.document or "",
        distance=float(hit.distance),
        page=int(page) if isinstance(page, (int, float)) and page else None,
        section=section if isinstance(section, str) and section else None,
        source_type="ocr" if meta.get("source_type") == "ocr" else "text",
    )


async def retrieve(
    db: AsyncSession,
    user_id: uuid.UUID,
    question: str,
    include_public: bool = True,
    include_private: bool = True,
    n_results: int | None = None,
    document_ids: Optional[Sequence[str]] = None,
    fallback_ordered: bool = False,
) -> list[Passage]:
    top_k = n_results or settings.QA_RETRIEVAL_K
    active = get_search_settings()
    if active.is_default:
        sim_threshold = max(0.0, 1.0 - settings.QA_MAX_DISTANCE)
        kw_threshold = settings.QA_HYBRID_MIN_KEYWORD_RELEVANCE
        max_distance = settings.QA_MAX_DISTANCE
    else:
        sim_threshold = active.min_similarity
        kw_threshold = active.min_keyword_relevance
        max_distance = max(0.0, 1.0 - active.min_similarity)

    if active.search_mode == "keyword":
        _, kw_hits = await keyword_search.keyword_search(
            db=db,
            user_id=user_id,
            query=question,
            top_k=top_k,
            include_public=include_public,
            include_private=include_private,
            document_ids=document_ids,
        )
        return [
            _to_passage(
                RetrievedChunk(
                    chroma_id=h.chunk.chroma_id,
                    document=h.chunk.document,
                    metadata=h.chunk.metadata,
                    distance=max(0.0, 1.0 - h.relevance),
                    visibility=h.chunk.visibility,
                )
            )
            for h in kw_hits
            if h.relevance >= kw_threshold and (h.chunk.document or "").strip()
        ]

    vector = await embed_query(question)
    if active.search_mode == "hybrid":
        try:
            hybrid_hits = await hybrid_search.hybrid_search(
                db=db,
                user_id=user_id,
                query=question,
                query_embedding=vector,
                top_k=top_k,
                include_public=include_public,
                include_private=include_private,
                document_ids=document_ids,
                thresholds=hybrid_search.Thresholds(
                    similarity=sim_threshold,
                    keyword=kw_threshold,
                ),
            )
            if hybrid_hits:
                return [
                    _to_passage(
                        RetrievedChunk(
                            chroma_id=h.chunk.chroma_id,
                            document=h.chunk.document,
                            metadata=h.chunk.metadata,
                            distance=max(0.0, 1.0 - h.relevance),
                            visibility=h.chunk.visibility,
                        )
                    )
                    for h in hybrid_hits
                    if (h.chunk.document or "").strip()
                ]
        except Exception as exc:
            logger.warning("Hybrid search failed in qa.retrieve; falling back to vector search: %s", exc)

    hits = await query_authorized_chunks(
        db=db,
        user_id=user_id,
        query_embedding=vector,
        n_results=top_k,
        include_public=include_public,
        include_private=include_private,
        document_ids=document_ids,
    )
    relevant = _relevant(hits, max_distance=max_distance)
    if not relevant and hits and (_is_broad_summary_query(question) or document_ids or fallback_ordered):
        return _ordered_hits(hits, top_k)
    return relevant


_BROAD_SUMMARY_RE = re.compile(
    r"\b(entire\s+file|whole\s+(?:file|document|doc)|story\s+of\s+the\s+(?:file|document)|"
    r"all\s+of\s+the\s+(?:file|document)|full\s+(?:file|document|summary)|"
    r"summarize\s+(?:the\s+)?(?:file|document|it|everything)|"
    r"sample\s+test|show\s+(?:that|this|me)|markdown\s+format|in\s+markdown|test\s+this|"
    r"contents?\s+of|overview|what\s+is\s+in\s+(?:this|the)\s+(?:file|document))\b",
    re.IGNORECASE,
)

_FOLLOWUP_REFORMAT_RE = re.compile(
    r"\b(table|tabular|bullet\s*points?|bullets?|reformat|format\s+(?:it|that|this|as)|"
    r"shorter|simpler|more\s+concise|more\s+detail(?:ed)?|side\s+by\s+side|"
    r"translate|in\s+arabic|in\s+english|rewrite|explain\s+(?:it|that)\s+more)\b",
    re.IGNORECASE,
)


def _is_broad_summary_query(question: str) -> bool:
    return bool(_BROAD_SUMMARY_RE.search(question or ""))


def _is_followup_reformat(question: str) -> bool:
    return bool(_FOLLOWUP_REFORMAT_RE.search(question or ""))


def _last_user_question(history: Sequence[Turn]) -> str | None:
    for turn in reversed(history):
        q = (getattr(turn, "question", None) or "").strip()
        if q:
            return q
    return None


def _ordered_hits(hits: Sequence[RetrievedChunk], limit: int) -> list[Passage]:
    valid = [h for h in hits if (h.document or "").strip()]
    valid.sort(
        key=lambda h: (
            str((h.metadata or {}).get("document_id") or ""),
            int((h.metadata or {}).get("page") or 0),
            int((h.metadata or {}).get("chunk_index") or 0),
        )
    )
    return [_to_passage(h) for h in valid[:limit]]


def _relevant(hits: Sequence[RetrievedChunk], *, max_distance: float | None = None) -> list[Passage]:
    cutoff = settings.QA_MAX_DISTANCE if max_distance is None else max_distance
    relevant = [h for h in hits if h.distance < cutoff and (h.document or "").strip()]
    return [_to_passage(h) for h in relevant]


def _merge_timings(base: Optional[dict[str, float]], **extra: float) -> dict[str, float]:
    merged = dict(base) if base else {}
    for key, value in extra.items():
        merged[key] = round(float(value), 1)
    return merged


def prepare_conversational(
    question: str,
    conversation_id: uuid.UUID | None = None,
    *,
    history: Sequence[Turn] = (),
    guest_mode: bool = False,
    needs_clarification: bool = False,
    timings_ms: Optional[dict[str, float]] = None,
    inventory: Optional[query_intent.DocumentInventory] = None,
) -> PreparedQuestion:
    """Ordinary conversation, system-capability questions, or safe clarification (no retrieval)."""
    return PreparedQuestion(
        question=question,
        conversation_id=conversation_id or uuid.uuid4(),
        message_id=uuid.uuid4(),
        passages=[],
        messages=grounded_prompt.build_conversational_messages(
            question,
            settings.LLM_MODEL,
            history=history,
            guest_mode=guest_mode,
            needs_clarification=needs_clarification,
            inventory=inventory,
        ),
        intent=query_intent.QueryIntent.CONVERSATIONAL,
        needs_clarification=needs_clarification,
        guest_mode=guest_mode,
        timings_ms=timings_ms,
    )


def prepare_general_knowledge(
    question: str,
    conversation_id: uuid.UUID | None = None,
    *,
    history: Sequence[Turn] = (),
    guest_mode: bool = False,
    timings_ms: Optional[dict[str, float]] = None,
) -> PreparedQuestion:
    """Everyday factual/date/math/coding questions answered without document retrieval."""
    return PreparedQuestion(
        question=question,
        conversation_id=conversation_id or uuid.uuid4(),
        message_id=uuid.uuid4(),
        passages=[],
        messages=grounded_prompt.build_general_messages(
            question,
            settings.LLM_MODEL,
            history=history,
            guest_mode=guest_mode,
        ),
        intent=query_intent.QueryIntent.GENERAL_KNOWLEDGE,
        guest_mode=guest_mode,
        timings_ms=timings_ms,
    )


def prepare_out_of_scope(
    question: str,
    conversation_id: uuid.UUID | None = None,
    *,
    guest_mode: bool = False,
    timings_ms: Optional[dict[str, float]] = None,
) -> PreparedQuestion:
    """Controlled refusal for OUT_OF_SCOPE requests: never retrieves and never invokes answer LLM."""
    return PreparedQuestion(
        question=question,
        conversation_id=conversation_id or uuid.uuid4(),
        message_id=uuid.uuid4(),
        passages=[],
        messages=[],
        intent=query_intent.QueryIntent.OUT_OF_SCOPE,
        direct_answer=grounded_prompt.out_of_scope_message(question, guest_mode=guest_mode),
        guest_mode=guest_mode,
        timings_ms=timings_ms,
    )


async def prepare_showcase(
    db: AsyncSession,
    question: str,
    *,
    decision: Optional[query_intent.IntentDecision] = None,
) -> PreparedQuestion:
    """Landing page guests: balanced 4-mode routing scoped to showcase documents (guest RLS context)."""
    if decision is None:
        decision = await query_intent.route_query(db, None, question, guest_mode=True)
    base_timings = _merge_timings(None, router_ms=decision.took_ms)

    if decision.intent == query_intent.QueryIntent.CONVERSATIONAL:
        return prepare_conversational(
            question,
            guest_mode=True,
            needs_clarification=decision.needs_clarification,
            timings_ms=base_timings,
        )
    if decision.intent == query_intent.QueryIntent.GENERAL_KNOWLEDGE:
        return prepare_general_knowledge(
            question,
            guest_mode=True,
            timings_ms=base_timings,
        )
    if decision.intent == query_intent.QueryIntent.OUT_OF_SCOPE:
        return prepare_out_of_scope(question, guest_mode=True, timings_ms=base_timings)

    fetch = settings.QA_MULTIDOC_FETCH if multi_doc.is_comparison(question) else settings.QA_RETRIEVAL_K
    t0 = time.perf_counter()
    vector = await embed_query(question)
    hits = await query_showcase_chunks(db=db, query_embedding=vector, n_results=fetch)
    retrieval_ms = (time.perf_counter() - t0) * 1000
    prepared = prepare_from_passages(question, _relevant(hits))
    prepared.timings_ms = _merge_timings(base_timings, retrieval_ms=retrieval_ms)
    return prepared


async def prepare(
    db: AsyncSession,
    user_id: uuid.UUID,
    question: str,
    conversation_id: uuid.UUID | None = None,
    include_public: bool = True,
    include_private: bool = True,
    *,
    decision: Optional[query_intent.IntentDecision] = None,
    history: Sequence[Turn] = (),
) -> PreparedQuestion:
    if decision is None:
        decision = await query_intent.route_query(
            db,
            user_id,
            question,
            history=history,
            include_public=include_public,
            include_private=include_private,
        )
    base_timings = _merge_timings(None, router_ms=decision.took_ms)

    if decision.intent == query_intent.QueryIntent.CONVERSATIONAL:
        return prepare_conversational(
            question,
            conversation_id,
            history=history,
            needs_clarification=decision.needs_clarification,
            timings_ms=base_timings,
            inventory=decision.inventory,
        )
    if decision.intent == query_intent.QueryIntent.GENERAL_KNOWLEDGE:
        # Document-first RAG guard: the intent router only sees filenames, not document contents.
        # If the user's accessible documents actually contain strong matching evidence (e.g. a
        # literal quote like "Alice was beginning to get very tired"), answer from their documents.
        if (include_public or include_private) and (
            decision.inventory is None or decision.inventory.has_documents
        ):
            t0 = time.perf_counter()
            doc_hits = await retrieve(
                db,
                user_id,
                question,
                include_public,
                include_private,
                n_results=settings.QA_RETRIEVAL_K,
            )
            retrieval_ms = (time.perf_counter() - t0) * 1000
            if doc_hits:
                candidate = prepare_from_passages(question, doc_hits, conversation_id)
                if candidate.messages:
                    candidate.timings_ms = _merge_timings(base_timings, retrieval_ms=retrieval_ms)
                    return candidate
        return prepare_general_knowledge(
            question,
            conversation_id,
            history=history,
            timings_ms=base_timings,
        )
    if decision.intent == query_intent.QueryIntent.OUT_OF_SCOPE:
        return prepare_out_of_scope(question, conversation_id, timings_ms=base_timings)

    mentioned_ids, cleaned_question, has_priv, has_pub = await query_intent.resolve_mentioned_documents(
        db, user_id, question
    )
    eff_include_private = include_private or has_priv
    eff_include_public = include_public or has_pub
    target_ids = list(mentioned_ids)
    search_query = decision.retrieval_query(cleaned_question if mentioned_ids else question)

    # A follow-up ("put that in a table") carries no retrieval keywords of its own: it refers to
    # the previous turn, so retrieval continues on that turn's question and documents.
    is_followup = bool(history) and not mentioned_ids and (
        (decision.uses_history and decision.reason != "disabled") or _is_followup_reformat(question)
    )
    prev_q = _last_user_question(history) if is_followup else None
    if prev_q:
        prev_ids, prev_cleaned, prev_priv, prev_pub = await query_intent.resolve_mentioned_documents(
            db, user_id, prev_q
        )
        target_ids = prev_ids
        eff_include_private = eff_include_private or prev_priv
        eff_include_public = eff_include_public or prev_pub
        if not decision.standalone_query:
            search_query = f"{prev_cleaned}\n{question}"

    is_comp = multi_doc.is_comparison(search_query)
    fetch = settings.QA_MULTIDOC_FETCH if is_comp else settings.QA_RETRIEVAL_K
    t0 = time.perf_counter()
    if is_comp and len(target_ids) == 1:
        # User asked to compare one named document against "other documents":
        # fetch passages from the named document AND from all accessible documents.
        named_hits = await retrieve(
            db,
            user_id,
            search_query,
            eff_include_public,
            eff_include_private,
            n_results=max(2, fetch // 2),
            document_ids=target_ids,
        )
        all_hits = await retrieve(
            db,
            user_id,
            search_query,
            eff_include_public,
            eff_include_private,
            n_results=fetch,
            document_ids=None,
            fallback_ordered=True,
        )
        seen_ids = {p.chunk_id for p in named_hits}
        found = list(named_hits) + [p for p in all_hits if p.chunk_id not in seen_ids]
    else:
        found = await retrieve(
            db,
            user_id,
            search_query,
            eff_include_public,
            eff_include_private,
            n_results=fetch,
            document_ids=target_ids or None,
            fallback_ordered=is_comp,
        )
    retrieval_ms = (time.perf_counter() - t0) * 1000
    prompt_question = search_query
    if is_followup and question.strip().lower() not in search_query.lower():
        prompt_question = f"{search_query}\n\nFollow-up instruction (follow this format/request): {question.strip()}"
    prepared = prepare_from_passages(
        prompt_question,
        found,
        conversation_id,
        explicit_document=bool(target_ids) or is_comp,
        history=history if is_followup else (),
    )
    prepared.timings_ms = _merge_timings(base_timings, retrieval_ms=retrieval_ms)
    return prepared


def prepare_from_passages(
    question: str,
    found: list[Passage],
    conversation_id: uuid.UUID | None = None,
    *,
    explicit_document: bool = False,
    history: Sequence[Turn] = (),
) -> PreparedQuestion:
    """Everything after retrieval (shared by the API and the evaluation harness, FR-052-FR-056)."""
    comparison = multi_doc.is_comparison(question)
    found, injected = _remove_injected_instructions(found)
    if comparison and multi_doc.document_count(found) >= 2:
        found = multi_doc.per_document(found)  # FR-033: top passages per document
    else:
        comparison = False
        found = found[: settings.QA_RETRIEVAL_K]
        if found and not explicit_document:  # distractors far behind the best match only confuse a small model
            best_dist = min(p.distance for p in found)
            found = [p for p in found if p.distance <= best_dist + settings.QA_RELATIVE_MARGIN]
    passages = select_passages(found, settings.QA_MAX_CONTEXT_TOKENS)
    enough = bool(passages) if explicit_document else evidence_is_sufficient(passages)
    messages = (
        grounded_prompt.build_messages(
            question, passages, settings.LLM_MODEL, comparison=comparison, history=history
        )
        if enough
        else []
    )
    return PreparedQuestion(
        question=question,
        conversation_id=conversation_id or uuid.uuid4(),
        message_id=uuid.uuid4(),
        passages=passages,
        messages=messages,
        injection_detected=injected,
        comparison=comparison,
        intent=query_intent.QueryIntent.DOCUMENT_QUERY,
    )


def _remove_injected_instructions(passages: list[Passage]) -> tuple[list[Passage], bool]:
    """FR-051: strip instruction-like sentences from document text before it reaches the model."""
    cleaned, injected = [], False
    for passage in passages:
        result = prompt_injection.clean_passage(passage.text)
        if result.removed:
            injected = True
            logger.warning("Removed %d instruction-like sentence(s) from chunk %s", result.removed, passage.chunk_id)
        if result.text.strip():
            cleaned.append(replace(passage, text=result.text))
    return cleaned, injected


def evidence_is_sufficient(passages: Sequence[Passage]) -> bool:
    """FR-048: answer only with enough relevant passages, or a single strong one."""
    if not passages:
        return False
    if len(passages) >= settings.QA_MIN_EVIDENCE_CHUNKS:
        return True
    return min(p.distance for p in passages) <= settings.QA_STRONG_EVIDENCE_DISTANCE


def _source(marker: int, passage: Passage) -> ChatSource:
    return ChatSource(
        marker=marker,
        document_id=passage.document_id,
        document_name=passage.document_name,
        page=passage.page,
        section=passage.section,
        source_type="ocr" if passage.source_type == "ocr" else "text",
        text=passage.text,
        score=round(answer_confidence.similarity(passage.distance), 4),
    )


def insufficient_answer(prepared: PreparedQuestion) -> ChatAnswer:
    return ChatAnswer(
        conversation_id=prepared.conversation_id,
        message_id=prepared.message_id,
        answer=grounded_prompt.INSUFFICIENT_MESSAGE,
        sources=[],
        insufficient=True,
        intent=prepared.intent.value,
        answer_source="refusal",
        timings_ms=prepared.timings_ms,
    )


def _conversational_fallback(prepared: PreparedQuestion) -> str:
    if prepared.needs_clarification:
        return (
            grounded_prompt.GUEST_CLARIFICATION_REPLY
            if prepared.guest_mode
            else grounded_prompt.DEFAULT_CLARIFICATION_REPLY
        )
    return grounded_prompt.DEFAULT_CONVERSATIONAL_REPLY


def finalize(prepared: PreparedQuestion, raw_answer: str) -> ChatAnswer:
    """Turn the model's raw text into the API answer: markers checked, sources, confidence."""
    text = grounded_prompt.strip_reasoning(raw_answer)
    if text.strip() != grounded_prompt.INSUFFICIENT_MARKER:
        text = grounded_prompt.strip_marker(text)

    if prepared.intent == query_intent.QueryIntent.OUT_OF_SCOPE:
        controlled = grounded_prompt.out_of_scope_message(
            prepared.question,
            guest_mode=prepared.guest_mode,
        )
        return ChatAnswer(
            conversation_id=prepared.conversation_id,
            message_id=prepared.message_id,
            answer=controlled,
            sources=[],
            insufficient=False,
            uncertain=False,
            uncertain_reason=None,
            intent=prepared.intent.value,
            answer_source="refusal",
            timings_ms=prepared.timings_ms,
        )

    if prepared.intent == query_intent.QueryIntent.CONVERSATIONAL:
        text = grounded_prompt.drop_invalid_markers(text, 0).strip()
        if not text or grounded_prompt.is_insufficient(text):
            text = _conversational_fallback(prepared)
        return ChatAnswer(
            conversation_id=prepared.conversation_id,
            message_id=prepared.message_id,
            answer=text,
            sources=[],
            insufficient=False,
            uncertain=False,
            uncertain_reason=None,
            intent=prepared.intent.value,
            answer_source="conversational",
            timings_ms=prepared.timings_ms,
        )

    if prepared.intent == query_intent.QueryIntent.GENERAL_KNOWLEDGE:
        text = grounded_prompt.drop_invalid_markers(text, 0).strip()
        if not text or grounded_prompt.is_insufficient(text):
            text = grounded_prompt.DEFAULT_GENERAL_REPLY
        return ChatAnswer(
            conversation_id=prepared.conversation_id,
            message_id=prepared.message_id,
            answer=text,
            sources=[],
            insufficient=False,
            uncertain=False,
            uncertain_reason=None,
            intent=prepared.intent.value,
            answer_source="general",
            timings_ms=prepared.timings_ms,
        )

    if not prepared.passages or not text or grounded_prompt.is_insufficient(text):
        return insufficient_answer(prepared)

    n = len(prepared.passages)
    text = grounded_prompt.drop_invalid_markers(text, n).strip()
    markers = grounded_prompt.cited_markers(text, n)
    # An answer without valid citations is still shown, with every passage it was given.
    supporting = markers or list(range(1, n + 1))
    sources = [_source(m, prepared.passages[m - 1]) for m in supporting]
    confidence = answer_confidence.assess([prepared.passages[m - 1].distance for m in supporting])
    uncertain, reason = confidence.uncertain, confidence.reason
    if not markers:
        logger.info("Answer %s has no valid citations", prepared.message_id)
        uncertain = True
        reason = "The answer did not include explicit source citations."
    return ChatAnswer(
        conversation_id=prepared.conversation_id,
        message_id=prepared.message_id,
        answer=text,
        sources=sources,
        uncertain=uncertain,
        uncertain_reason=reason,
        intent=prepared.intent.value,
        answer_source="documents",
        timings_ms=prepared.timings_ms,
    )


async def complete_answer(prepared: PreparedQuestion, raw_answer: str) -> ChatAnswer:
    """finalize() plus mode-appropriate security and EP-06 comparison."""
    result = finalize(prepared, raw_answer)
    result.injection_detected = prepared.injection_detected

    if prepared.intent == query_intent.QueryIntent.OUT_OF_SCOPE:
        return result

    if prepared.intent == query_intent.QueryIntent.CONVERSATIONAL:
        if prompt_injection.answer_is_compromised(result.answer):
            logger.warning("Answer %s withheld: looks like injected output", prepared.message_id)
            return _updated(
                result,
                answer=_conversational_fallback(prepared),
                sources=[],
                answer_source="refusal",
            )
        return result

    if prepared.intent == query_intent.QueryIntent.GENERAL_KNOWLEDGE:
        if prompt_injection.answer_is_compromised(result.answer):
            logger.warning("Answer %s withheld: looks like injected output", prepared.message_id)
            return _updated(
                result,
                answer=grounded_prompt.DEFAULT_GENERAL_REPLY,
                sources=[],
                answer_source="refusal",
            )
        return result

    analysis = await multi_doc.compare(prepared.passages) if prepared.comparison else None
    if result.insufficient:
        # A small model often declines "do they agree?" although the analysis has the answer.
        if _usable(analysis):
            return _comparison_summary(prepared, result, analysis)
        return result
    if prompt_injection.answer_is_compromised(result.answer):
        logger.warning("Answer %s withheld: looks like injected output", prepared.message_id)
        return _updated(
            result,
            answer=prompt_injection.REFUSAL,
            sources=[],
            uncertain=True,
            uncertain_reason=prompt_injection.REFUSAL,
            injection_detected=True,
            answer_source="refusal",
        )
    supporting = [s.marker for s in result.sources]
    comparison = None
    final_text = result.answer
    if analysis is not None:
        final_text = _name_documents(final_text, prepared.passages)
        comparison = _comparison_dict(analysis)
    return _updated(
        result,
        comparison=comparison,
        answer=final_text,
        sources=[_source(m, prepared.passages[m - 1]).model_dump() for m in supporting],
    )


def _usable(analysis) -> bool:
    return analysis is not None and analysis.relation in ("agree", "differ", "contradict") and bool(analysis.pairs)


def _comparison_dict(analysis) -> dict:
    return {"relation": analysis.relation, "documents": analysis.documents, "pairs": [vars(p) for p in analysis.pairs]}


def _comparison_summary(prepared: PreparedQuestion, result: ChatAnswer, analysis) -> ChatAnswer:
    """FR-035: answer a comparison from its analysis, quoting both documents with citations."""
    text, markers = multi_doc.summary(analysis, prepared.passages)
    return _updated(
        result,
        answer=text,
        insufficient=False,
        sources=[_source(m, prepared.passages[m - 1]).model_dump() for m in markers],
        comparison=_comparison_dict(analysis),
        uncertain=False,
        uncertain_reason=None,
    )


def _name_documents(text: str, passages: Sequence[Passage]) -> str:
    """Comparison prompts label documents A, B...; users see the real document names."""
    letters = multi_doc.document_letters(passages)
    names = {
        letter: next(p.document_name for p in passages if p.document_id == doc)
        for doc, letter in letters.items()
    }
    for letter, name in names.items():
        # Avoid doubling when the model wrote "Document A (filename)" or "Document A: filename"
        text = re.sub(
            rf"\bDocument {re.escape(letter)}\s*\(\s*{re.escape(name)}\s*\)",
            name,
            text,
        )
        text = re.sub(
            rf"\bDocument {re.escape(letter)}\b",
            name,
            text,
        )
    return text


def _updated(result: ChatAnswer, **changes) -> ChatAnswer:
    """A validated copy (model_copy would skip validation of nested sources/claims)."""
    return ChatAnswer.model_validate({**result.model_dump(), **changes})


async def answer(prepared: PreparedQuestion) -> ChatAnswer:
    started = time.perf_counter()
    if prepared.direct_answer is not None:
        result = source_highlight.with_highlights(await complete_answer(prepared, prepared.direct_answer))
    elif not prepared.messages:
        result = insufficient_answer(prepared)
    else:
        result = source_highlight.with_highlights(await complete_answer(prepared, await llm.complete(prepared.messages)))
    total_ms = (time.perf_counter() - started) * 1000
    result.timings_ms = _merge_timings(prepared.timings_ms, total_ms=total_ms)
    return result


async def stream_answer(prepared: PreparedQuestion) -> AsyncIterator[tuple[str, object]]:
    """Yield ("token", text) pieces, then ("done", ChatAnswer).

    Text that could be the start of the INSUFFICIENT marker is held back on document queries,
    so the marker itself is never streamed to the user.
    """
    started = time.perf_counter()
    if prepared.direct_answer is not None:
        final = source_highlight.with_highlights(await complete_answer(prepared, prepared.direct_answer))
        total_ms = (time.perf_counter() - started) * 1000
        final.timings_ms = _merge_timings(prepared.timings_ms, ttft_ms=total_ms, total_ms=total_ms)
        yield "token", final.answer
        yield "done", final
        return
    if not prepared.messages:
        final = insufficient_answer(prepared)
        final.timings_ms = _merge_timings(prepared.timings_ms, total_ms=(time.perf_counter() - started) * 1000)
        yield "done", final
        return

    hold_insufficient = prepared.intent == query_intent.QueryIntent.DOCUMENT_QUERY
    marker = grounded_prompt.INSUFFICIENT_MARKER
    pieces: list[str] = []
    pending = ""
    deciding = True
    ttft_ms: Optional[float] = None

    async for piece in llm.stream(prepared.messages):
        pieces.append(piece)
        if not deciding:
            if ttft_ms is None:
                ttft_ms = (time.perf_counter() - started) * 1000
            yield "token", piece
            continue
        pending += piece
        head = pending.lstrip()
        # A reasoning block is never shown: hold it until it closes, then drop it.
        if "<think>".startswith(head[:7].lower()) and head:
            if "</think>" not in head.lower():
                continue
            pending = grounded_prompt.strip_reasoning(pending)
            head = pending.lstrip()
            if not head:
                continue
        if hold_insufficient and (marker.startswith(head) or head.startswith(marker)):
            continue  # could still be (or is) the marker: keep holding
        deciding = False
        if ttft_ms is None:
            ttft_ms = (time.perf_counter() - started) * 1000
        yield "token", pending
    # The final answer is authoritative (clients replace the streamed text with it).
    final = source_highlight.with_highlights(await complete_answer(prepared, "".join(pieces)))
    total_ms = (time.perf_counter() - started) * 1000
    extra = {"total_ms": total_ms}
    if ttft_ms is not None:
        extra["ttft_ms"] = ttft_ms
    final.timings_ms = _merge_timings(prepared.timings_ms, **extra)
    yield "done", final


def sources_preview(passages: Sequence[Passage]) -> list[ChatSource]:
    """All passages the model was given, numbered as in the prompt (debug / UI preview)."""
    return [_source(i, p) for i, p in enumerate(passages, start=1)]
