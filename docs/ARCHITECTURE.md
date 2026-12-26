# Architecture, Data Flow & Database Workflow

Secure AI-powered document intelligence and context-aware RAG system (team Aether Link, Jira `AL`).

This document describes the system as built on `develop` (commit `7609ed2`, 25 Dec 2026, end of
Sprint 4). Every diagram and table matches the code on that branch.

Related documents: data model in [ERD.md](ERD.md), data flows in [DFD.md](DFD.md), models and the
answer pipeline in [AI_PIPELINE.md](AI_PIPELINE.md), every endpoint in [API_REFERENCE.md](API_REFERENCE.md),
every setting in [CONFIGURATION.md](CONFIGURATION.md), history in [CHANGELOG.md](CHANGELOG.md).

---

## 1. System components

All services run in Docker Compose (`docker-compose.yml`). Every port is bound to `127.0.0.1`; browsers
reach the app only through Caddy on HTTPS.

| Service (container) | Tech | Host port | Role |
|---|---|---|---|
| `caddy` (`rag_caddy`) | Caddy 2.8 | 80 / 443 | HTTPS entry point (TLS 1.3, local certificate), forwards to the frontend |
| `frontend` (`rag_frontend`) | React 19 + Vite 8 + Tailwind 4, served by nginx | not published | Single-page app; nginx proxies `/api` to the backend |
| `backend` (`rag_backend`) | FastAPI + Uvicorn, Python 3.11 | 8000 | REST API under `/api/v1`, runs migrations at start |
| `worker` (`rag_worker`) | Celery (same image as backend) | – | Background document processing (scan, parse, OCR, chunk, embed) |
| `postgres` (`rag_postgres`) | PostgreSQL 17 | 5432 | Users, documents, chunks, conversations, citations, audit log; RLS |
| `redis` (`rag_redis`) | Redis 7 | 6379 | Celery broker, token blacklist, rate limits, guest question counters |
| `chromadb` (`rag_chromadb`) | ChromaDB | 8001 | Vectors: `public_knowledge` + one `user_{id}_private` collection per user |
| `ollama` (`rag_ollama`) | Ollama | 11434 | **Embeddings only** (`nomic-embed-text`); optional offline answer model |
| `whisper` (`rag_whisper`) | FastAPI service, ONNX Runtime | 9000 | OCR only (`POST /ocr`): Tesseract, RapidOCR PP-OCRv6 small as fallback, handwritten pages straight to PP-OCRv6 (AL-426). No speech model, no PyTorch |
| `whisper-voice` (`rag_whisper_voice`) | FastAPI service, faster-whisper + Kokoro | 9001 | Speech-to-text (`POST /transcribe`) and text-to-speech (`POST /synthesize`) for dictation and live voice |
| `clamav` (`rag_clamav`) | ClamAV 1.4 | 3310 | Malware scan of every upload |
| `parser-sandbox` | `rag-parser-sandbox:latest` | – | Image only (`--profile parser-build`); the backend/worker start one throwaway container per file |
| `integrity-check` | backend image | – | Opt-in (`--profile ops`): daily PostgreSQL ↔ ChromaDB ↔ file storage check |
| Hosted LLM APIs | Groq, then Alibaba Cloud Model Studio | – | **Answer generation** and intent routing (FR-089). Outside our servers |
| Firebase Authentication | Google Sign-In | – | Identity provider; the backend exchanges the Firebase ID token for its own JWTs |

> **Upgrade slot: live voice conversation.** Speech in, spoken answers out, with the same permissions
> and citations as typed chat. Its service, endpoints and settings will be added to this table, §5 and
> [API_REFERENCE.md](API_REFERENCE.md) when it is merged into `develop`.

```mermaid
flowchart LR
    U([Browser]) -->|https://localhost| CA[Caddy :443]
    CA --> FE[nginx + React SPA]
    FE -->|/api, Bearer JWT| API[FastAPI backend]
    U -.->|Google popup| FB[[Firebase Auth]]
    API -->|verify ID token| FB
    API -->|rag_app role, RLS| PG[(PostgreSQL 17)]
    API --> RD[(Redis)]
    RD --> WK[Celery worker]
    API -->|HTTP| CH[(ChromaDB)]
    WK --> CH
    WK --> PG
    API -->|embed| OL[Ollama<br/>nomic-embed-text]
    WK -->|embed| OL
    WK -->|scan| AV[ClamAV]
    WK -->|docker run| SB[[Parser sandbox<br/>no network]]
    WK -->|images| WH[whisper: OCR]
    API -->|audio| WH2[whisper-voice: STT + TTS]
    API -->|prompts + passages| LLM[[Groq / Alibaba<br/>hosted LLM APIs]]
    API --> FS[[File storage<br/>uploads volume]]
    WK --> FS
```

