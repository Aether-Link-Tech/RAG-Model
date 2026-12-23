"""Relevance threshold tuning data (FR-027 / AL-235).

    python -m backend.evaluation.threshold_eval      # needs Ollama with the embedding model

For each candidate threshold, reports how many answerable questions still return a
relevant chunk, and how many unanswerable questions correctly return nothing. Run for
semantic similarity and for normalised keyword (BM25) relevance.
"""
from __future__ import annotations

import asyncio
import json
import uuid

import chromadb

from backend.app.core.config import settings
from backend.app.services.answer_confidence import similarity
from backend.app.services.text_chunking import split_text
from backend.app.services.embedding import embed_query, embed_texts
from backend.app.services.keyword_search import Bm25Index
from backend.app.services.keyword_tokenizer import tokenize
from backend.app.services.vector_store import RetrievedChunk
from backend.evaluation.dataset import DOCUMENTS, QUESTIONS, UNANSWERABLE

THRESHOLDS = [0.0, 0.1, 0.2, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7]


def sweep(answerable: list[float], unanswerable: list[float], thresholds=THRESHOLDS) -> list[dict]:
    """answerable: best relevance of a relevant chunk per question.
    unanswerable: best relevance of any chunk per question that has no answer."""
    return [
        {
            "threshold": threshold,
            "answerable_kept": round(sum(v >= threshold for v in answerable) / max(1, len(answerable)), 3),
            "unanswerable_rejected": round(sum(v < threshold for v in unanswerable) / max(1, len(unanswerable)), 3),
        }
        for threshold in thresholds
    ]


async def collect() -> dict:
    chunks = [
        RetrievedChunk(f"{name}:{i}", piece, 0.0, {"document_id": name}, "private")
        for name, text in DOCUMENTS.items()
        for i, piece in enumerate(split_text(text))
    ]
    collection = chromadb.EphemeralClient().create_collection(
        f"threshold-eval-{uuid.uuid4().hex[:8]}", metadata={"hnsw:space": "cosine"}
    )
    collection.add(ids=[c.chroma_id for c in chunks], documents=[c.document for c in chunks],
                   embeddings=await embed_texts([c.document for c in chunks]))
    bm25 = Bm25Index(chunks, k1=settings.BM25_K1, b=settings.BM25_B)

    async def scores(question: str) -> tuple[dict[str, float], dict[str, float]]:
        found = collection.query(query_embeddings=[await embed_query(question)], n_results=len(chunks))
        semantic = {cid: similarity(d) for cid, d in zip(found["ids"][0], found["distances"][0])}
        terms = tokenize(question)
        reference = bm25.reference_score(terms)
        keyword = {bm25.chunks[i].chroma_id: min(1.0, s / reference) for i, s, _ in bm25.search(terms)} if reference else {}
        return semantic, keyword

    answerable = {"semantic": [], "keyword": []}
    unanswerable = {"semantic": [], "keyword": []}
    for question, document, expected in QUESTIONS:
        relevant = [c.chroma_id for c in chunks
                    if c.metadata["document_id"] == document and expected[0].lower() in c.document.lower()]
        semantic, keyword = await scores(question)
        for mode, values in (("semantic", semantic), ("keyword", keyword)):
            answerable[mode].append(max((values.get(cid, 0.0) for cid in relevant), default=0.0))
    for question in UNANSWERABLE:
        semantic, keyword = await scores(question)
        unanswerable["semantic"].append(max(semantic.values(), default=0.0))
        unanswerable["keyword"].append(max(keyword.values(), default=0.0))

    return {
        "answerable": len(QUESTIONS),
        "unanswerable": len(UNANSWERABLE),
        **{mode: sweep(answerable[mode], unanswerable[mode]) for mode in ("semantic", "keyword")},
    }


if __name__ == "__main__":
    print(json.dumps(asyncio.run(collect()), indent=1))
