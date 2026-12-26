# Configuration

Every setting the system reads, with its default on `develop` (`7609ed2`, 25 Dec 2026). Settings live in
`backend/app/core/config.py` and are read from the environment / `.env` (template: `.env.example`).
In Docker, values under `environment:` in `docker-compose.yml` take precedence over `.env`.

Never commit `.env`. Outside `ENV=development`, the backend refuses to start with the default
`SECRET_KEY`, a `postgres` runtime user or the default app database password.

## General

| Variable | Default | Meaning |
|---|---|---|
| `PROJECT_NAME` | `RAG-Model Enterprise AI` | Name shown by `GET /` |
| `ENV` | `development` | `production` turns on the strict secret checks |
| `DEBUG` | `True` (`false` in Docker) | Debug mode |
| `HOST` / `PORT` | `0.0.0.0` / `8000` | Uvicorn bind address |
| `BACKEND_CORS_ORIGINS` | localhost origins | Allowed browser origins |

## Database and queue

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgresql+asyncpg://postgres:postgres@localhost:5432/rag_db` | Base connection (superuser) |
| `MIGRATION_DATABASE_URL` | = `DATABASE_URL` | Alembic connection (superuser) |
| `APP_DB_USER` / `APP_DB_PASSWORD` | `rag_app` / dev password | Runtime role (no superuser, no BYPASSRLS) |
| `APP_DATABASE_URL` | derived from the two above | Runtime connection used by the API and worker |
| `REDIS_URL` | `redis://localhost:6379/0` | Redis |
| `CELERY_BROKER_URL` / `CELERY_RESULT_BACKEND` | = `REDIS_URL` | Celery |
| `CELERY_TASK_ALWAYS_EAGER` | `False` | Run jobs in-process (tests) |
| `MAX_PROCESSING_PER_USER` | `2` | Documents processed at once per user; the rest wait `queued` |
| `PROCESSING_QUEUE_RETRY_SECONDS` | `15` | How often a waiting job retries for a slot |
| `PROCESSING_TIME_LIMIT_BASE_SECONDS` | `300` | Processing time limit: base … |
| `PROCESSING_TIME_LIMIT_PER_100MB_SECONDS` | `60` | … plus this per 100 MB … |
| `PROCESSING_TIME_LIMIT_MAX_SECONDS` | `1800` | … at most this |

## Vector store

| Variable | Default | Meaning |
|---|---|---|
| `CHROMA_HOST` / `CHROMA_PORT` | `localhost` / `8001` (`chromadb` / `8000` in Docker) | ChromaDB |
| `CHROMA_PUBLIC_COLLECTION` | `public_knowledge` | Shared collection |
| `CHROMA_PRIVATE_COLLECTION_TEMPLATE` | `user_{user_id}_private` | One private collection per user |
| `CHROMA_EMBEDDING_DIM` | `768` | Expected vector size |
| `INTEGRITY_REPORT_PATH` | `/data/reports/integrity-latest.json` | Integrity check report |

## Answer models (hosted LLMs)

| Variable | Default | Meaning |
|---|---|---|
| `LLM_PROVIDERS` | `groq,alibaba` | Order in which providers are tried; add `ollama` for offline answers |
| `GROQ_API_KEY` / `GROQ_API_KEYS` | empty | One key, or a comma-separated list rotated on limits |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` | |
| `GROQ_MODEL` | `qwen/qwen3.8-27b` | Primary model |
| `GROQ_REASONING_EFFORT` | `none` | Hidden reasoning off |
| `GROQ_FALLBACK_MODELS` | `openai/gpt-oss-120b` | Further Groq models before the next provider |
| `GROQ_FALLBACK_REASONING_EFFORT` / `GROQ_FALLBACK_MIN_TOKENS` | `low` / `512` | For the fallback models |
| `ALIBABA_API_KEY` (or `DASHSCOPE_API_KEY`) | empty | Alibaba Cloud Model Studio key (region-specific) |
| `ALIBABA_BASE_URL` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | Singapore endpoint |
| `ALIBABA_MODEL` | `qwen-plus` | |
| `LLM_TIMEOUT_SECONDS` | `60` | Per provider and attempt |
| `LLM_TEMPERATURE` | `0.1` | |
| `LLM_MODEL` | `qwen2.5:3b` | Ollama answer model, only when `ollama` is in `LLM_PROVIDERS` |

## Embeddings (Ollama)

| Variable | Default | Meaning |
|---|---|---|
| `OLLAMA_BASE_URL` | `http://localhost:11434` (`http://ollama:11434` in Docker) | Ollama |
| `OLLAMA_BASE_URL_DOCKER` | `http://ollama:11434` | Compose only: set `http://host.docker.internal:11434` to use host Ollama |
| `OLLAMA_EXTRA_MODELS` | empty | Extra models the `ollama` container pulls (e.g. `qwen2.5:3b`) |
| `EMBEDDING_MODEL` / `EMBEDDING_MODEL_VERSION` | `nomic-embed-text` / `nomic-embed-text:v1.5` | Changing the model requires re-indexing |
| `EMBEDDING_BATCH_SIZE` / `EMBEDDING_MAX_RETRIES` / `EMBEDDING_RETRY_BASE_DELAY` | `32` / `3` / `0.5` | |

