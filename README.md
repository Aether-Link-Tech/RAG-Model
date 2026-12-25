# Aether Link — Secure Document Intelligence & Context-Aware RAG

> **Team:** Aether Link (Jira project `AL`) · **Branch documented:** `develop` (`6036313`, 24 Dec 2026, end of Sprint 4)
> **Repository:** `Aether-Nova-Dev/RAG-Model`

Aether Link lets each user upload their own documents and ask questions about them. Answers cite the
exact passages they come from, and no user can ever see another user's private documents. Files are
virus-scanned and parsed in an isolated sandbox, text inside images is read with OCR, and access is
enforced by PostgreSQL row-level security as well as by the API.

![System architecture](docs/presentation/01_system_architecture.png)

---

## What it does

| Area | Features |
|---|---|
| **Accounts** | Google Sign-In (Firebase) exchanged for our own JWT session; roles `user` / `admin`; guests on the landing page |
| **Documents** | Upload PDF, DOCX, TXT, PNG, JPG (≤ 25 MB, batches of 10); private or public; collections; re-index, retry, publish, delete; safe in-browser viewer; owner-only download |
| **Processing** | Staged upload → ClamAV scan → sandboxed parsing → OCR of images → near-duplicate check → 400-token chunks → embeddings → ChromaDB + PostgreSQL |
| **Search** | Semantic, keyword (BM25) and hybrid search with filters, relevance threshold, optional re-ranking, search-as-you-type |
| **Chat** | Streamed answers with `[n]` citations, highlighted evidence, follow-ups with conversation memory, `@file` targeting, document comparisons, voice dictation |
| **Admin** | User health, quarantine, data wipe, roles, showcase documents for guests, security audit log, ChromaDB management |
| **Security** | RLS on 13 tables, per-user vector collections, parser sandbox, prompt-injection cleaning, rate limits, encrypted audit IPs, HTTPS only |

---

## Architecture at a glance

| Component | Technology | Port (localhost) | Purpose |
|---|---|---|---|
| Web entry | Caddy 2.8 | 443 / 80 | HTTPS (TLS 1.3), the only public entry |
| Frontend | React 19, TypeScript, Vite 8, Tailwind 4, nginx | via Caddy | Single-page app |
| Backend API | FastAPI, Python 3.11 | 8000 | REST API under `/api/v1`, OpenAPI at `/docs` |
| Worker | Celery | – | Background document processing |
| Database | PostgreSQL 17 | 5432 | Relational data with row-level security |
| Queue / cache | Redis 7 | 6379 | Celery broker, token blacklist, rate limits |
| Vector DB | ChromaDB | 8001 | Private collection per user + public collection |
| Embeddings | Ollama `nomic-embed-text` (768 dims) | 11434 | Chunk and question vectors |
| OCR + speech | `whisper` service: Tesseract + RapidOCR, OpenAI Whisper | 9000 | Text in images, voice questions |
| Antivirus | ClamAV 1.4 | 3310 | Scan every upload |
| Parser sandbox | `rag-parser-sandbox` (Docker) | – | Isolated parsing, no network |
| Answer models | Groq `qwen/qwen3.8-27b` → `openai/gpt-oss-120b` → Alibaba `qwen-plus` | – | Intent routing and grounded answers (hosted) |
| Identity | Firebase Authentication (Google) | – | Sign-in |

Documents, files and vectors stay on our server. The question, recent turns and the authorised passages
are sent to the hosted answer model.

Full detail: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

---

## Quickstart (Docker, recommended)

Prerequisites: Docker Desktop, Git, and a Groq API key (and optionally an Alibaba Model Studio key).

```bash
# 1. Configuration
cp .env.example .env
#    Set at least: SECRET_KEY, GROQ_API_KEY, FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL /
#    FIREBASE_PRIVATE_KEY, and the public VITE_FIREBASE_* values. See docs/CONFIGURATION.md.

# 2. Parser sandbox image (once, and after changes to docker/parser)
docker build -t rag-parser-sandbox:latest docker/parser

# 3. Whole stack (migrations run automatically when the backend starts)
docker compose up -d --build
docker compose ps
```

