# Relevance threshold (FR-027 / AL-233 to AL-235)

`POST /api/v1/retrieval/query` drops chunks that are not relevant enough, and sets
`no_relevant_results: true` when nothing is left.

## Relevance (0 to 1)

| Mode | `relevance` |
|---|---|
| semantic | cosine similarity |
| keyword | BM25 score divided by the score of an average chunk holding every query term once, capped at 1 |
| hybrid | the higher of the two; a chunk is kept if **either** passes its threshold |

Results are still ordered by `score`.

## Defaults

| Setting | Default |
|---|---|
| `RETRIEVAL_MIN_SIMILARITY` | 0.5 |
| `RETRIEVAL_MIN_KEYWORD_RELEVANCE` | 0.2 |

A request may send `min_relevance` (0 to 1) to replace both; 0 turns the threshold off.

## Tuning data

`python -m backend.evaluation.threshold_eval`, model `nomic-embed-text`, the evaluation
dataset (53 answerable and 8 unanswerable questions, 12 chunks).

| Semantic threshold | Answerable kept | Unanswerable rejected |
|---|---|---|
| 0.45 | 100% | 12.5% |
| **0.50** | **100%** | **62.5%** |
| 0.55 | 100% | 75% |
| 0.60 | 83% | 87.5% |

| Keyword threshold | Answerable kept | Unanswerable rejected |
|---|---|---|
| 0.10 | 98% | 37.5% |
| **0.20** | **98%** | **75%** |
| 0.30 | 91% | 87.5% |
| 0.35 | 89% | 100% |

0.55 did as well or better on this data, but 0.60 already loses 17% of answers, so 0.5
leaves a margin.

## Limits

- The dataset is very small; re-run the script on real documents before relying on it.
- The combined hybrid rule was not measured. Because either side can pass a chunk, it
  rejects no more than the stricter side alone.
- Keyword relevance depends on the visible corpus, so it shifts as documents are added.
- Chat answering keeps its own cut-off (`QA_MAX_DISTANCE`).
