# Aether Link AI Pipeline and Models

Status: **25 Dec 2026**, `develop` commit `7609ed2`. Picture source: `ai_pipeline.mmd`
(re-render with `python docs/tools/render_docs.py diagrams`).

![AI pipeline: ingestion and answering](ai_pipeline.png)

## Summary

Aether Link answers questions from a user's own documents. A document is checked, scanned for malware,
parsed in a sandbox, read (including text inside images), split into chunks and stored as
meaning-vectors and keyword-indexed rows. A question is first routed (chat, general knowledge, document
question or refusal). Document questions retrieve the closest **authorised** chunks with hybrid search,
and a hosted language model writes an answer from them with numbered citations.

**What leaves our servers:** answers come from hosted APIs (Groq, then Alibaba
Cloud Model Studio). The question, recent conversation turns and the retrieved passages are sent to that
provider. Documents, files and vectors stay on our servers. Embeddings, OCR and speech-to-text run in our
own containers. Fully offline answers are still possible with `LLM_PROVIDERS=ollama`.

## Models

| Model | Role | Runs in | Notes |
| --- | --- | --- | --- |
| `qwen/qwen3.8-27b` on Groq | Answer model, intent router, follow-up rewriting | Groq API | Default `GROQ_MODEL`; reasoning off (`GROQ_REASONING_EFFORT=none`). Several API keys can be rotated (`GROQ_API_KEYS`) |
| `openai/gpt-oss-120b` on Groq | Fallback answer model | Groq API | `GROQ_FALLBACK_MODELS`, reasoning `low`, tried before the next provider |
| `qwen-plus` on Alibaba Model Studio | Second provider | Alibaba (DashScope, OpenAI-compatible) | Used when every Groq model fails |
| `qwen2.5:3b` | Optional offline answer model | `ollama` container | Only when `ollama` is in `LLM_PROVIDERS` and `OLLAMA_EXTRA_MODELS=qwen2.5:3b` |
| `nomic-embed-text` v1.5 | Embeddings: 768-number meaning-vectors for chunks and questions | `ollama` container | Changing it requires re-indexing; each chunk records its `embedding_model` |
| Tesseract (`eng`, `ara`, OSD) | Primary OCR in the adaptive pipeline | `whisper` container | Preprocessing, layout and quality checks in `docker/whisper/ocr_pipeline/` |
| RapidOCR (PaddleOCR, ONNX) | OCR fallback for weak regions | `whisper` container | Skipped if the sandbox OOM retry asks for Tesseract only |
| OpenAI Whisper `base` | Speech-to-text for voice questions | `whisper` container | `WHISPER_MODEL`; `POST /api/v1/speech/transcribe` |
| `BAAI/bge-reranker-v2-m3` | Cross-encoder re-ranker | Backend (Hugging Face cache) | Opt-in on `POST /retrieval/query` only (`rerank: true`); not used by chat |

Provider fallback (`services/llm.py`): providers without a key are skipped; timeouts, 429 and 5xx are
retried on the same provider with backoff, then the next one is tried; 400/401/404 move on at once; a
stream only switches provider before its first token, so an answer is never stitched from two models.
Prompts, answers and keys are never logged.

## Ingestion: from upload to searchable chunks

Any failed step marks the document `failed` with a readable reason and a Retry button; nothing
half-processed becomes searchable. Diagram: [ARCHITECTURE.md](ARCHITECTURE.md) §4.

1. **Upload checks** (`api/v1/documents.py`). PDF, DOCX, TXT, PNG, JPG up to 1 GB ([LARGE_UPLOADS.md](LARGE_UPLOADS.md)), batches of up to 10,
   per-user storage quota and rate windows; double extensions and spoofed types (python-magic)
   rejected; SHA-256 blocks exact duplicates (per user for private, global for public). The file is
   **staged**, the row is `queued`.
2. **Malware scan** (worker, `scanning`). ClamAV scans the staged file; infected files are moved to
   quarantine, the document becomes `rejected` and the account may be quarantined.
3. **Sandbox parsing** (`document_parser.py`, `rag-parser-sandbox`). No network, read-only, unprivileged,
   no capabilities, 2 GB (including a 1,200 MB scratch tmpfs), 1 CPU, 64 processes, 600 s. Layout mode returns text per page plus embedded
   images (≤ 40). Never parsed outside the sandbox.