## Search

| Variable | Default | Meaning |
|---|---|---|
| `RETRIEVAL_DEFAULT_TOP_K` / `RETRIEVAL_MAX_TOP_K` | `5` / `50` | `/retrieval/query` result count |
| `BM25_K1` / `BM25_B` | `1.2` / `0.75` | Keyword ranking |
| `KEYWORD_INDEX_TTL_SECONDS` / `KEYWORD_INDEX_CACHE_SIZE` | `300` / `64` | Per-user BM25 index cache |
| `RRF_K` / `HYBRID_CANDIDATE_MULTIPLIER` | `60` / `4` | Hybrid rank fusion |
| `RETRIEVAL_MIN_SIMILARITY` / `RETRIEVAL_MIN_KEYWORD_RELEVANCE` | `0.5` / `0.2` | Relevance threshold, 0 turns it off |
| `LIVE_SEARCH_RATE_WINDOW_SECONDS` / `_MAX_REQUESTS` / `_MAX_EMBEDDINGS` | `60` / `60` / `30` | Live search limits per user |
| `RERANKER_ENABLED` / `RERANKER_MODEL` | `True` / `BAAI/bge-reranker-v2-m3` | Used when a request sends `rerank: true` |
| `RERANKER_ALLOW_DOWNLOAD` / `RERANKER_MAX_LENGTH` / `RERANK_CANDIDATES` | `True` / `512` / `20` | |

## Chat and question answering

| Variable | Default | Meaning |
|---|---|---|
| `INTENT_ROUTER_ENABLED` | `True` | Route each question (chat / general / document / refuse) |
| `ROUTER_LLM_MODEL` | empty = provider default | Model for the router |
| `ROUTER_TIMEOUT_MS` / `ROUTER_NUM_PREDICT` / `ROUTER_KEEP_ALIVE` | `10000` / `128` / `30m` | |
| `ROUTER_HISTORY_TURNS` / `ROUTER_ANSWER_CHARS` | `4` / `300` | History the router sees |
| `ROUTER_MIN_CONFIDENCE` | `0.65` | Below it the assistant asks to clarify |
| `ROUTER_DOC_LIST_LIMIT` | `15` | Document names given to the router |
| `REWRITE_ENABLED` and `REWRITE_*` | `True`, 3 turns, 500 ms, 400 / 300 chars, 32 tokens, `30m` | Follow-up rewriting when the router is off |
| `CONVERSATION_HISTORY_TURNS` / `CONVERSATION_HISTORY_MAX_TOKENS` | `6` / `1500` | History sent with a question |
| `CONVERSATION_RECENT_TURNS` / `CONVERSATION_MAX_RELEVANT_TURNS` | `6` / `6` | Context prioritisation |
| `CONVERSATION_MAX_CONTEXT_TOKENS` / `CONVERSATION_MAX_HISTORY_TURNS` | `1500` / `50` | |
| `QA_RETRIEVAL_K` | `6` | Passages retrieved per question |
| `QA_HYBRID_MIN_KEYWORD_RELEVANCE` | `0.01` | Keyword threshold inside chat |
| `QA_MAX_DISTANCE` / `QA_RELATIVE_MARGIN` | `0.55` / `0.12` | Relevance cut |
| `QA_MIN_EVIDENCE_CHUNKS` / `QA_STRONG_EVIDENCE_DISTANCE` | `2` / `0.5` | Evidence rule |
| `QA_MAX_CONTEXT_TOKENS` | `6000` | Passage budget in the prompt |
| `QA_UNCERTAIN_MIN_SOURCES` / `QA_UNCERTAIN_MAX_DISTANCE` | `2` / `0.5` | When an answer is marked uncertain |
| `QA_MULTIDOC_FETCH` / `QA_MULTIDOC_PER_DOC` / `QA_MULTIDOC_MAX_DOCS` | `30` / `3` / `4` | Comparisons |
| `QA_SAME_TOPIC_SIMILARITY` / `QA_AGREE_SIMILARITY` | `0.68` / `0.83` | Comparison analysis |
| `CHAT_RATE_LIMIT_PER_MINUTE` | `30` | Questions per user per minute |

