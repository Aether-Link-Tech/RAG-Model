"""Question answering pipeline (FR-028 / AL-286) with strict 3-mode document-focused routing.

Semantic intent classification (`query_intent.route_query`) dispatches each turn strictly to:
- CONVERSATIONAL: ordinary social conversation, assistant identity/usage questions, or safe
  clarification for ambiguous messages (never retrieves documents, never answers general facts).
- DOCUMENT_QUERY: authorized retrieval -> relevance cut -> context window -> strict grounded
  prompt -> local LLM -> citation check -> claim verification -> confidence -> ChatAnswer.
- OUT_OF_SCOPE: controlled refusal response without document retrieval or general-knowledge
  LLM generation.

Retrieval always goes through query_authorized_chunks / hybrid_search (or query_showcase_chunks
for guests), so only authorized chunks can ever reach any prompt.
"""
from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, AsyncIterator, Optional, Sequence

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.models.document import Document
from backend.app.schemas.chat import ChatAnswer, ChatSource
from backend.app.services import (
    answer_confidence,
    answer_verification,
    conversation_context,
    grounded_prompt,
    hybrid_search,
    llm,
    multi_doc,
    prompt_injection,
    query_intent,
    source_highlight,
)
from backend.app.services.context_window import Passage, select_passages
from backend.app.services.embedding import embed_query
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


def _mentions(question: str, filename: str) -> bool:
    """The question names this file: its full name, or its name without the extension."""
    text = " ".join(question.lower().split())
    name = " ".join(filename.lower().split())
    stem = name.rsplit(".", 1)[0] if "." in name else name
    return bool(name) and (name in text or (len(stem) >= 4 and stem in text))


async def named_documents(
    db: AsyncSession,
    user_id: uuid.UUID,
    question: str,
    include_public: bool = True,
    include_private: bool = True,
) -> list[str]:
    """Ids of the caller's readable indexed documents that the question names by filename.

    "Summarize the key points in notes.txt" must search notes.txt even when its text shares
    no words with the question (the chat's own starter prompts are worded like this).
    """
    if not include_public and not include_private:
        return []
    own_private = and_(Document.user_id == user_id, Document.visibility == "private")
    if include_private and include_public:
        readable = or_(own_private, Document.visibility == "public")
    elif include_private:
        readable = own_private
    else:
        readable = Document.visibility == "public"
    try:
        rows = (
            await db.execute(
                select(Document.id, Document.filename)
                .where(Document.status == "indexed", readable)
                .order_by(Document.created_at.desc())
                .limit(500)
            )
        ).all()
    except Exception:
        logger.warning("Could not list documents to match names in the question", exc_info=True)
        return []
    return [str(doc_id) for doc_id, filename in rows if filename and _mentions(question, filename)]


async def retrieve_from_documents(
    db: AsyncSession,
    user_id: uuid.UUID,
    question: str,
    document_ids: Sequence[str],
    include_public: bool = True,
    include_private: bool = True,
    n_results: int | None = None,
) -> list[Passage]:
    """Best passages of the documents the question names, without the distance cut-off:
    the user said which file to read. Authorization is the same as for every search (AL-128)."""
    vector = await embed_query(question)
    hits = await query_authorized_chunks(
        db=db,
        user_id=user_id,
        query_embedding=vector,
        n_results=n_results or settings.QA_RETRIEVAL_K,
        include_public=include_public,
        include_private=include_private,
        document_ids=list(document_ids),
    )
    return [_to_passage(h) for h in hits if (h.document or "").strip()]


# A question about a picture rather than about its words: "what does the image say",
# "explain the diagram". "figure out" is a verb, not a figure.
_IMAGE_REFERENCE = re.compile(
    r"\b(?:images?|pictures?|pics?|photos?|photographs?|screen\s?shots?|diagrams?|"
    r"figures?(?!\s+out\b)|charts?|graphs?|flow\s?charts?|infographics?|illustrations?|"
    r"drawings?|scans?|scanned|posters?|snapshots?)\b",
    re.IGNORECASE,
)


def refers_to_image(question: str) -> bool:
    return bool(_IMAGE_REFERENCE.search(question or ""))


async def own_documents(
    db: AsyncSession,
    user_id: uuid.UUID,
    include_public: bool = True,
    include_private: bool = True,
    limit: int = 200,
) -> list[str]:
    """Ids of the caller's own indexed documents, newest first, within the chat's scope."""
    if include_private and include_public:
        scope = Document.user_id == user_id
    elif include_private:
        scope = and_(Document.user_id == user_id, Document.visibility == "private")
    elif include_public:
        scope = and_(Document.user_id == user_id, Document.visibility == "public")
    else:
        return []
    try:
        rows = (
            await db.execute(
                select(Document.id)
                .where(Document.status == "indexed", scope)
                .order_by(Document.created_at.desc())
                .limit(limit)
            )
        ).all()
    except Exception:
        logger.warning("Could not list the caller's documents for an image question", exc_info=True)
        return []
    return [str(doc_id) for (doc_id,) in rows]