| Open | What |
|---|---|
| https://localhost | The app. Trust Caddy's local certificate once: `docker compose exec caddy caddy trust`, or accept the browser warning |
| http://localhost:8000/docs | API documentation (Swagger) |
| http://localhost:8000/api/health | Health check of the services |

The `ollama` container pulls `nomic-embed-text` on its first start. In the Firebase console, add every
domain users sign in from (`localhost`, tunnel or production domain) under **Authentication → Settings →
Authorized domains**.

### First admin

Every new Google account gets `role = 'user'`. Sign in once, then promote the first administrator as the
database owner:

```sql
UPDATE users SET role = 'admin'
WHERE email = 'admin@example.com' AND firebase_uid IS NOT NULL AND is_deleted = FALSE AND status = 'active';
```

The `trg_users_sync_user_roles` trigger updates `user_roles`; sign out and in again to get an admin token.

### Public demo link

See [docs/DEPLOY_TUNNEL.md](docs/DEPLOY_TUNNEL.md) (Cloudflare Tunnel).

---

## Local development (hot reload)

Python environment: conda env **`rag-model`** (Python 3.11). Add new dependencies to
`backend/requirements.txt`.

```bash
conda create -n rag-model python=3.11 -y
conda run -n rag-model pip install -r backend/requirements.txt

docker compose up -d postgres redis chromadb clamav ollama whisper   # infrastructure only
docker compose stop backend worker frontend                           # if the full stack is running

conda run -n rag-model alembic -c backend/alembic.ini upgrade head
conda run -n rag-model uvicorn backend.app.main:app --reload --port 8000
conda run -n rag-model celery -A backend.app.core.celery_app:celery_app worker --loglevel=info

cd frontend && npm install && npm run dev                             # http://localhost:3000, proxies /api to :8000
```

The parser sandbox receives files on stdin (`PARSER_INPUT_MODE=stdin`, the default). More: [frontend/FRONTEND_STRUCTURE.md](frontend/FRONTEND_STRUCTURE.md).

---

## Tests

```bash
cd backend && conda run -n rag-model python -m pytest tests -q          # ~1,050 tests
cd backend && conda run -n rag-model python -m pytest tests -m isolation # security isolation suite
cd frontend && npm test                                                  # Vitest, ~166 tests
conda run -n rag-model python -m backend.evaluation.run                  # RAG evaluation -> docs/EVALUATION.md
```

Backend tests need PostgreSQL at `DATABASE_URL` migrated to head; Chroma and Ollama are faked. Use a
separate test database: never run the tests inside `rag_backend` or against the live `rag_db`.
CI (`.github/workflows/backend-tests.yml`) runs the isolation suite and the full suite on every push and
pull request to `develop` and `main`.

---

## Database

PostgreSQL 17, 14 tables, Alembic head **`e7f3b1c9a2d4`**. The app connects as the non-superuser
`rag_app` role; migrations run as `postgres`.

![ERD](docs/erd/01_ERD_database.png)

```bash
conda run -n rag-model alembic -c backend/alembic.ini current
conda run -n rag-model alembic -c backend/alembic.ini upgrade head
conda run -n rag-model alembic -c backend/alembic.ini revision --autogenerate -m "describe_change"
```

Every new table needs `GRANT`s to `rag_app` and RLS policies in its migration
([docs/ARCHITECTURE.md §7.4](docs/ARCHITECTURE.md)). Schema, constraints, functions and the full
migration chain: **[docs/ERD.md](docs/ERD.md)**.

---

## Project structure

