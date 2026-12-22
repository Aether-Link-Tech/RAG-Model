"""Retrieval evaluation: semantic vs keyword vs hybrid (FR-024 / AL-225).

    python -m backend.evaluation.retrieval_eval            # needs Ollama with the embedding model
    python -m backend.evaluation.retrieval_eval --k 10
    python -m backend.evaluation.retrieval_eval --rerank  # adds hybrid+rerank (FR-026 / AL-232)

Reports Precision@K, Recall@K and MRR on the questions in `dataset.py`. A chunk is
relevant when it belongs to the expected document and contains the first expected phrase.
Uses the production chunker, BM25 index and rank fusion with an in-memory ChromaDB; only
per-user authorization is skipped, since every document belongs to one evaluation user.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time
import uuid
from typing import Sequence

import chromadb

from backend.app.core.config import settings
from backend.app.services.text_chunking import split_text
from backend.app.services.embedding import embed_query, embed_texts
from backend.app.services.keyword_search import Bm25Index
from backend.app.services.keyword_tokenizer import tokenize
from backend.app.services.rank_fusion import reciprocal_rank_fusion
from backend.app.services.reranker import score_passages
from backend.app.services.vector_store import RetrievedChunk
from backend.evaluation.dataset import DOCUMENTS, QUESTIONS

MODES = ("semantic", "keyword", "hybrid")


def precision_at_k(ranked: Sequence[str], relevant: set[str], k: int) -> float:
    return sum(item in relevant for item in ranked[:k]) / k


def recall_at_k(ranked: Sequence[str], relevant: set[str], k: int) -> float:
    return sum(item in relevant for item in ranked[:k]) / len(relevant) if relevant else 0.0


def reciprocal_rank(ranked: Sequence[str], relevant: set[str]) -> float:
    return next((1.0 / rank for rank, item in enumerate(ranked, start=1) if item in relevant), 0.0)


async def evaluate(k: int = 5, documents=DOCUMENTS, questions=QUESTIONS, rerank: bool = False) -> dict:
    chunks: list[RetrievedChunk] = []
    for name, content in documents.items():
        for index, piece in enumerate(split_text(content)):
            chunks.append(RetrievedChunk(
                f"{name}:{index}", piece, 0.0, {"document_id": name, "filename": name}, "private"
            ))

    collection = chromadb.EphemeralClient().create_collection(
        f"retrieval-eval-{uuid.uuid4().hex[:8]}", metadata={"hnsw:space": "cosine"}
    )
    collection.add(
        ids=[c.chroma_id for c in chunks],
        documents=[c.document for c in chunks],
        embeddings=await embed_texts([c.document for c in chunks]),
    )
    bm25 = Bm25Index(chunks, k1=settings.BM25_K1, b=settings.BM25_B)
    candidates = min(len(chunks), max(k * settings.HYBRID_CANDIDATE_MULTIPLIER, 20))

    modes = MODES + (("hybrid+rerank",) if rerank else ())
    texts = {c.chroma_id: c.document for c in chunks}
    rerank_ms: list[float] = []
    scores = {mode: {"precision": 0.0, "recall": 0.0, "mrr": 0.0} for mode in modes}
    evaluated = 0
    for question, document, expected in questions:
        relevant = {
            c.chroma_id for c in chunks
            if c.metadata["document_id"] == document and expected[0].lower() in c.document.lower()
        }
        if not relevant:
            continue  # the expected phrase is split across chunks: nothing to score
        evaluated += 1
        found = collection.query(query_embeddings=[await embed_query(question)], n_results=candidates)
        ranked = {"semantic": found["ids"][0]}
        ranked["keyword"] = [bm25.chunks[i].chroma_id for i, _, _ in bm25.search(tokenize(question))][:candidates]
        ranked["hybrid"] = [
            item for item, _ in reciprocal_rank_fusion([ranked["semantic"], ranked["keyword"]], k=settings.RRF_K)
        ]
        if rerank:
            shortlist = ranked["hybrid"][: settings.RERANK_CANDIDATES]
            started = time.perf_counter()
            values = score_passages(question, [texts[item] for item in shortlist])
            rerank_ms.append((time.perf_counter() - started) * 1000)
            ranked["hybrid+rerank"] = [item for _, item in sorted(zip(values, shortlist), key=lambda p: -p[0])]
        for mode in modes:
            scores[mode]["precision"] += precision_at_k(ranked[mode], relevant, k)
            scores[mode]["recall"] += recall_at_k(ranked[mode], relevant, k)
            scores[mode]["mrr"] += reciprocal_rank(ranked[mode], relevant)

    timing = {}
    if rerank_ms:
        ordered = sorted(rerank_ms)
        timing = {"rerank_ms_median": round(statistics.median(ordered), 1),
                  "rerank_ms_p95": round(ordered[max(0, round(0.95 * (len(ordered) - 1)))], 1),
                  "rerank_candidates": settings.RERANK_CANDIDATES}
    return {
        **timing,
        "k": k,
        "questions": evaluated,
        "skipped": len(questions) - evaluated,
        "chunks": len(chunks),
        "modes": {
            mode: {name: round(total / max(1, evaluated), 4) for name, total in values.items()}
            for mode, values in scores.items()
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare semantic, keyword and hybrid retrieval.")
    parser.add_argument("--k", type=int, default=5)
    parser.add_argument("--rerank", action="store_true", help="also evaluate hybrid + cross-encoder re-ranking")
    args = parser.parse_args()
    print(json.dumps(asyncio.run(evaluate(args.k, rerank=args.rerank)), indent=2))


if __name__ == "__main__":
    main()