async def retrieve_from_images(
    db: AsyncSession,
    user_id: uuid.UUID,
    question: str,
    include_public: bool = True,
    include_private: bool = True,
    n_results: int | None = None,
) -> list[Passage]:
    """Best text read from images (OCR chunks) in the caller's own documents.

    Used when a question is about "the image" or "the diagram" and the normal search found
    too little: OCR text holds only the words in the picture, so such a question shares few
    words with it. Like a named file, the user said what to read, so there is no distance
    cut-off; only the caller's own uploads are searched, and authorization is the same as for
    every search (AL-128).
    """
    document_ids = await own_documents(db, user_id, include_public, include_private)
    if not document_ids:
        return []
    vector = await embed_query(question)
    hits = await query_authorized_chunks(
        db=db,
        user_id=user_id,
        query_embedding=vector,
        n_results=n_results or settings.QA_RETRIEVAL_K,
        include_public=include_public,
        include_private=include_private,
        document_ids=document_ids,
        source_type="ocr",
    )
    return [_to_passage(h) for h in hits if (h.document or "").strip()]


async def retrieve(
    db: AsyncSession,
    user_id: uuid.UUID,
    question: str,
    include_public: bool = True,
    include_private: bool = True,
    n_results: int | None = None,
) -> list[Passage]:
    top_k = n_results or settings.QA_RETRIEVAL_K
    vector = await embed_query(question)
    try:
        hybrid_hits = await hybrid_search.hybrid_search(
            db=db,
            user_id=user_id,
            query=question,
            query_embedding=vector,
            top_k=top_k,
            include_public=include_public,
            include_private=include_private,
            thresholds=hybrid_search.Thresholds(
                similarity=max(0.0, 1.0 - settings.QA_MAX_DISTANCE),
                keyword=0.01,
            ),
        )
        if hybrid_hits:
            return [
                _to_passage(
                    # Keep every field of the authorized chunk (visibility included); only the
                    # distance is filled in for keyword-only hits.
                    replace(
                        h.chunk,
                        distance=h.distance if h.distance is not None else max(0.0, 1.0 - h.relevance),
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
    )
    return _relevant(hits)


def _relevant(hits: Sequence[RetrievedChunk]) -> list[Passage]:
    relevant = [h for h in hits if h.distance < settings.QA_MAX_DISTANCE and (h.document or "").strip()]
    return [_to_passage(h) for h in relevant]


def prepare_conversational(
    question: str,
    conversation_id: uuid.UUID | None = None,
    *,
    history: Sequence[Turn] = (),
    guest_mode: bool = False,
    needs_clarification: bool = False,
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
        ),
        intent=query_intent.QueryIntent.CONVERSATIONAL,
        needs_clarification=needs_clarification,
        guest_mode=guest_mode,
    )


def prepare_out_of_scope(
    question: str,
    conversation_id: uuid.UUID | None = None,
    *,
    guest_mode: bool = False,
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
    )


async def prepare_showcase(
    db: AsyncSession,
    question: str,
    *,
    decision: Optional[query_intent.IntentDecision] = None,
) -> PreparedQuestion:
    """Landing page guests: strict 3-mode routing scoped to showcase documents (guest RLS context)."""
    if decision is None:
        decision = await query_intent.route_query(db, None, question, guest_mode=True)

    if decision.intent == query_intent.QueryIntent.CONVERSATIONAL:
        return prepare_conversational(
            question,
            guest_mode=True,
            needs_clarification=decision.needs_clarification,
        )
    if decision.intent == query_intent.QueryIntent.OUT_OF_SCOPE:
        return prepare_out_of_scope(question, guest_mode=True)

    fetch = settings.QA_MULTIDOC_FETCH if multi_doc.is_comparison(question) else settings.QA_RETRIEVAL_K
    vector = await embed_query(question)
    hits = await query_showcase_chunks(db=db, query_embedding=vector, n_results=fetch)
    return prepare_from_passages(question, _relevant(hits))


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

    if decision.intent == query_intent.QueryIntent.CONVERSATIONAL:
        return prepare_conversational(
            question,
            conversation_id,
            history=history,
            needs_clarification=decision.needs_clarification,
        )
    if decision.intent == query_intent.QueryIntent.OUT_OF_SCOPE:
        return prepare_out_of_scope(question, conversation_id)

    search_query = decision.retrieval_query(question)
    fetch = settings.QA_MULTIDOC_FETCH if multi_doc.is_comparison(search_query) else settings.QA_RETRIEVAL_K
    named = await named_documents(db, user_id, question, include_public, include_private)
    found: list[Passage] = []
    if named:
        found = await retrieve_from_documents(
            db, user_id, search_query, named, include_public, include_private, n_results=fetch
        )
    if not found:
        named = []
        found = await retrieve(db, user_id, search_query, include_public, include_private, n_results=fetch)
    pointed_at = bool(named)
    if not named and not evidence_is_sufficient(found) and (
        refers_to_image(question) or refers_to_image(search_query)
    ):
        from_images = await retrieve_from_images(
            db, user_id, search_query, include_public, include_private, n_results=fetch
        )
        if from_images:
            found, pointed_at = from_images, True
    # FR-040 (#95): relevant earlier turns for the document prompt, within their own budget.
    doc_history = await conversation_context.select_history(
        db, user_id, conversation_id, search_query, semantic=True
    )
    return prepare_from_passages(
        search_query, found, conversation_id, history=doc_history, named_document=pointed_at
    )


def prepare_from_passages(
    question: str,
    found: list[Passage],
    conversation_id: uuid.UUID | None = None,
    history: Sequence[dict[str, str]] = (),
    named_document: bool = False,
) -> PreparedQuestion:
    """Everything after retrieval (shared by the API and the evaluation harness, FR-052-FR-056)."""
    comparison = multi_doc.is_comparison(question)
    found, injected = _remove_injected_instructions(found)
    if comparison and multi_doc.document_count(found) >= 2:
        found = multi_doc.per_document(found)  # FR-033: top passages per document
    else:
        comparison = False
        # Best matches first, whatever order the caller passes (evaluation harness, fallback).
        found = sorted(found, key=lambda p: p.distance)[: settings.QA_RETRIEVAL_K]
        if found:  # distractors far behind the best match only confuse a small model
            best_dist = min(p.distance for p in found)
            found = [p for p in found if p.distance <= best_dist + settings.QA_RELATIVE_MARGIN]
    passages = select_passages(found, settings.QA_MAX_CONTEXT_TOKENS)
    # A document the user named, or the image text they asked about, is the evidence they
    # pointed at; answer verification still checks every claim against it.
    enough = evidence_is_sufficient(passages) or (named_document and bool(passages))
    messages = (
    grounded_prompt.build_messages(
        question,
        passages,
        settings.LLM_MODEL,
        comparison=comparison,
        history=history,
    )
    if enough else []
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
    )


async def complete_answer(prepared: PreparedQuestion, raw_answer: str) -> ChatAnswer:
    """finalize() plus mode-appropriate security, EP-09 claim verification, and EP-06 comparison."""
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
                claims=[],
            )
        return result

    analysis = await multi_doc.compare(prepared.passages) if prepared.comparison else None
    if result.insufficient:
        # A small model often declines "do they agree?" although the analysis has the answer.
        if _usable(analysis):
            return _comparison_summary(prepared, result, analysis)
        return await _quote_fallback(prepared, result)
    if prompt_injection.answer_is_compromised(result.answer):
        logger.warning("Answer %s withheld: looks like injected output", prepared.message_id)
        return _updated(
            result,
            answer=prompt_injection.REFUSAL,
            sources=[],
            claims=[],
            uncertain=True,
            uncertain_reason=prompt_injection.REFUSAL,
            injection_detected=True,
        )
    if not settings.QA_VERIFY_CLAIMS:
        return result

    check = await answer_verification.verify(result.answer, prepared.passages, relational_ok=prepared.comparison)
    substantive = [
        c
        for c in check.claims
        if (c.score < 1.0 or c.markers) and not (c.reason or "").startswith("Statement about")
    ]
    if substantive and not any(c.supported for c in substantive):
        logger.info("Answer %s: no statement is supported by its sources", prepared.message_id)
        return _comparison_summary(prepared, result, analysis) if _usable(analysis) else insufficient_answer(prepared)

    n = len(prepared.passages)
    markers = grounded_prompt.cited_markers(check.answer, n)
    for claim in check.claims:  # FR-044: uncited statements linked to their source
        for m in claim.markers:
            if claim.supported and m not in markers:
                markers.append(m)
    supporting = markers or [s.marker for s in result.sources]
    confidence = answer_confidence.assess([prepared.passages[m - 1].distance for m in supporting])
    uncertain, reason = confidence.uncertain, confidence.reason
    if check.removed:
        uncertain = True
        reason = f"{check.removed} statement(s) were removed because the sources do not support them."
    comparison = None
    final_text = check.answer
    if analysis is not None:
        final_text = _name_documents(final_text, prepared.passages)
        comparison = _comparison_dict(analysis)
        final_text, wrong = multi_doc.drop_wrong_relation(final_text, analysis)
        if wrong:
            check.removed += len(wrong)
            check.claims.extend(
                answer_verification.ClaimCheck(s, [], False, 0.0, None, multi_doc.WRONG_RELATION)
                for s in wrong
            )
            uncertain = True
            reason = f"{check.removed} statement(s) were removed because the sources do not support them."
    return _updated(
        result,
        comparison=comparison,
        answer=final_text,
        sources=[_source(m, prepared.passages[m - 1]).model_dump() for m in supporting],
        claims=[vars(c) for c in check.claims],
        removed_claims=check.removed,
        uncertain=uncertain,
        uncertain_reason=reason,
    )