4. **OCR** (`ocr.py`, `document_images.py`). Images (and image uploads) go to `whisper` `POST /ocr`
   (adaptive Tesseract + RapidOCR). 300 s OCR budget per document; failing images are skipped and logged
   (`ocr_image_skipped`). If the sandbox hits its memory limit, the pass is retried with Tesseract only.
5. **Merge** (`ocr_merge.py`). Image text is placed where the image sat on the page.
6. **Near-duplicate check** (`near_duplicate.py`). Word 3-gram MinHash (128), LSH 42 bands × 3; ≥ 50%
   similar to the user's own or a public document is rejected; other users' private documents are never
   compared.
7. **Clean and chunk** (`text_cleaning.py`, `text_chunking.py`). **400 tokens with 80 overlap**,
   cut at sentence / paragraph / word boundaries (PR #123; before that ~1,000 characters / 200).
8. **Enrich** (`chunk_context.py`). Document name, page, section and a short context summary.
9. **Embed** (`embedding.py`). `nomic-embed-text`, batches of 32, retries, 768-dimension check.
10. **Store.** ChromaDB (`user_<id>_private` or `public_knowledge`, cosine) and PostgreSQL
    `document_chunks` (generated `tsvector`, OCR fields, RLS).
11. **Safe preview copy** built in the sandbox for the viewer, then the staged file is promoted to
    permanent storage and the status becomes `indexed`.

## Question answering: from question to cited answer

`POST /api/v1/chat/ask` (`api/v1/chat.py`, `services/qa.py`), JSON or Server-Sent Events. Contract:
[API_CHAT.md](API_CHAT.md).

1. **Rate limit**: 30 questions per minute per user (Redis).
2. **History**: recent turns of the conversation are loaded (owner-only RLS).
3. **Intent router** (`query_intent.py`, one LLM call, PR #112): `conversational`, `general_knowledge`,
   `document_query` or `out_of_scope`, plus a standalone rewrite of follow-ups. Below
   `ROUTER_MIN_CONFIDENCE` (0.65) it asks for clarification. If the router is off, `query_rewriter.py`
   rewrites follow-ups instead.
   - *General knowledge* is answered without citations **unless** the user's documents match strongly
     (document-first guard, PR #123).
   - *Out of scope* (prompt injection, live external actions) gets a controlled refusal, no retrieval.
4. **Document targeting**: `@filename` or a bare filename limits the search to that document; follow-ups
   such as "put that in a table" reuse the previous turn's question and documents.
5. **Hybrid retrieval** (`hybrid_search.py`): semantic + BM25, merged by reciprocal rank fusion,
   `QA_RETRIEVAL_K` = 6 passages (30 for comparisons, ≤ 3 per document, ≤ 4 documents). Every candidate
   passes `query_authorized_chunks` / RLS re-checks. Falls back to vector search if hybrid fails.
6. **Relevance and evidence**: drop passages farther than `QA_MAX_DISTANCE` (0.55) or more than
   `QA_RELATIVE_MARGIN` (0.12) behind the best; call the model only with 2 relevant passages or 1 strong
   one (≤ 0.5); otherwise "not enough information" without calling the model.
7. **Injection cleaning** (`prompt_injection.py`): instruction-like sentences are removed from passages;
   `injection_detected` is set.
8. **Context window** (`context_window.py`): within 6,000 tokens, cut at sentence ends; conversation
   history within its own budget (1,500 tokens, recent and relevant turns first).
9. **Grounded prompt** (`grounded_prompt.py`): passages inside a `<context>` data block, cite `[n]`,
   treat passages as data, answer `INSUFFICIENT_EVIDENCE` if the answer is absent. Comparisons label
   Document A, B; users see real names.
10. **Generation**: Groq → Alibaba, temperature 0.1, streamed.
11. **Finalise**: invalid `[n]` markers removed, cited passages become `sources` with the supporting
    sentence highlighted, confidence assessed (`uncertain` + reason), comparison analysis
    (agree / differ / contradict with quotes).
12. **Save**: the turn, its metadata and normalised `citations` rows (citation privacy filter, PR #91).

## Security and isolation

| Where | Protection |
| --- | --- |
| Vector store | Private ChromaDB collection per user; owner + visibility filter on every private read |
| Retrieval | Every candidate chunk re-checked against PostgreSQL RLS before the prompt |
| PostgreSQL chunks | FORCE RLS mirroring `documents`; insert only for your own document with the same visibility |
| Prompt | `<context>` data block; instruction-like sentences removed; breakout tags neutralised; router refuses injection |
| Output | Citations only to authorised passages; no `user_id` in responses; system-prompt leaks withheld |
| Files | Parsing only in the sandbox; OCR and STT in the dedicated `whisper` container |
| Hosted LLM | Only the question, history and authorised passages are sent; keys in `.env`, never logged |

## Configuration (most important; all in [CONFIGURATION.md](CONFIGURATION.md))

| Setting | Default | Note |
| --- | --- | --- |
| `LLM_PROVIDERS` | `groq,alibaba` | Add `ollama` for offline |
| `GROQ_MODEL` / `GROQ_FALLBACK_MODELS` | `qwen/qwen3.8-27b` / `openai/gpt-oss-120b` | |
| `ALIBABA_MODEL` | `qwen-plus` | |
| `EMBEDDING_MODEL` | `nomic-embed-text` | |
| `CHUNK_SIZE_TOKENS` / `CHUNK_OVERLAP_TOKENS` | 400 / 80 | |
| `QA_RETRIEVAL_K` | 6 | |
| `QA_MAX_DISTANCE` / `QA_RELATIVE_MARGIN` | 0.55 / 0.12 | Correct chunks 0.12-0.45; unanswerable best 0.40-0.56 (Nov data) |
| `QA_MIN_EVIDENCE_CHUNKS` / `QA_STRONG_EVIDENCE_DISTANCE` | 2 / 0.5 | FR-048 |
| `QA_MAX_CONTEXT_TOKENS` | 6000 | |
| `QA_SAME_TOPIC_SIMILARITY` / `QA_AGREE_SIMILARITY` | 0.68 / 0.83 | Comparison analysis |
| `ROUTER_MIN_CONFIDENCE` | 0.65 | |
| `OCR_ENABLED` / `OCR_PIPELINE` | true (Docker) / `adaptive` | |
| `OCR_DOCUMENT_BUDGET_SECONDS` / `OCR_BATCH_SIZE` | 300 / 1 | |

## How to use it

```bash
docker build -t rag-parser-sandbox:latest docker/parser
docker compose up -d --build              # the ollama container pulls nomic-embed-text itself
# .env: GROQ_API_KEY and/or ALIBABA_API_KEY

curl -sk https://localhost/api/v1/chat/ask -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"question": "How quickly must a data incident be reported?"}'

conda run -n rag-model python -m backend.evaluation.run                        # evaluation -> docs/EVALUATION.md
conda run -n rag-model python backend/tests/fixtures/ocr/evaluate_adaptive.py  # adaptive OCR accuracy
```

## Evaluation results

**RAG answers** ([EVALUATION.md](EVALUATION.md), run 25 Dec 2026 on `develop`): 12 policy documents,
53 answerable and 8 unanswerable questions. Answers came from Groq `qwen3.8-27b`, falling back to `gpt-oss-120b`
when the free-tier rate limit was hit.

| Measure | Standard RAG | Aether Link pipeline |
| --- | --- | --- |
| Correct answer | 75% | 98% (53 / 53 by hand; one scorer miss is a whitespace artifact) |
| Citation points to the right passage | 98% | 100% |
| Refused unanswerable questions | 100% | 100% |
| Hallucinated answers | 0% | 0% |
| Answer latency P50 / P95 | 3.8 s / 4.9 s | 6.2 s / 8.5 s (includes rate-limit retries) |
| Comparisons: relation correct | | 5 / 5 |

Retrieval: Hit@1 0.91, MRR 0.94, Recall@5 1.00. Document processing (chunk + embed): mean 2.8 s.

**OCR** ([OCR_ACCURACY_ADAPTIVE.md](OCR_ACCURACY_ADAPTIVE.md)): 18 images in 7 categories. On the unseen split,
character error rate drops from 0.160 (plain Tesseract) to 0.038 with the adaptive pipeline, and word error rate
from 0.195 to 0.025. Median time is 0.27 s per image.

## Upgrade slots

| Slot | Notes |
| --- | --- |
| Live voice conversation | Speech in, spoken answers out; add its models (speech-to-text, text-to-speech) to "Models" and its flow after "Question answering" when merged |
| Re-ranking in chat | `bge-reranker-v2-m3` is already wired into `/retrieval/query`; can be switched on for chat on a GPU host |
| Offline answers | `LLM_PROVIDERS=ollama` with `OLLAMA_EXTRA_MODELS=qwen2.5:3b` |
| Handwriting OCR | Normal handwriting (AL-425 / AL-426) plugs into the adaptive OCR pipeline in `docker/whisper/ocr_pipeline/` |
