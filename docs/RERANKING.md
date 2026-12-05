# Re-ranking (FR-026 / AL-230 to AL-232)

`POST /api/v1/retrieval/query` with `"rerank": true` re-orders the results with the
cross-encoder `BAAI/bge-reranker-v2-m3`. It is **off by default** because it is slow on CPU.

## How it works

1. Search runs in the requested mode, but returns `RERANK_CANDIDATES` (20) results instead
   of `top_k`. These are already authorized (AL-128) and above the relevance threshold.
2. The cross-encoder reads the question and each candidate together and scores it 0 to 1.
3. The best `top_k` are returned. Each result gets `rerank_score`, `score` becomes that
   value, and the response has `reranked: true`.
4. If the model cannot load or fails, results come back in search order with
   `reranked: false` and a message; the request does not fail.

## Model cache (AL-231)

- Loaded from the local Hugging Face cache first; downloaded once only when missing and
  `RERANKER_ALLOW_DOWNLOAD=True`.
- Download ahead of time: `python -m backend.app.scripts.download_models`, or in Docker
  `docker compose run --rm backend python -m backend.app.scripts.download_models`. Docker
  keeps it in the `hf_cache` volume shared by backend and worker. About 2.2 GB.
- Older `.env` files with `RERANKER_MODEL=bge-reranker-v2-m3` still work (`BAAI/` is added).
- CI does not download the model: tests use a fake re-ranker. The real-model test runs
  only with `RUN_RERANKER_MODEL=1`.

## Evaluation (AL-232)

`python -m backend.evaluation.retrieval_eval --k 1 --rerank`, the evaluation dataset
(53 questions, 12 chunks), `nomic-embed-text` embeddings, CPU only.

| Mode | Precision@1 | MRR |
|---|---|---|
| semantic | 0.91 | 0.94 |
| keyword | 0.98 | 0.98 |
| hybrid | 0.96 | 0.97 |
| **hybrid + rerank** | **1.00** | **1.00** |

Re-ranking time per question on CPU (12 candidates, since the dataset has 12 chunks):
median **6.9 s**, p95 **13.3 s**.

## Conclusion

Re-ranking gave the best ordering on this dataset, but adds several seconds per question
on CPU. Keep it opt-in until a GPU is available; then consider turning it on for chat.

## Limits

- The dataset is small; every mode already scores high, so the gain is a few questions.
- Timing depends on the machine; with 20 candidates it will be slower than measured here.
- Chat (`/chat/ask`) does not use re-ranking yet.