## Guest Q&A (landing page)

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_ASK_ENABLED` | `True` | `false` hides the guest endpoints (404) |
| `PUBLIC_ASK_PER_MINUTE` / `PUBLIC_ASK_PER_DAY` | `3` / `5` | Per browser (anonymous cookie) |
| `PUBLIC_ASK_PER_IP_MINUTE` / `PUBLIC_ASK_PER_IP_DAY` | `30` / `150` | Per IP ceiling |
| `PUBLIC_QUESTION_MAX_CHARS` / `PUBLIC_SOURCE_MAX_CHARS` | `500` / `400` | |

## Authentication and security

| Variable | Default | Meaning |
|---|---|---|
| `SECRET_KEY` | dev value | JWT signing key; **must** be changed outside development |
| `ALGORITHM` | `HS256` | |
| `ACCESS_TOKEN_EXPIRE_MINUTES` / `REFRESH_TOKEN_EXPIRE_DAYS` | `1440` / `7` | Token lifetimes |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `aether-link-rag` / `aether-link-rag-api` | |
| `PII_ENCRYPTION_KEY` / `PII_INDEX_KEY` | empty | Keys for encrypted columns (audit-log IP) |
| `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | empty | Firebase Admin credentials (server only; `\n` escaped in `.env`) |
| `VITE_FIREBASE_*` | empty | Public Firebase Web config baked into the frontend build (`API_KEY`, `AUTH_DOMAIN`, `PROJECT_ID`, `STORAGE_BUCKET`, `MESSAGING_SENDER_ID`, `APP_ID`, `MEASUREMENT_ID`) |
| `AUDIT_LOG_RETENTION_DAYS` | `90` | |
| `AUTO_QUARANTINE_ON_MALWARE` | `True` | Quarantine an account that uploads malware |
| `AUTO_QUARANTINE_REJECTION_LIMIT` / `AUTO_QUARANTINE_WINDOW_MINUTES` | `5` / `10` | Suspicious rejections before automatic quarantine |

## Uploads, scanning and parsing

| Variable | Default | Meaning |
|---|---|---|
| `UPLOAD_DIR` | `uploads` (`/data/uploads` in Docker) | File storage root |
| `MAX_UPLOAD_BYTES` | 1 GB | Per file; every limit a large file passes is in [LARGE_UPLOADS.md](LARGE_UPLOADS.md) |
| `UPLOAD_BATCH_MAX_FILES` | `10` | Per batch |
| `MAX_USER_STORAGE_BYTES` | 1 GB | Default per user; an admin can set one user's limit (`users.storage_limit_bytes`, 1 MB – 1 TB) |
| `UPLOAD_RATE_MAX_FILES` / `UPLOAD_RATE_FILES_WINDOW_MINUTES` | `20` / `10` | |
| `UPLOAD_RATE_MAX_BYTES` / `UPLOAD_RATE_BYTES_WINDOW_MINUTES` | 2 GB / `60` | |
| `CLAMAV_HOST` / `CLAMAV_PORT` / `CLAMAV_TIMEOUT_SECONDS` | `localhost` / `3310` / `600` | |
| `CLAMAV_QUARANTINE_DIR` | `quarantine` (`/data/quarantine` in Docker) | |
| `CHUNK_SIZE_TOKENS` / `CHUNK_OVERLAP_TOKENS` | `400` / `80` | Chunking |
| `PARSER_SANDBOX_ENABLED` | `True` | `False` only in tests |
| `PARSER_DOCKER_IMAGE` | `rag-parser-sandbox:latest` | |
| `PARSER_MEMORY_LIMIT` / `PARSER_CPU_LIMIT` / `PARSER_TIMEOUT_SECONDS` | `2g` / `1.0` / `600` | Memory includes the tmpfs |
| `PARSER_TMPFS_SIZE` | `1200m` | Sandbox `/tmp`; holds the streamed file in stdin mode |
| `PARSER_INPUT_MODE` | `stdin` | `stdin` streams the file into the sandbox; `mount` bind-mounts it read-only (needs read access for UID 10001) |
| `PARSER_MAX_OUTPUT_BYTES` / `PARSER_LAYOUT_MAX_OUTPUT_BYTES` / `PARSER_PREVIEW_MAX_OUTPUT_BYTES` | 200 / 400 / 48 MB | Output caps |

