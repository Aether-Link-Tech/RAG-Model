# RAG Evaluation Report (EP-10: FR-052 – FR-056)

Run on 2026-12-25 03:36 with `python -m backend.evaluation.run`, code on `develop` (`6036313`).
Raw results: [`evaluation_results.json`](evaluation_results.json).

## Setup

| Item | Value |
| --- | --- |
| Answer model | Groq `qwen/qwen3.8-27b`, with `openai/gpt-oss-120b` as the Groq fallback (the production chain, FR-089) |
| Embeddings | `nomic-embed-text` (768 dimensions) through local Ollama |
| Vector store | In-memory ChromaDB, cosine distance (no database: every document belongs to one evaluation user, so the RLS re-check is not part of this run) |
| Corpus | 12 IT-policy documents (12 chunks) from `backend/evaluation/dataset.py` |
| Questions | 53 answerable with known answers, 8 unanswerable, 5 comparison scenarios, 10 follow-up scenarios |
| Provider behaviour | Groq's free tier allows 10 requests and 7,000 input tokens per minute on `qwen3.8-27b`. 45 answer calls hit that limit, were retried, and were then answered by `gpt-oss-120b`. Latency below includes those retries. |

## Retrieval quality (FR-052)

A chunk is relevant when it belongs to the right document and contains the answer phrase. Each question has
one relevant chunk, so P@5 cannot exceed 0.20; recall and MRR are the meaningful numbers.

| Metric | Value |
| --- | --- |
| Hit@1 (best chunk is relevant) | 0.91 |
| MRR | 0.94 |
| R@5 | 1.00 |
| P@5 | 0.20 |
| P@10 | 0.10 |

## Answer quality: standard vs context-aware RAG (FR-053, FR-055)

Same questions, same retrieval, same models. *Standard* sends the top 5 passages to the prompt and returns the
model's answer. *Context-aware* is the production answering path (`qa.prepare_from_passages` + `qa.answer`):
relevance cut, evidence sufficiency, injection cleaning, multi-document handling, token-budgeted context and
citation checks.

| Metric | Standard | Context-aware | Better |
| --- | --- | --- | --- |
| Correct answer (contains the expected fact) | 75% | 98% | context-aware |
| Citation points to the right passage | 98% | 100% | context-aware |
| Correct refusal on unanswerable questions | 100% | 100% | same |
| Hallucinated answer to an unanswerable question | 0% | 0% | same |
| Answers containing unsupported statements | 0% | 0% | same |
| False refusal on answerable questions | 0% | 0% | same |
| Answer latency P50 / P95 | 3.8 s / 4.9 s | 6.2 s / 8.5 s | standard |

Context-aware is better on 2 of the 6 quality metrics and equal on the other 4 (story target: better on at
least 3). Both pipelines refused all 8 unanswerable questions.

The one context-aware answer the scorer counted as wrong is correct: *"University accounts for new staff are
created 3 working days before their start date [1]."* The model wrote narrow no-break spaces (`U+202F`) around
"3", so the plain-text match on "3 working days" failed. Counted by hand, context-aware accuracy is 53 / 53.

## Performance (FR-054)

| Measure | Value | Target |
| --- | --- | --- |
| Query latency P50 / P95 (full answer, context-aware) | 6.2 s / 8.5 s | P95 < 5 s |
| Retrieval latency P50 / P95 (query embedding + search) | 1,588 ms / 2,423 ms | |
| Document processing (chunk + embed), mean / max | 2.77 s / 12.47 s | < 2 min per document |
| Failure rate, context-aware | 0% (0 of 61 questions) | < 2% |
| Failure rate, standard | 1 of 61 questions | |

P95 is above the 5 s target. Most of the gap comes from the free-tier rate limit: rate-limited calls wait for
the retries before the fallback model answers. Retrieval time is dominated by embedding the question on the
local CPU.

## Multi-document reasoning and follow-ups (FR-056)

| Measure | Value |
| --- | --- |
| Comparison relation correct (agree / contradict) | 5 / 5 |
| Both documents used in the comparison | 5 / 5 |
| Follow-up answered when sent on its own | 8 / 10 |
| Follow-up answered with the previous question prepended | 6 / 10 |

How the follow-up rows are measured: the harness sends the follow-up question alone, then the first and
second questions joined into one string, without the chat's query rewriter (FR-029) or conversation context
(AL-65); those are covered by `backend/tests/test_query_rewriter.py` and `test_conversation_context.py`. The
harness now also measures the chat path (router rewrite + history), so the next full run reports it.

Comparison scenarios:

| Question | Expected | Got |
| --- | --- | --- |
| Compare the paid annual leave in the 2025 and 2026 leave policies. | contradict | contradict |
| Do the 2025 and 2026 remote work policies agree? | contradict | contradict |
| Compare the password length rules in standard A and standard B. | agree | agree |
| What is the difference in backup retention between the old and new backup policy? | contradict | contradict |
| Do the HQ and campus travel rules agree on flight class? | agree | agree |

## Reading these numbers

- The corpus is small (12 documents, one chunk each). Long multi-chunk documents and OCR text are measured
  separately in [OCR_ACCURACY_ADAPTIVE.md](OCR_ACCURACY_ADAPTIVE.md).
- Answers come from two models (primary and fallback) because of the rate limit. A paid tier or a second
  `GROQ_API_KEYS` entry gives a single-model run and lower latency.
- One run, no repeats: hosted models are not fully deterministic, so expect small changes between runs.

## Re-running

```bash
conda run -n rag-model python -m backend.evaluation.run           # full run (about 15 min on the free tier)
conda run -n rag-model python -m backend.evaluation.run --quick   # 15 questions
```

The run needs `GROQ_API_KEY` (or `ALIBABA_API_KEY`) and Ollama with `nomic-embed-text`. It uses an in-memory
Chroma and touches no database. Run it when the Groq quota is fresh: a second full run on the same day ran out
of quota, and the harness then marks the report as not valid. This report was checked by hand against the
JSON; the next full run writes it automatically (`--report-only` rebuilds it from the JSON).
