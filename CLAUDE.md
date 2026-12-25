# CLAUDE.md

Secure AI-powered document intelligence + context-aware RAG system (team Aether-Link, Jira project `AL`).
FastAPI backend, PostgreSQL 17, ChromaDB, Redis/Celery, hosted LLMs (Groq → Alibaba fallback), Ollama container
(embeddings), `whisper` container (OCR + speech-to-text), Firebase Google sign-in, React/Vite frontend.

## Layout
- `backend/app/api/v1/` — routes: `auth.py`, `documents.py`, `collections.py`, `chat.py`, `retrieval.py`, `keyword_search.py`,
  `live_search.py`, `public.py`, `speech.py`, `users.py`, `admin.py`, `admin_chroma.py`
- `backend/app/api/deps.py` — `CurrentUser` / `DbSession` dependencies
- `backend/app/db/chroma.py` — Chroma client + public / per-user private collections
- `backend/app/services/` — `vector_store.py` (owner-scoped search), `qa.py` (chat pipeline), `llm.py` (provider chain),
  `hybrid_search.py`, `document_ingest.py`, `text_chunking.py`, `embedding.py` (Ollama), `hash_service.py`
- `backend/app/models/` — SQLAlchemy models; migrations in `backend/alembic/versions/`
- `backend/tests/` — pytest suite; shared fixtures in `conftest.py`
- `frontend/` — Vite + React + TS (`npm run dev` → port 3000)

## Commands
Python env: conda env **`rag-model`** (Python 3.11). Don't create ad-hoc venvs; add new deps to `backend/requirements.txt`.

```bash
docker build -t rag-parser-sandbox:latest docker/parser   # parser sandbox image (once / after runner changes)
docker compose up -d --build   # full stack: frontend:3000, backend:8000 (runs migrations), postgres:5432, redis:6379, chroma:8001, clamav:3310
# the ollama container pulls nomic-embed-text itself; answers need GROQ_API_KEY (or ALIBABA_API_KEY) in .env
# Local dev instead of the backend container (hot reload):
docker compose stop backend frontend
conda run -n rag-model alembic -c backend/alembic.ini upgrade head
conda run -n rag-model uvicorn backend.app.main:app --reload --port 8000
cd backend && conda run -n rag-model python -m pytest tests -q
cd frontend && npm run dev     # :3000, proxies /api to :8000;  npm test = Vitest
```

The backend container starts the parser sandbox through the mounted Docker socket (dev only);
`PARSER_INPUT_MODE=stdin` is the default everywhere. Ollama runs in the `ollama` container (`http://ollama:11434`
inside Docker, `localhost:11434` from the host); set `OLLAMA_BASE_URL_DOCKER` to use a host Ollama instead.
Docs: everything is in `docs/` (index `docs/README.md`); re-render slides and diagrams with
`python -I docs/tools/render_docs.py`.

Tests need PostgreSQL at `DATABASE_URL` (default `postgres:postgres@localhost:5432/rag_db`, migrated to head).
Chroma and Ollama are faked in tests via the `chroma_client` (in-memory) and `fake_embeddings` fixtures.
DB-backed isolation tests skip locally if Postgres is down, but fail in CI (`CI=true`).
CI: `.github/workflows/backend-tests.yml` runs the suite on PRs/pushes to `develop` and `main`.

## Git workflow
- Branch from **`develop`**; PR into **`develop`**, never directly into `main`.
- The lead (Muhammad Ayyan) reviews and tests, then merges `develop` → `main`.
- Branch naming for the team: `feature/fr-XXX-short-name`. The lead works on `muhammad-ayyan`.
- Commit style: Conventional Commits, e.g. `feat(privacy): ...`, `fix(documents): ...`, `chore(tests): ...`.
- Never commit uploaded user files, `.env`, `uploads/`, or `chroma_data/`.

## Security / isolation rules (do not break)
- Every document query is scoped to the current user (`Document.user_id == current_user.id`); cross-user access returns **404**, not 403, so existence isn't leaked.
- Private vectors live only in `user_{user_id}_private` (template `CHROMA_PRIVATE_COLLECTION_TEMPLATE`); public in `CHROMA_PUBLIC_COLLECTION`.
- Every private Chroma read uses `private_owner_filter()` (user_id AND visibility='private'). Never open another user's private collection.
- Chunk retrieval authorization (AL-128): All retrieval endpoints and RAG workflows must use `query_authorized_chunks(db, user_id, ...)`. This implements PostgreSQL RLS-backed chunk authorization (validating candidate ChromaDB chunks against PostgreSQL document RLS in batch, rather than a literal RLS policy on ChromaDB). Stale, foreign, deleted, or metadata-inconsistent chunks are discarded before returning results or LLM context.
- API responses must not expose internal ownership metadata (`user_id` in chunk metadata) or raw exception text.
- Document responses show `user_id` only for the caller's own documents (`is_owner`); other users' public docs return `user_id: null`.
- Duplicate detection is SHA-256, scoped: per-user for private, global for public (partial unique indexes).
- Sandboxed File Parsing (FR-067 / AL-163 & AL-164): Untrusted file extraction (PDF, DOCX, TXT) runs inside an isolated Docker container (`rag-parser-sandbox:latest`) with `--network none`, `--read-only` rootfs, unprivileged user `10001:10001`, `--cap-drop ALL`, `--security-opt no-new-privileges:true`, resource limits (2 GB RAM including a 1200 MB `/tmp` tmpfs, 1 CPU, 64 PIDs), and a 600-second timeout (sized for 1 GB uploads, FR-085; see `docs/LARGE_UPLOADS.md`). Container is explicitly cleaned up via `docker rm -f` on success, timeout, failure, or cancellation. NEVER silently fall back to in-process parsing in production; if Docker fails or is unavailable, fail closed and mark the document as `failed`. In-process parsing is permitted only in test environments when `PARSER_SANDBOX_ENABLED=False`. Build container with `docker build -t rag-parser-sandbox:latest docker/parser` or `docker compose --profile parser-build build parser-sandbox`.
- Auth: Firebase Google sign-in exchanged for internal Bearer JWTs (`POST /api/v1/auth/firebase`). The app connects as the non-superuser `rag_app` role; PostgreSQL RLS on `documents` uses transaction-local `app.user_id` / `app.user_role` (`backend/app/db/rls.py`).
- Every new table's migration must `GRANT` privileges to `rag_app` and add RLS policies, or requests fail with "permission denied".
- Tests authenticate with `create_access_token(user.id, role=user.role)`; hard user deletes in teardown use the migration (superuser) URL.

## Jira
REST API with user env vars `JIRA_EMAIL` / `JIRA_TOKEN`; site `https://final-team-ho4yb920.atlassian.net`, project `AL`.
Hierarchy: Epic → Story (FR-XXX) → Subtask. Show proposed Jira changes before applying them.