## OCR (`whisper` service) and speech (`whisper-voice` service)

| Variable | Default | Meaning |
|---|---|---|
| `OCR_ENABLED` | `False` in code, `true` in Docker | Read text in images |
| `WHISPER_OCR_URL` | `http://whisper:9000` | OCR service |
| `OCR_PIPELINE` / `OCR_ADAPTIVE_LANG` / `OCR_ADAPTIVE_FORMAT` | `adaptive` / `eng` / `markdown` | |
| `OCR_DOCUMENT_BUDGET_SECONDS` / `OCR_BATCH_SIZE` | `300` / `1` | |
| `IMAGE_MIN_TEXT_CHARS` | `20` | An uploaded image needs at least this many letters/digits of OCR text to be indexed |
| `OCR_RAPID_VERSION` / `OCR_RAPID_MODEL` / `OCR_RAPID_THREADS` | `PP-OCRv6` / `small` / `4` | RapidOCR models in the `whisper` service (AL-426); other choices must be baked into the image |
| `OCR_HANDWRITING_MAX_CONF` / `OCR_HANDWRITING_MIN_LOW_SHARE` / `OCR_HANDWRITING_MIN_WORDS` | `65` / `0.3` / `5` | Handwriting check: a page Tesseract reads with lower confidence goes to RapidOCR whole ([HANDWRITING_OCR_SPIKE.md](HANDWRITING_OCR_SPIKE.md)) |
| `STT_ENABLED` | `True` | Voice questions |
| `WHISPER_STT_URL` | empty = `http://whisper-voice:9000` | Speech-to-text service (the `whisper` service has no speech model since AL-426) |
| `STT_TIMEOUT_SECONDS` / `STT_MAX_UPLOAD_BYTES` | `60` / 10 MB | |

> **Upgrade slot: live voice conversation.** Its settings (for example text-to-speech service, voice and
> limits) go in this section when merged.

## Docker Compose only

| Variable | Default | Meaning |
|---|---|---|
| `POSTGRES_DB` / `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_PORT` | `rag_db` / `postgres` / `postgres` / `5432` | Database container |
| `REDIS_PORT`, `OLLAMA_PORT`, `WHISPER_PORT`, `BACKEND_PORT` | `6379`, `11434`, `9000`, `8000` | Laptop-side ports (loopback only) |
| `VOICE_WHISPER_MODEL` | `base` | Speech model baked into `whisper-voice` |
| `BACKEND_CPUS` / `BACKEND_MEMORY`, `WORKER_CPUS` / `WORKER_MEMORY` | `4` / `4g` | Resource caps |
| `WORKER_CONCURRENCY` | `1` | Celery processes |
| `PUBLIC_BIND` / `HTTP_PORT` / `HTTPS_PORT` / `SITE_ADDRESS` | `127.0.0.1` / `80` / `443` / `localhost` | Caddy |

## Frontend (`frontend/.env`, development)

| Variable | Meaning |
|---|---|
| `VITE_FIREBASE_*` | Firebase Web config for `npm run dev` |
| `VITE_USE_MOCK` | `true` = demo data without a backend |