**Privacy boundary.** Documents, vectors and files stay on our servers. With the hosted answer models
(default since 18 Dec, PR #100), **the question and the retrieved passages are sent to Groq or
Alibaba**. Put `ollama` first in `LLM_PROVIDERS` (and pull `qwen2.5:3b`) for fully offline answers.

---

## 2. Code map

| Layer | Path | Responsibility |
|---|---|---|
| Entry point | `backend/app/main.py` | App, CORS, routers, `/` and `/api/health` |
| Routes | `backend/app/api/v1/` | `auth`, `users`, `admin`, `admin_chroma`, `documents`, `collections`, `retrieval`, `keyword_search`, `live_search`, `chat`, `public`, `speech` |
| Dependencies | `backend/app/api/deps.py` | `CurrentUser`, `AdminUser`, `DbSession`: decode JWT, check blacklist, load user, bind RLS |
| Core | `backend/app/core/` | `config.py` (settings), `security.py` (JWT), `crypto.py` (AES-256-GCM), `roles.py`, `redis.py`, `celery_app.py` |
| DB | `backend/app/db/` | `session.py` (async engine as `rag_app`), `rls.py` (transaction-local context), `rls_policies.py` (shared RLS helper), `chroma.py`, `locks.py` (per-user advisory locks) |
| Models | `backend/app/models/` | 14 tables, see [ERD.md](ERD.md) |
| Schemas | `backend/app/schemas/` | Pydantic request/response models |
| Background jobs | `backend/app/tasks/document_tasks.py` | Celery task: scan → process → promote, with time limits and retries |
| Upload & storage | `services/upload_limits.py`, `clamav.py`, `quarantine.py`, `hash_service.py`, `storage_paths.py`, `processing_queue.py` | Batch/rate/storage limits, malware scan, per-user folders, staging, processing slots |
| Parsing | `services/document_parser.py`, `docker/parser/runner.py` | Sandboxed text/layout extraction and safe preview copy |
| OCR | `services/ocr.py`, `document_images.py`, `ocr_merge.py`, `docker/whisper/ocr_pipeline/` | Images → whisper `/ocr` → text placed where the image was |
| Text | `services/text_extraction.py`, `text_cleaning.py`, `text_chunking.py`, `chunk_context.py` | Clean, split (400 tokens / 80 overlap, sentence-aware), enrich |
| Duplicates | `services/near_duplicate.py`, `text_similarity.py` | MinHash + LSH near-duplicate check |
| Embedding & vectors | `services/embedding.py`, `vector_store.py` | Ollama embeddings; owner-scoped Chroma reads; `query_authorized_chunks` |
| Search | `services/keyword_search.py`, `keyword_tokenizer.py`, `hybrid_search.py`, `rank_fusion.py`, `retrieval_filters.py`, `reranker.py`, `live_search_limits.py` | BM25, hybrid (RRF), filters, optional cross-encoder |
| Answering | `services/qa.py`, `query_intent.py`, `query_rewriter.py`, `conversation_context.py`, `context_window.py`, `grounded_prompt.py`, `prompt_injection.py`, `multi_doc.py`, `answer_confidence.py`, `source_highlight.py`, `llm.py` | Intent routing, retrieval, prompt, hosted LLM with fallback, citations |
| Conversations | `services/conversation_store.py` | Save turns and citations, citation privacy filter |
| Admin & safety | `services/user_wipe.py`, `user_health.py`, `audit_log.py`, `integrity_check.py`, `chroma_admin.py` | Wipe, health stats, audit trail, cross-layer check, ChromaDB admin |
| Speech | `services/speech.py` | Forward audio to whisper `/transcribe` |
| Migrations | `backend/alembic/versions/` | 27 revisions, head `a6c2e9f4b8d1` |
| Evaluation | `backend/evaluation/` | `run.py`, `retrieval_eval.py`, `threshold_eval.py`, `dataset.py` |
| Tests | `backend/tests/` | 88 files, ~1,050 test functions; `frontend/src/**/*.test.ts(x)` ~166 Vitest cases |

---

## 3. Authentication, sessions and RLS

### 3.1 Sign-in (Firebase Google-only, since 16 Dec, PR #98)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant F as Firebase Auth
    participant A as POST /api/v1/auth/firebase
    participant DB as PostgreSQL
    participant R as Redis

    B->>F: signInWithPopup(GoogleAuthProvider)
    F-->>B: Firebase ID token
    B->>A: {id_token}
    A->>F: verify_id_token(check_revoked=True)
    A->>A: require sign_in_provider = google.com and email_verified
    A->>DB: find user by firebase_uid, else by email, else create (role = user)
    alt user deleted or quarantined
        A-->>B: 401 / 403
    end
    A-->>B: access JWT (HS256, iss/aud, 24 h) + refresh JWT (7 days)
    Note over B,A: POST /auth/refresh rotates the pair; POST /auth/logout<br/>puts the token digest on the Redis blacklist (fails closed if Redis is down)
```

Google is the only sign-in method; `/signup` and `/verify-email` in the UI lead to `/login`. The first admin
is promoted by hand (see README "First admin").

### 3.2 Every protected request

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant D as deps.get_current_user
    participant R as Redis
    participant DB as PostgreSQL (rag_app)
    participant H as Route handler

    C->>D: Authorization: Bearer <JWT>
    D->>D: verify signature, exp, iss, aud, sub = UUID
    D->>R: token digest blacklisted?
    alt invalid, expired or blacklisted
        D-->>C: 401
    end
    D->>DB: SELECT user WHERE id = sub AND NOT is_deleted
    D->>DB: SET LOCAL ROLE rag_app; app.user_id; app.user_role
    Note over D,DB: after_begin hook re-applies the settings on every new transaction
    D->>H: current_user
    H->>DB: queries filtered by app code AND RLS policies
    H-->>C: response
```

- Identity comes only from the JWT `sub`; no request field names a user.
- RLS settings are **transaction-local**, so they never leak to the next request on a pooled connection.
- A transaction without `app.user_id` sees 0 rows (fails closed). Guests run as `app.user_role = 'guest'`.
- Writes by a user check `users.status` and take a per-user advisory lock (`db/locks.py`), so a wipe or
  quarantine cannot race an upload.

---

## 4. Document upload and processing

### 4.1 Upload request (synchronous part, `POST /api/v1/documents`)

```mermaid
flowchart TD
    A[POST /documents<br/>file, visibility, collection_id] --> L{user active?<br/>batch / rate / storage limits}
    L -- no --> X0[403 / 413 / 429 + Retry-After]
    L -- yes --> B{extension allowed?<br/>.pdf .docx .txt .png .jpg .jpeg}
    B -- no --> X1[400 + audit log]
    B -- yes --> C{double extension<br/>or hidden archive?}
    C -- yes --> X2[400 + audit log]
    C -- no --> D[Stream to staging file<br/>SHA-256 + size, abort over 1 GB]
    D --> E{python-magic type<br/>matches extension?}
    E -- no --> X3[400 + audit log]
    E -- yes --> F{exact duplicate?<br/>private: same user + hash<br/>public: same hash anywhere}
    F -- yes --> X4[409 names the existing document]
    F -- no --> G[INSERT documents status = queued, staged_at = now<br/>RLS: user_id = app.user_id]
    G --> H[enqueue Celery job]
    H --> R[201 DocumentResponse]
```

`POST /documents/upload-check` lets the UI test a whole batch (names, sizes) before sending any file
(FR-087). Too many rejected uploads in a short window quarantine the account automatically (FR-074).

### 4.2 Background processing (Celery worker, staged pipeline FR-091)

```mermaid
flowchart TD
    Q[(Redis job)] --> S1{processing slot free?<br/>MAX_PROCESSING_PER_USER = 2}
    S1 -- no --> Q2[stay queued, retry in 15 s]
    S1 -- yes --> S2[status = scanning<br/>ClamAV scan of the staged file]
    S2 -- infected --> RJ[status = rejected<br/>file to quarantine, audit log,<br/>auto-quarantine user]
    S2 -- scanner down --> RT[Celery retry]
    S2 -- clean --> P1[status = processing<br/>processing_deadline = size-based limit]
    P1 --> P2[Sandbox: text + layout + images<br/>PyPDF2 / python-docx / PyMuPDF]
    P2 --> P3[OCR images in whisper /ocr<br/>300 s budget per document]
    P3 --> P4[Merge OCR text at image position]
    P4 --> P5{near-duplicate ≥ 50%<br/>of own or public doc?}
    P5 -- yes --> FD[status = failed, names the document]
    P5 -- no --> P6[Clean → chunk 400 tokens / 80 overlap<br/>→ enrich page, section, summary]
    P6 --> P7[Embed nomic-embed-text, 768 dims]
    P7 --> P8[(Chroma: user_id_private or public_knowledge)]
    P7 --> P9[(PostgreSQL document_chunks + tsvector)]
    P9 --> P10[Sandbox: safe preview copy]
    P10 --> P11[Promote staged file to permanent folder<br/>status = indexed]
    P2 -- error / timeout / OOM --> FX[status = failed + readable reason<br/>Retry button]
```

- Any failed step marks the document `failed` with a readable message; nothing half-processed is
  searchable. `POST /documents/{id}/retry` re-queues it.
- A document still `processing` after its `processing_deadline` is marked `failed` (stuck job).
- The viewer (`GET /documents/{id}/content`) serves only the **safe preview copy** built in the sandbox,
  never the original. The original is downloadable by its owner only (`GET /documents/{id}/download`).
- If the sandbox runs out of memory on the OCR pass, the image pass is retried with Tesseract only;
  if images still cannot be read, a PDF/DOCX keeps its text without image text (PR #122).

### 4.3 Sandboxed file parsing (FR-067 / AL-163, AL-164)

Untrusted files are parsed only inside a throwaway container from `rag-parser-sandbox:latest`:

| Control | Setting |
|---|---|
| Network | `--network none` |
| Filesystem | `--read-only` root, `--tmpfs /tmp:rw,noexec,nosuid,size=1200m` (`PARSER_TMPFS_SIZE`) |
| User and privileges | `--user 10001:10001`, `--cap-drop ALL`, `--security-opt no-new-privileges:true` |
| Resources | 2 GB RAM including the tmpfs (no swap), 1 CPU, 64 PIDs |
| Time | 600 s (`PARSER_TIMEOUT_SECONDS`), then `docker rm -f` |
| Input | streamed on stdin (`PARSER_INPUT_MODE=stdin`, default); optional read-only mount (`mount`) |
| Output caps | 200 MB text, 400 MB layout (≤ 40 images, 20 MB), 48 MB preview |
| Cleanup | `docker rm -f` on success, timeout, failure and cancellation |
| Failure policy | **Fail closed**: never falls back to in-process parsing. In-process parsing only in tests with `PARSER_SANDBOX_ENABLED=False` |

Sizes and times are set for 1 GB uploads; every limit on the way (nginx, ClamAV, sandbox, OCR) is listed in
[LARGE_UPLOADS.md](LARGE_UPLOADS.md).

Modes: `text`, `layout` (text blocks + embedded images with page and bounding box) and `preview`
(safe PDF/PNG/JPG/TXT copy for the viewer). OCR itself runs in the `whisper` service, not in the
sandbox (moved there in PR #123).

### 4.4 Document status lifecycle

```mermaid
stateDiagram-v2
    [*] --> queued: upload accepted (file staged)
    queued --> scanning: slot claimed
    scanning --> rejected: malware found
    scanning --> queued: scanner unavailable (retry)
    scanning --> processing: clean
    queued --> processing: re-index (file already verified)
    processing --> indexed: chunks + vectors + preview stored
    processing --> failed: parse / OCR / duplicate / embed error, or deadline passed
    failed --> queued: retry
    indexed --> queued: replace file (PUT)
    rejected --> [*]
    indexed --> [*]: delete
    note right of queued: 'pending' is the older name,\nkept for existing rows
```

---

## 5. Search and question answering

### 5.1 Retrieval authorization (AL-128, FR-025)

ChromaDB has no row-level security, so every vector hit is re-checked against PostgreSQL:

```mermaid
sequenceDiagram
    autonumber
    participant R as Retrieval / chat route
    participant V as vector_store.query_authorized_chunks
    participant CH as ChromaDB
    participant PG as PostgreSQL (RLS)

    R->>V: query_authorized_chunks(db, user_id, embedding, ...)
    V->>CH: public_knowledge + user_{id}_private (private_owner_filter)
    CH-->>V: candidate chunks
    V->>PG: one batch SELECT of the candidates' documents
    Note over PG: RLS hides other users' private documents
    V->>V: drop chunks whose document is missing, not readable,<br/>not indexed, or disagrees with chunk metadata
    V-->>R: authorized chunks only (user_id stripped)
```

Keyword (BM25) and hybrid search use the same two collections and pass their candidates through the same
authorization step. Errors return 503 with a generic message, never partial unverified data. Details:
[RETRIEVAL_AUTHORIZATION.md](RETRIEVAL_AUTHORIZATION.md).

### 5.2 Search endpoints

| Endpoint | Modes | Notes |
|---|---|---|
| `POST /retrieval/query` | `semantic`, `keyword`, `hybrid` (RRF, k = 60) | Filters, relevance threshold ([RELEVANCE_THRESHOLD.md](RELEVANCE_THRESHOLD.md)), optional `rerank: true` ([RERANKING.md](RERANKING.md)) |
| `POST /retrieval/keyword` | BM25 | Per-user index cached 300 s |
| `POST /retrieval/live` | keyword, hybrid from 3+ characters | Search-as-you-type in the UI; per-user rate limits (FR-097) |

### 5.3 Chat answer (`POST /chat/ask`)

```mermaid
flowchart TD
    Q[Question + conversation_id] --> RL{rate limit<br/>30 / min per user}
    RL --> H[Load recent turns]
    H --> IR[Intent router: one LLM call<br/>intent + standalone question]
    IR -->|conversational| C1[Reply without documents]
    IR -->|general knowledge| GK{documents match strongly?}
    GK -- yes --> DQ
    GK -- no --> C2[General answer, no citations]
    IR -->|out of scope / injection| C3[Controlled refusal]
    IR -->|document query| DQ[Resolve @filename mentions<br/>follow-ups reuse previous documents]
    DQ --> HS[Hybrid search: semantic + BM25<br/>authorized chunks only]
    HS --> CUT[Relevance cut + evidence sufficiency]
    CUT -- not enough --> INS[Not enough information]
    CUT -- enough --> INJ[Remove instruction-like sentences]
    INJ --> CW[Context window ≤ 6,000 tokens]
    CW --> GP[Grounded prompt: passages in context block, cite n]
    GP --> LLM[Groq → Alibaba fallback<br/>streamed tokens]
    LLM --> FIN[Check markers, attach sources + highlights,<br/>confidence, comparison analysis]
    FIN --> SAVE[(messages + citations, RLS)]
    FIN --> OUT[Answer + sources]
```

Citation markers are checked (invalid `[n]` removed) and confidence is assessed for every answer.
Full detail: [AI_PIPELINE.md](AI_PIPELINE.md) and [API_CHAT.md](API_CHAT.md).

### 5.4 Guest Q&A on the landing page

`POST /public/ask` answers over **showcase** documents only (public, indexed, picked by an admin). No
sign-in, no conversation, nothing stored; excerpts of at most 400 characters; per-browser and per-IP
daily limits counted in Redis (fails closed if Redis is down).

---

## 6. Storage layout

### 6.1 Files (`UPLOAD_DIR`, the `uploads_data` volume in Docker)

```
UPLOAD_DIR/
├── users/<user_id>/documents/
│   ├── <document_id>.<ext>                    original (owner download only)
│   ├── .upload.<document_id>.<rand>.<ext>.tmp staging file until scanned and processed
│   ├── previews/<document_id>.<pdf|png|jpg|txt> safe preview copy for the viewer
│   └── images/<document_id>/...               images extracted for OCR
└── public/documents/                          same layout for public documents
CLAMAV_QUARANTINE_DIR/<user_id>/<document_id>  infected files (never served)
```

All paths are built and checked by `services/storage_paths.py`: safe filenames, no symlinks, no
traversal, every path must stay inside its root (fail closed).

### 6.2 Vectors (ChromaDB)

| Collection | Name | Metadata | Who can read |
|---|---|---|---|
| Public | `CHROMA_PUBLIC_COLLECTION` (`public_knowledge`) | `visibility=public` | Any signed-in user; guests only for showcase documents |
| Private | `user_{user_id}_private` | `visibility=private`, `user_id` | Owner only; every read uses `private_owner_filter()` |

Admins manage the vector store at `/admin/chromadb` (`/api/v1/admin/chromadb/*`): connection status,
collections and their chunks, documents across collections, bulk delete and download, and an
integrity report.

---

## 7. Database workflow

### 7.1 Roles and connections

| Connection | Setting | Role | Used by |
|---|---|---|---|
| Migrations | `MIGRATION_DATABASE_URL` → falls back to `DATABASE_URL` | `postgres` (superuser) | Alembic, test teardown |
| Runtime | `APP_DATABASE_URL` → derived from `APP_DB_USER` / `APP_DB_PASSWORD` | `rag_app` | FastAPI, worker, tests |

`rag_app` is `LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT`. Outside development, startup refuses the default
`SECRET_KEY`, a `postgres` runtime user or the default app password.

### 7.2 Row-level security

FORCE RLS on every table except `users` and `alembic_version` ([ERD.md](ERD.md) "Security notes").

| Table | Policy summary |
|---|---|
| `documents` | SELECT: public, or own private; guests: public + showcase + indexed. INSERT: own. UPDATE/DELETE: own; public also by admin |
| `document_chunks`, `document_images`, `document_fingerprints`, bands | Own rows and public rows readable; insert only for own document with matching visibility |
| `collections`, `conversations`, `messages`, `citations` | Owner only (admins cannot read conversations) |
| `roles`, `user_roles` | Read own role; admins manage |
| `security_audit_log` | Admin read only |

### 7.3 Migrations

27 revisions in one linear chain; the full list is in [ERD.md](ERD.md) "Migration chain". The backend
container runs `alembic upgrade head` at start. CI fails if there is more than one head.

### 7.4 Adding a new table

1. Add the SQLAlchemy model in `backend/app/models/` and import it in `models/__init__.py`.
2. `conda run -n rag-model alembic -c backend/alembic.ini revision --autogenerate -m "..."` and **review** the file.
3. In the same migration, protect the table:
   ```python
   from backend.app.db.rls_policies import owner_rls_sql, drop_owner_rls_sql

   def upgrade():
       op.create_table("my_table", ...)          # must have a user_id column
       for statement in owner_rls_sql("my_table"):
           op.execute(statement)                 # GRANT + ENABLE/FORCE RLS + owner policy

   def downgrade():
       for statement in drop_owner_rls_sql("my_table"):
           op.execute(statement)
       op.drop_table("my_table")
   ```
   Options: `privileges="SELECT, INSERT"` to grant less; `admin_can_read=True` only for data admins may
   see (never document text or conversations). Tables with special rules keep hand-written policies.
4. `alembic upgrade head`, then the tests. Add the table to `backend/tests/test_rls_per_table.py`.
5. `backend/tests/test_rls_guard.py` fails CI for any table without FORCE RLS and a policy.
6. Without step 3, every request that touches the table fails with **permission denied**.

### 7.5 Integrity check (FR-075)

`python -m backend.app.scripts.integrity_check [--repair] [--json report.json]` compares PostgreSQL,
ChromaDB and file storage: orphan or misplaced vectors (critical if a private chunk sits in the public or
another user's collection), missing files, files outside the owner's folder, indexed documents without
vectors. Read-only by default; `--repair` removes bad vectors and marks missing-file documents failed.
Exit code 0 clean, 1 issues, 2 critical. Daily: `docker compose --profile ops up -d integrity-check`.
`GET /admin/chromadb/integrity` gives a separate, ChromaDB-side report in the admin UI.

---

## 8. Testing and CI

| Suite | Command | Notes |
|---|---|---|
| Backend | `cd backend && conda run -n rag-model python -m pytest tests -q` | Needs PostgreSQL at `DATABASE_URL`, migrated to head. Chroma and Ollama are faked |
| Isolation only | `python -m pytest tests -m isolation` | TC-ISO-01 … 10, see [FR-057_SECURITY_ISOLATION_REPORT.md](FR-057_SECURITY_ISOLATION_REPORT.md) |
| Frontend | `cd frontend && npm test` | Vitest |
| Evaluation | `python -m backend.evaluation.run` | Writes [EVALUATION.md](EVALUATION.md) |

> Never run pytest inside the running `rag_backend` container or against the live `rag_db`: tests write
> and delete rows. Use a separate test database.

CI (`.github/workflows/backend-tests.yml`) runs on pushes and PRs to `develop` and `main`: PostgreSQL 17
service, Python 3.11, builds the parser sandbox, checks a single Alembic head, migrates, runs the
isolation suite, then the full suite. With `CI=true`, database tests fail instead of skipping.

---

## 9. Requirements map (`develop`, 24 Dec 2026)

| Area | Requirements | Implementation |
|---|---|---|
| Accounts | Registration, verification, login, logout | Google sign-in via Firebase (`POST /auth/firebase`, verified email), access + refresh JWT, Redis blacklist on logout |
| Access control | RBAC, document-level access, cross-user isolation | `roles` / `user_roles`, `require_roles`, guest role; RLS on 13 tables; per-user Chroma collections; TC-ISO-01 … 10 |
| Encryption | Transport and stored secrets | TLS 1.3 via Caddy; AES-256-GCM for audit-log IP addresses |
| Documents | Upload, view, download, update, delete, collections | PDF, DOCX, TXT, PNG, JPG up to 1 GB; per-user storage limit (admin-adjustable); safe preview viewer; owner download; `PUT` re-index; cascade delete; `/collections` |
| Validation | File checks | Extension, double extension, python-magic, size, SHA-256, ClamAV, near-duplicates |
| Processing | Extraction, cleaning, chunking, enrichment, embeddings, indexing, errors | Sandbox parsing, OCR, 400/80-token chunks with page and section, `nomic-embed-text`, Celery with per-user slots, `failed` + Retry |
| Retrieval | Semantic, keyword, hybrid, filters, re-ranking, threshold | `/retrieval/query` (semantic, keyword, hybrid RRF, filters, optional cross-encoder), `/retrieval/keyword`, `/retrieval/live`; 0.5 / 0.2 thresholds |
| Answering | Q&A, rewriting, context window, grounding, insufficient evidence, multi-document | `POST /chat/ask`: intent router with standalone rewrite, 6,000-token window, grounded prompt, evidence rule, comparisons |
| Conversations | Memory, history, follow-ups | Conversations and messages, recent-turn history, follow-up reformatting, context prioritisation |
| Evidence | Citations, evidence inspection, uncertainty, citation privacy | `citations` table, per-source attribution, evidence inspector, `uncertain` badge, citation privacy filter |
| AI safety | Sufficiency, fabricated citations, prompt injection | Evidence rule, marker check, injection cleaning, router refusal, compromised-answer guard |
| Quality | Evaluation, security testing | `backend/evaluation/` harness ([EVALUATION.md](EVALUATION.md)); ~1,050 backend and ~166 frontend tests in CI |
| Operations | Reliability, data deletion | Restart policies, LLM provider fallback, Celery retries, integrity check; admin wipe, account deletion |
| Voice | Spoken questions | `POST /speech/transcribe` (Whisper). *Upgrade slot: live voice conversation* |

## 10. Upgrade slots

Places reserved for the next features, so they can be documented without restructuring:

| Slot | Where it will be documented |
|---|---|
| Live voice conversation (speech in, spoken answers out) | §1 components, §5 a new "Voice" subsection, [API_REFERENCE.md](API_REFERENCE.md) Speech, [CONFIGURATION.md](CONFIGURATION.md) Speech, slide 01 |
| New tables or columns | [ERD.md](ERD.md) diagram, constraints and migration chain; re-render with `python docs/tools/render_docs.py` |
| New endpoints | [API_REFERENCE.md](API_REFERENCE.md) and, for chat, [API_CHAT.md](API_CHAT.md) |
| New models or providers | [AI_PIPELINE.md](AI_PIPELINE.md) "Models", slide 05 |
| Every merged PR | [CHANGELOG.md](CHANGELOG.md) |