```text
RAG-Model/
├── docker-compose.yml          # the whole stack
├── .env.example                # every setting, documented in docs/CONFIGURATION.md
├── backend/
│   ├── Dockerfile
│   ├── requirements.txt
│   ├── alembic.ini, alembic/versions/       # 26 migrations
│   ├── app/
│   │   ├── main.py                          # FastAPI app, /api/health
│   │   ├── api/deps.py                      # CurrentUser, AdminUser, DbSession (JWT + RLS binding)
│   │   ├── api/v1/                          # auth, users, admin, admin_chroma, documents, collections,
│   │   │                                    # retrieval, keyword_search, live_search, chat, public, speech
│   │   ├── core/                            # config, security (JWT), crypto, roles, redis, celery_app
│   │   ├── db/                              # session, rls, rls_policies, chroma, locks
│   │   ├── models/                          # 14 tables
│   │   ├── schemas/                         # Pydantic request/response models
│   │   ├── services/                        # ingestion, OCR, search, QA, LLM, admin, speech (50 modules)
│   │   ├── tasks/document_tasks.py          # Celery processing job
│   │   └── scripts/                         # integrity_check, download_models
│   ├── evaluation/                          # RAG evaluation harness
│   └── tests/                               # pytest suite (fixtures in conftest.py)
├── docker/
│   ├── caddy/Caddyfile                      # HTTPS entry
│   ├── parser/                              # sandbox image (runner.py)
│   ├── whisper/                             # OCR pipeline + speech-to-text service
│   └── ollama/                              # embeddings container
├── frontend/                                # React app (pages, components, services, hooks)
└── docs/                                    # documentation (index: docs/README.md)
```

---

## Documentation

| Document | Contents |
|---|---|
| [docs/README.md](docs/README.md) | Index of all documentation |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, flows, storage, RLS, testing, requirements map |
| [docs/AI_PIPELINE.md](docs/AI_PIPELINE.md) | Models, ingestion and answering pipeline, evaluation |
| [docs/ERD.md](docs/ERD.md) | Database schema, constraints, functions, migration chain |
| [docs/DFD.md](docs/DFD.md) | Data flow diagrams, level 0 to 2 |
| [docs/API_REFERENCE.md](docs/API_REFERENCE.md) | Every endpoint |
| [docs/API_CHAT.md](docs/API_CHAT.md) | Chat and guest Q&A contract |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Every environment variable |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | Every merged pull request, by sprint |
| [docs/presentation/](docs/presentation/README.md) | Presentation slides (1920×1080) |

---

## Team workflow

- Branch from **`develop`**, open pull requests into **`develop`**; the lead (Muhammad Ayyan) reviews,
  tests and merges `develop` → `main`.
- Branch names: `feature/fr-XXX-short-name`. Commits: Conventional Commits (`feat(scope): …`, `fix(scope): …`).
- Never commit `.env`, uploaded files, `uploads/` or `chroma_data/`.
- Check-in format and rules: [.agents/rules/team-workflow.md](.agents/rules/team-workflow.md);
  PR checklist: [.github/pull_request_template.md](.github/pull_request_template.md).

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `ModuleNotFoundError: No module named 'backend'` | Run commands from the repository root |
| `Config file 'alembic.ini' not found` | Use `alembic -c backend/alembic.ini …` from the root |
| `permission denied for table …` | The table's migration is missing `GRANT` / RLS for `rag_app` (ARCHITECTURE §7.4) |
| Uploads stay `queued` | The worker is not running: `docker compose logs -f worker` |
| Documents fail with a sandbox error | Build the image: `docker build -t rag-parser-sandbox:latest docker/parser` |
| Google sign-in popup fails | Add the domain under Firebase → Authorized domains; rebuild the frontend after changing `VITE_FIREBASE_*` |
| "The answer service is unavailable" | Check `GROQ_API_KEY` / `ALIBABA_API_KEY` and `LLM_PROVIDERS` in `.env` |
| Port 5432 or 8000 already in use | Set `POSTGRES_PORT` / `BACKEND_PORT` in `.env` |