async def _quote_fallback(prepared: PreparedQuestion, result: ChatAnswer) -> ChatAnswer:
    """The model declined, but a source sentence may answer the question directly. If one is close
    enough (QA_QUOTE_FALLBACK_MIN), answer with that sentence, quoted and cited; otherwise decline."""
    candidates = [(i, s) for i, p in enumerate(prepared.passages, start=1) for s in multi_doc._sentences(p.text)]
    if not candidates:
        return result
    vectors = await answer_verification._vectors([prepared.question] + [s for _, s in candidates])
    if not vectors:
        return result
    scores = [answer_verification._cosine(vectors[0], v) for v in vectors[1:]]
    best = max(range(len(scores)), key=scores.__getitem__)
    if scores[best] < settings.QA_QUOTE_FALLBACK_MIN:
        return result
    marker, sentence = candidates[best]
    passage = prepared.passages[marker - 1]
    logger.info("Answer %s: model declined; quoted source sentence (similarity %.2f)", prepared.message_id, scores[best])
    return _updated(
        result,
        answer=f'According to {passage.document_name}: "{sentence.rstrip(".")}" [{marker}].',
        insufficient=False,
        sources=[_source(marker, passage).model_dump()],
        uncertain=True,
        uncertain_reason="Quoted directly from the closest source sentence.",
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
    return re.sub(r"\bDocument ([A-Z])\b", lambda m: names.get(m.group(1), m.group(0)), text)


def _updated(result: ChatAnswer, **changes) -> ChatAnswer:
    """A validated copy (model_copy would skip validation of nested sources/claims)."""
    return ChatAnswer.model_validate({**result.model_dump(), **changes})


async def answer(prepared: PreparedQuestion) -> ChatAnswer:
    if prepared.direct_answer is not None:
        return source_highlight.with_highlights(await complete_answer(prepared, prepared.direct_answer))
    if not prepared.messages:
        return insufficient_answer(prepared)
    return source_highlight.with_highlights(await complete_answer(prepared, await llm.complete(prepared.messages)))


async def stream_answer(prepared: PreparedQuestion) -> AsyncIterator[tuple[str, object]]:
    """Yield ("token", text) pieces, then ("done", ChatAnswer).

    Text that could be the start of the INSUFFICIENT marker is held back on document queries,
    so the marker itself is never streamed to the user.
    """
    if prepared.direct_answer is not None:
        final = source_highlight.with_highlights(await complete_answer(prepared, prepared.direct_answer))
        yield "token", final.answer
        yield "done", final
        return
    if not prepared.messages:
        yield "done", insufficient_answer(prepared)
        return

    hold_insufficient = prepared.intent == query_intent.QueryIntent.DOCUMENT_QUERY
    marker = grounded_prompt.INSUFFICIENT_MARKER
    pieces: list[str] = []
    pending = ""
    deciding = True

    async for piece in llm.stream(prepared.messages):
        pieces.append(piece)
        if not deciding:
            yield "token", piece
            continue
        pending += piece
        head = pending.lstrip()
        # A reasoning block is never shown: hold it until it closes, then drop it.
        if "<think>".startswith(head[:7]) and head:
            if "</think>" not in head.lower():
                continue
            pending = grounded_prompt.strip_reasoning(pending)
            head = pending.lstrip()
            if not head:
                continue
        if hold_insufficient and (marker.startswith(head) or head.startswith(marker)):
            continue  # could still be (or is) the marker: keep holding
        deciding = False
        yield "token", pending
    # The final answer is authoritative (clients replace the streamed text with it).
    yield "done", source_highlight.with_highlights(await complete_answer(prepared, "".join(pieces)))


def sources_preview(passages: Sequence[Passage]) -> list[ChatSource]:
    """All passages the model was given, numbered as in the prompt (debug / UI preview)."""
    return [_source(i, p) for i, p in enumerate(passages, start=1)]
