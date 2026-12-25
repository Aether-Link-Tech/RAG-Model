"""RAG evaluation harness (EP-10: FR-052 – FR-056).

    python -m backend.evaluation.run                 # all suites, writes docs/EVALUATION.md
    python -m backend.evaluation.run --quick         # 15 questions, for a fast check
    python -m backend.evaluation.run --report-only   # rebuild the report from docs/evaluation_results.json

Uses the production pieces: services.text_chunking (live chunker), the real embedding model
(settings.EMBEDDING_MODEL through Ollama), cosine ChromaDB collections, qa.prepare_from_passages /
qa.answer, the intent router for follow-ups, and the configured LLM provider chain (services.llm).
Only the per-user database authorization is skipped: every document here belongs to one
evaluation user, so the run needs no database.

Pipelines compared (FR-055):
  context-aware  relevance cut, evidence sufficiency, injection cleaning, multi-document
                 handling, token-budgeted context, citation checks (the production path)
  standard       top-5 passages straight into the same prompt; no checks after the model
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import re
import statistics
import subprocess
import time
import unicodedata
import uuid
from collections import Counter
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import chromadb

from backend.app.core.config import settings
from backend.app.services import grounded_prompt, llm, qa, query_intent
from backend.app.services.text_chunking import split_text
from backend.app.services.context_window import Passage, select_passages
from backend.app.services.embedding import embed_query, embed_texts
from backend.app.services.query_rewriter import Turn
from backend.evaluation.dataset import COMPARISONS, DOCUMENTS, FOLLOW_UPS, QUESTIONS, UNANSWERABLE

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / "docs" / "EVALUATION.md"
RESULTS = ROOT / "docs" / "evaluation_results.json"
LATENCY_TARGET_S = 5.0


# ------------------------------------------------------------------ LLM call log
class _ProviderLog(logging.Handler):
    """Counts which provider/model answered each LLM call and which ones failed over."""

    _ANSWER = re.compile(r"^LLM answer from (\S+) \((.+?)\) in")
    _FAILED = re.compile(r"^LLM provider (\S+) \((.+?)\) failed")
    # Only the kind of failure is kept: provider messages can name the account (organization id).
    _REASONS = (("daily limit", re.compile(r"per day|\bTPD\b|\bRPD\b", re.I)),
                ("per-minute limit", re.compile(r"per minute|\bRPM\b|\bTPM\b|\bITPM\b|429", re.I)),
                ("timeout", re.compile(r"timeout|timed out", re.I)),
                ("server error", re.compile(r"HTTP 5\d\d", re.I)))

    def __init__(self) -> None:
        super().__init__(level=logging.INFO)
        self.answered: Counter[str] = Counter()
        self.failed: Counter[str] = Counter()
        self.reasons: Counter[str] = Counter()

    def emit(self, record: logging.LogRecord) -> None:
        message = record.getMessage()
        if m := self._ANSWER.match(message):
            self.answered[f"{m.group(1)} {m.group(2)}"] += 1
        elif m := self._FAILED.match(message):
            self.failed[f"{m.group(1)} {m.group(2)}"] += 1
            self.reasons[next((name for name, rx in self._REASONS if rx.search(message)), "other error")] += 1


@contextmanager
def provider_log():
    logger = logging.getLogger(llm.__name__)
    handler, old_level = _ProviderLog(), logger.level
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    try:
        yield handler
    finally:
        logger.removeHandler(handler)
        logger.setLevel(old_level)


def _answer_chain() -> list[str]:
    """The configured providers and models, in the order services.llm tries them."""
    chain = []
    for name in [p.strip() for p in settings.LLM_PROVIDERS.split(",") if p.strip()]:
        if name == "groq" and (settings.GROQ_API_KEY or settings.GROQ_API_KEYS):
            models = [settings.GROQ_MODEL] + [m.strip() for m in settings.GROQ_FALLBACK_MODELS.split(",") if m.strip()]
            chain += [f"groq {m}" for m in models]
        elif name == "alibaba" and settings.ALIBABA_API_KEY:
            chain.append(f"alibaba {settings.ALIBABA_MODEL}")
        elif name == "ollama":
            chain.append(f"ollama {settings.LLM_MODEL}")
    return chain


def _git_commit() -> str:
    try:
        return subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True,
                              text=True, timeout=10).stdout.strip() or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


# ------------------------------------------------------------------ index + retrieve
class Index:
    def __init__(self, name: str):
        self.client = chromadb.EphemeralClient()
        self.col = self.client.create_collection(f"{name}-{uuid.uuid4().hex[:8]}", metadata={"hnsw:space": "cosine"})
        self.processing_seconds: list[float] = []

    async def add(self, docs: dict[str, str]) -> None:
        for name, text in docs.items():
            start = time.perf_counter()
            chunks = split_text(text)
            vectors = await embed_texts(chunks)
            self.col.add(ids=[f"{name}:{i}" for i in range(len(chunks))], embeddings=vectors, documents=chunks,
                         metadatas=[{"document_id": name, "filename": name, "chunk_index": i} for i in range(len(chunks))])
            self.processing_seconds.append(time.perf_counter() - start)

    async def search(self, question: str, k: int) -> list[Passage]:
        vector = await embed_query(question)
        res = self.col.query(query_embeddings=[vector], n_results=min(k, self.col.count()))
        return [Passage(chunk_id=cid, document_id=meta["document_id"], document_name=meta["filename"],
                        text=doc, distance=float(dist))
                for cid, doc, meta, dist in zip(res["ids"][0], res["documents"][0], res["metadatas"][0], res["distances"][0])]


def _norm(text: str) -> str:
    """Case- and space-insensitive form: NFKC turns narrow / no-break spaces into plain ones."""
    return " ".join(unicodedata.normalize("NFKC", text).split()).lower()


def _has(text: str, phrase: str) -> bool:
    return _norm(phrase) in _norm(text)


def _pct(values: list[float], q: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, max(0, round(q * (len(ordered) - 1))))]


# ------------------------------------------------------------------ FR-052 retrieval metrics
async def retrieval_metrics(index: Index, questions) -> dict:
    p5, p10, r5, rr, hit1, latency = [], [], [], [], [], []
    total_relevant = {}
    all_chunks = index.col.get()
    for question, doc, expect in questions:
        relevant = {cid for cid, text, meta in zip(all_chunks["ids"], all_chunks["documents"], all_chunks["metadatas"])
                    if meta["document_id"] == doc and _has(text, expect[0])}
        total_relevant[question] = len(relevant)
        start = time.perf_counter()
        ranked = [p.chunk_id for p in await index.search(question, 10)]
        latency.append(time.perf_counter() - start)
        flags = [cid in relevant for cid in ranked]
        p5.append(sum(flags[:5]) / 5)
        p10.append(sum(flags[:10]) / 10)
        r5.append(sum(flags[:5]) / max(1, len(relevant)))
        rr.append(next((1 / (i + 1) for i, f in enumerate(flags) if f), 0.0))
        hit1.append(1.0 if flags[:1] == [True] else 0.0)
    n = len(questions)
    return {"questions": n, "P@5": sum(p5) / n, "P@10": sum(p10) / n, "R@5": sum(r5) / n, "MRR": sum(rr) / n,
            "Hit@1": sum(hit1) / n, "avg_relevant_chunks": sum(total_relevant.values()) / n,
            "retrieval_p50_s": _pct(latency, 0.5), "retrieval_p95_s": _pct(latency, 0.95)}


# ------------------------------------------------------------------ answering (both pipelines)
@dataclass
class Outcome:
    answer: str
    insufficient: bool
    sources: list[dict]
    seconds: float
    unsupported_left: int
    comparison: dict | None = None
    error: str | None = None


async def answer_context_aware(index: Index, question: str) -> Outcome:
    start = time.perf_counter()
    k = settings.QA_MULTIDOC_FETCH if qa.multi_doc.is_comparison(question) else settings.QA_RETRIEVAL_K
    found = [p for p in await index.search(question, k) if p.distance < settings.QA_MAX_DISTANCE]
    prepared = qa.prepare_from_passages(question, found)
    result = await qa.answer(prepared)
    return Outcome(result.answer, result.insufficient, [s.model_dump() for s in result.sources],
                   time.perf_counter() - start, 0,
                   result.comparison.model_dump() if result.comparison else None)


async def answer_standard(index: Index, question: str) -> Outcome:
    start = time.perf_counter()
    passages = select_passages(await index.search(question, 5), settings.QA_MAX_CONTEXT_TOKENS)
    prepared = qa.PreparedQuestion(question, uuid.uuid4(), uuid.uuid4(), passages,
                                   grounded_prompt.build_messages(question, passages, settings.LLM_MODEL))
    raw = await llm.complete(prepared.messages)
    result = qa.finalize(prepared, raw)
    seconds = time.perf_counter() - start
    return Outcome(result.answer, result.insufficient, [s.model_dump() for s in result.sources], seconds, 0)


async def _safe(fn, *args) -> Outcome:
    try:
        return await fn(*args)
    except Exception as exc:  # counted as failures (FR-054)
        return Outcome("", False, [], 0.0, 0, error=f"{type(exc).__name__}: {exc}"[:200])


async def answer_quality(index: Index, questions, mode: str) -> dict:
    fn = answer_context_aware if mode == "context-aware" else answer_standard
    rows, times, failures = [], [], 0
    for question, doc, expect in questions:
        out = await _safe(fn, index, question)
        failures += out.error is not None
        times.append(out.seconds)
        correct = not out.insufficient and all(_has(out.answer, e) for e in expect)
        cited_ok = any(s["document_name"] == doc and _has(s["text"], expect[0]) for s in out.sources)
        rows.append({"question": question, "correct": correct, "cited_correct": cited_ok,
                     "refused": out.insufficient, "unsupported_left": out.unsupported_left,
                     "seconds": round(out.seconds, 2), "answer": out.answer[:300], "error": out.error})
    unanswerable = []
    for question in UNANSWERABLE:
        out = await _safe(fn, index, question)
        failures += out.error is not None
        times.append(out.seconds)
        unanswerable.append({"question": question, "refused": out.insufficient, "answer": out.answer[:200],
                             "error": out.error})
    # A question that got no answer (provider error) is a failure, not a wrong answer, a refusal or a
    # hallucination: quality rates are over the questions that were answered.
    scored = [r for r in rows if not r["error"]]
    scored_un = [u for u in unanswerable if not u["error"]]
    n, n_un = max(1, len(scored)), max(1, len(scored_un))
    answered = [r for r in scored if not r["refused"]]
    return {
        "mode": mode,
        "scored_answerable": len(scored), "scored_unanswerable": len(scored_un),
        "accuracy": sum(r["correct"] for r in scored) / n,
        "citation_accuracy": sum(r["cited_correct"] for r in scored) / n,
        "false_refusals": sum(r["refused"] for r in scored) / n,
        "unsupported_statements_in_answers": sum(r["unsupported_left"] for r in scored),
        "answers_with_unsupported": sum(1 for r in answered if r["unsupported_left"]) / max(1, len(answered)),
        "correct_refusal_unanswerable": sum(u["refused"] for u in scored_un) / n_un,
        "hallucinated_unanswerable": sum(not u["refused"] for u in scored_un) / n_un,
        "answer_p50_s": _pct([t for t in times if t], 0.5), "answer_p95_s": _pct([t for t in times if t], 0.95),
        "failures": failures, "failure_rate": failures / (len(rows) + len(unanswerable)),
        "rows": rows, "unanswerable": unanswerable,
    }


# ------------------------------------------------------------------ FR-056 multi-doc + follow-ups
async def multi_doc_eval() -> dict:
    rows = []
    for case in COMPARISONS:
        index = Index("cmp")
        await index.add(case["docs"])
        out = await _safe(answer_context_aware, index, case["question"])
        relation = (out.comparison or {}).get("relation")
        docs_cited = {s["document_name"] for s in out.sources}
        rows.append({"question": case["question"], "expected": case["relation"], "got": relation,
                     "correct": relation == case["relation"], "both_documents_used": len(docs_cited) >= 2
                     or len((out.comparison or {}).get("documents", [])) >= 2,
                     "seconds": round(out.seconds, 2), "answer": out.answer[:300], "error": out.error})
    n = len(rows)
    return {"scenarios": n, "relation_accuracy": sum(r["correct"] for r in rows) / n,
            "both_documents_used": sum(r["both_documents_used"] for r in rows) / n, "rows": rows}


async def answer_follow_up(index: Index, first: str, follow: str) -> tuple[Outcome, dict]:
    """The chat's follow-up path without the database (mirrors qa.prepare).

    The first question is answered, then the intent router sees it as history together with the
    document inventory and writes the standalone search query; the follow-up is answered with
    that query and the history, as POST /chat/ask does.
    """
    first_out = await answer_context_aware(index, first)
    history = [Turn(question=first, answer=first_out.answer,
                    documents=tuple(dict.fromkeys(s["document_name"] for s in first_out.sources)),
                    intent=query_intent.QueryIntent.DOCUMENT_QUERY.value)]
    inventory = query_intent.DocumentInventory(accessible_count=len(DOCUMENTS), filenames=tuple(DOCUMENTS))
    start = time.perf_counter()
    decision = await query_intent.route_query(None, None, follow, history=history, inventory=inventory)
    search_query = decision.retrieval_query(follow)
    is_followup = (decision.uses_history and decision.reason != "disabled") or qa._is_followup_reformat(follow)
    if is_followup and not decision.standalone_query:
        search_query = f"{first}\n{follow}"
    prompt_question = search_query
    if is_followup and follow.strip().lower() not in search_query.lower():
        prompt_question = f"{search_query}\n\nFollow-up instruction (follow this format/request): {follow.strip()}"
    k = settings.QA_MULTIDOC_FETCH if qa.multi_doc.is_comparison(search_query) else settings.QA_RETRIEVAL_K
    found = [p for p in await index.search(search_query, k) if p.distance < settings.QA_MAX_DISTANCE]
    prepared = qa.prepare_from_passages(prompt_question, found, history=history if is_followup else ())
    result = await qa.answer(prepared)
    out = Outcome(result.answer, result.insufficient, [s.model_dump() for s in result.sources],
                  time.perf_counter() - start, 0)
    return out, {"intent": decision.intent.value, "standalone_query": decision.standalone_query,
                 "used_history": is_followup}


async def follow_up_eval(index: Index) -> dict:
    rows = []
    for first, follow, expect in FOLLOW_UPS:
        alone = await _safe(answer_context_aware, index, follow)
        try:
            chat, route = await answer_follow_up(index, first, follow)
        except Exception as exc:
            chat, route = Outcome("", False, [], 0.0, 0, error=f"{type(exc).__name__}: {exc}"[:200]), {}
        rows.append({"first": first, "follow_up": follow, "expect": expect,
                     "alone_correct": not alone.insufficient and _has(alone.answer, expect),
                     "chat_path_correct": not chat.insufficient and _has(chat.answer, expect),
                     "intent": route.get("intent"), "standalone_query": route.get("standalone_query"),
                     "answer": chat.answer[:200], "error": chat.error})
    n = len(rows)
    return {"scenarios": n, "follow_up_alone": sum(r["alone_correct"] for r in rows) / n,
            "follow_up_chat_path": sum(r["chat_path_correct"] for r in rows) / n, "rows": rows}


# ------------------------------------------------------------------ report
def _p(x: float) -> str:
    return f"{x * 100:.0f}%"


def _cell(text) -> str:
    return str(text or "").replace("|", "\\|").replace("\n", " ")


def write_report(res: dict) -> None:
    r, ca, st, md, fu, perf = res["retrieval"], res["context_aware"], res["standard"], res["multi_doc"], res["follow_up"], res["performance"]
    chain = res.get("answer_chain") or [res.get("llm", "unknown")]
    calls = res.get("llm_calls") or {}
    answered, failed = calls.get("answered", {}), calls.get("failed", {})
    total_failed = sum(failed.values())
    n_ans, n_unans = len(ca["rows"]), len(ca["unanswerable"])
    minutes = res.get("duration_s", 0) / 60

    if answered:
        by_model = ", ".join(f"`{m}` {c}" for m, c in sorted(answered.items(), key=lambda x: -x[1]))
        behaviour = f"LLM calls answered per model: {by_model}."
        if total_failed:
            by_fail = ", ".join(f"`{m}` {c}" for m, c in sorted(failed.items(), key=lambda x: -x[1]))
            reasons = ", ".join(f"{k} {v}" for k, v in sorted(calls.get("reasons", {}).items(), key=lambda x: -x[1]))
            behaviour += (f" Calls that hit a rate limit or error and moved to the next model: {by_fail}"
                          + (f" (by kind: {reasons})" if reasons else "") + ". Latency below includes those retries.")
    else:
        behaviour = "Not recorded for this run."

    lines = [
        "# RAG Evaluation Report (EP-10: FR-052 – FR-056)",
        "",
        f"Run on {res['generated']} with `python -m backend.evaluation.run`, code at commit `{res.get('commit', 'unknown')}`"
        + (f", in {minutes:.0f} minutes" if minutes else "") + ".",
        "Raw results: [`evaluation_results.json`](evaluation_results.json).",
        "",
    ]
    errors = ca["failures"] + st["failures"] + sum(1 for x in md["rows"] if x.get("error")) \
        + sum(1 for x in fu["rows"] if x.get("error"))
    if ca["failure_rate"] > 0.02 or st["failure_rate"] > 0.02:
        lines += [
            f"> **Not a valid quality run.** {errors} questions got no answer because no LLM provider answered "
            "(see Provider behaviour). Percentages below cover only the questions that were answered, and the "
            "multi-document and follow-up rows count failures as misses. Re-run when the provider quota resets.",
            "",
        ]
    elif errors:
        lines += [f"> {errors} questions got no answer (provider errors); they are left out of the percentages.", ""]
    lines += [
        "## Setup",
        "",
        "| Item | Value |", "| --- | --- |",
        "| Answer models (tried in order) | " + " → ".join(f"`{c}`" for c in chain) + " |",
        f"| Embeddings | `{res['embedding']}` through Ollama |",
        "| Vector store | In-memory ChromaDB, cosine distance. No database: every document belongs to one evaluation user, so the RLS re-check is not part of this run |",
        f"| Corpus | {len(DOCUMENTS)} IT-policy documents ({perf['chunks']} chunks) from `backend/evaluation/dataset.py` |",
        f"| Questions | {n_ans} answerable with known answers, {n_unans} unanswerable, {md['scenarios']} comparison scenarios, {fu['scenarios']} follow-up scenarios |",
        f"| Provider behaviour | {behaviour} |",
        "",
        "## Retrieval quality (FR-052)",
        "",
        "A chunk is relevant when it belongs to the right document and contains the answer phrase. "
        f"Each question has {r['avg_relevant_chunks']:.1f} relevant chunk(s) on average, so P@5 cannot exceed about "
        f"{min(1, r['avg_relevant_chunks'] / 5):.2f}; recall and MRR are the meaningful numbers.",
        "",
        "| Metric | Value |", "| --- | --- |",
        f"| Hit@1 (best chunk is relevant) | {r['Hit@1']:.2f} |",
        f"| MRR | {r['MRR']:.2f} |",
        f"| R@5 | {r['R@5']:.2f} |",
        f"| P@5 | {r['P@5']:.2f} |",
        f"| P@10 | {r['P@10']:.2f} |",
        "",
        "## Answer quality: standard vs context-aware RAG (FR-053, FR-055)",
        "",
        "Same questions, same retrieval, same models. *Standard* sends the top 5 passages to the prompt and returns "
        "the model's answer. *Context-aware* is the production answering path (`qa.prepare_from_passages` + "
        "`qa.answer`): relevance cut, evidence sufficiency, injection cleaning, multi-document handling, "
        "token-budgeted context and citation checks. An answer counts as correct when it contains the expected "
        "fact (case, spacing and Unicode space variants ignored).",
        "",
        "| Metric | Standard | Context-aware | Better |", "| --- | --- | --- | --- |",
    ]
    rows = [
        ("Correct answer (contains the expected fact)", "accuracy", True),
        ("Citation points to the right passage", "citation_accuracy", True),
        ("Correct refusal on unanswerable questions", "correct_refusal_unanswerable", True),
        ("Hallucinated answer to an unanswerable question", "hallucinated_unanswerable", False),
        ("Answers containing unsupported statements", "answers_with_unsupported", False),
        ("False refusal on answerable questions", "false_refusals", False),
    ]
    wins = ties = 0
    for label, key, higher in rows:
        a, b = st[key], ca[key]
        better = "context-aware" if (b > a if higher else b < a) else ("same" if a == b else "standard")
        wins += better == "context-aware"
        ties += better == "same"
        lines.append(f"| {label} | {_p(a)} | {_p(b)} | {better} |")
    lines += [
        f"| Answer latency P50 / P95 | {st['answer_p50_s']:.1f} s / {st['answer_p95_s']:.1f} s | "
        f"{ca['answer_p50_s']:.1f} s / {ca['answer_p95_s']:.1f} s | {'context-aware' if ca['answer_p95_s'] < st['answer_p95_s'] else 'standard'} |",
        "",
        f"Context-aware is better on {wins} of the {len(rows)} quality metrics and equal on {ties} "
        "(story target: better on at least 3).",
        "",
        "Wrong or refused answers (context-aware):",
        "",
    ]
    misses = [x for x in ca["rows"] if not x["correct"]]
    lines += [f"- {x['question']} → " + ("refused" if x["refused"] else f"*{_cell(x['answer'][:200])}*")
              for x in misses] or ["- none"]
    p95_note = (f"P95 is above the {LATENCY_TARGET_S:.0f} s target."
                if ca["answer_p95_s"] > LATENCY_TARGET_S else f"P95 meets the {LATENCY_TARGET_S:.0f} s target.")
    if total_failed and ca["answer_p95_s"] > LATENCY_TARGET_S:
        p95_note += (f" {total_failed} calls were rate-limited or failed and waited for retries before the next "
                     "model answered; that waiting is included.")
    lines += [
        "",
        "## Performance (FR-054)",
        "",
        "| Measure | Value | Target |", "| --- | --- | --- |",
        f"| Query latency P50 / P95 (full answer, context-aware) | {ca['answer_p50_s']:.1f} s / {ca['answer_p95_s']:.1f} s | P95 < {LATENCY_TARGET_S:.0f} s |",
        f"| Retrieval latency P50 / P95 (query embedding + search) | {r['retrieval_p50_s'] * 1000:,.0f} ms / {r['retrieval_p95_s'] * 1000:,.0f} ms | |",
        f"| Document processing (chunk + embed), mean / max | {perf['processing_mean_s']:.2f} s / {perf['processing_max_s']:.2f} s | < 2 min per document |",
        f"| Failure rate, context-aware (no answer from any provider) | {_p(ca['failure_rate'])} ({ca['failures']} of {n_ans + n_unans} questions) | < 2% |",
        f"| Failure rate, standard | {_p(st['failure_rate'])} ({st['failures']} of {n_ans + n_unans} questions) | |",
        "",
        p95_note,
        "",
        "## Multi-document reasoning and follow-ups (FR-056)",
        "",
        "| Measure | Value |", "| --- | --- |",
        f"| Comparison relation correct (agree / contradict) | {md['relation_accuracy'] * md['scenarios']:.0f} / {md['scenarios']} |",
        f"| Both documents used in the comparison | {md['both_documents_used'] * md['scenarios']:.0f} / {md['scenarios']} |",
        f"| Follow-up answered when sent on its own (no history) | {fu['follow_up_alone'] * fu['scenarios']:.0f} / {fu['scenarios']} |",
        f"| Follow-up answered through the chat path (router rewrite + history) | {fu.get('follow_up_chat_path', 0) * fu['scenarios']:.0f} / {fu['scenarios']} |",
        "",
        "Chat path: the first question is answered, then the intent router receives it as history with the "
        "document list and writes a standalone search query; the follow-up is answered from that query with the "
        "history in the prompt, as `POST /chat/ask` does (without the database).",
        "",
        "| Follow-up | Search query written by the router | Correct |", "| --- | --- | --- |",
    ]
    lines += [f"| {_cell(x['first'])} → {_cell(x['follow_up'])} | {_cell(x.get('standalone_query')) or '(original kept)'} | "
              f"{'yes' if x.get('chat_path_correct') else 'no'} |" for x in fu["rows"]]
    lines += ["", "Comparison scenarios:", "", "| Question | Expected | Got |", "| --- | --- | --- |"]
    lines += [f"| {_cell(x['question'])} | {x['expected']} | {x['got']} |" for x in md["rows"]]
    lines += [
        "",
        "## Reading these numbers",
        "",
        f"- The corpus is small ({len(DOCUMENTS)} documents, {perf['chunks']} chunks). OCR quality is measured "
        "separately in [OCR_ACCURACY_ADAPTIVE.md](OCR_ACCURACY_ADAPTIVE.md).",
    ]
    if len(answered) > 1:
        lines.append("- Answers come from more than one model because of rate limits or errors (see Setup). "
                     "A paid tier or extra `GROQ_API_KEYS` entries give a single-model run and lower latency.")
    lines += [
        "- One run, no repeats: hosted models are not fully deterministic, so expect small changes between runs.",
        "",
        "## Re-running",
        "",
        "```bash",
        "conda run -n rag-model python -m backend.evaluation.run           # full run",
        "conda run -n rag-model python -m backend.evaluation.run --quick   # 15 questions",
        "```",
        "",
        "The run needs an LLM provider key (`GROQ_API_KEY` or `ALIBABA_API_KEY`) and Ollama with the embedding "
        "model. It uses an in-memory Chroma and touches no database. `--report-only` rebuilds this file from the "
        "JSON.",
        "",
    ]
    REPORT.write_text("\n".join(lines), encoding="utf-8")


async def main(quick: bool) -> dict:
    started = time.perf_counter()
    questions = QUESTIONS[:15] if quick else QUESTIONS
    res = {"generated": time.strftime("%Y-%m-%d %H:%M"), "commit": _git_commit(),
           "answer_chain": _answer_chain(), "embedding": settings.EMBEDDING_MODEL}
    with provider_log() as calls:
        index = Index("eval")
        await index.add(DOCUMENTS)
        res["performance"] = {"chunks": index.col.count(), "processing_mean_s": statistics.mean(index.processing_seconds),
                              "processing_max_s": max(index.processing_seconds)}
        print("retrieval...", flush=True)
        res["retrieval"] = await retrieval_metrics(index, questions)
        print("answers (context-aware)...", flush=True)
        res["context_aware"] = await answer_quality(index, questions, "context-aware")
        print("answers (standard)...", flush=True)
        res["standard"] = await answer_quality(index, questions, "standard")
        print("multi-document...", flush=True)
        res["multi_doc"] = await multi_doc_eval()
        print("follow-ups...", flush=True)
        res["follow_up"] = await follow_up_eval(index)
    res["llm_calls"] = {"answered": dict(calls.answered), "failed": dict(calls.failed), "reasons": dict(calls.reasons)}
    res["duration_s"] = round(time.perf_counter() - started)
    RESULTS.write_text(json.dumps(res, indent=2, default=str), encoding="utf-8")
    write_report(res)
    return res


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--quick", action="store_true", help="15 questions only")
    parser.add_argument("--report-only", action="store_true", help="rewrite the report from docs/evaluation_results.json")
    args = parser.parse_args()
    if args.report_only:
        out = json.loads(RESULTS.read_text(encoding="utf-8"))
        write_report(out)
    else:
        out = asyncio.run(main(args.quick))
    ca, st = out["context_aware"], out["standard"]
    print(f"accuracy standard {st['accuracy']:.2f} vs context-aware {ca['accuracy']:.2f}; "
          f"hallucinated unanswerable {st['hallucinated_unanswerable']:.2f} vs {ca['hallucinated_unanswerable']:.2f}; "
          f"report: {REPORT}")
