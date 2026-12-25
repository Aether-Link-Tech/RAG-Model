# API Reference

Every endpoint of the backend on `develop` (`7609ed2`, 25 Dec 2026). Base path: `/api/v1`. Interactive
documentation with full schemas: `http://localhost:8000/docs` (Swagger) or `/redoc`.

**Auth column:** *public* = no token · *user* = `Authorization: Bearer <access token>` · *admin* = user
with role `admin`. Rules that apply everywhere:

- Another user's private resource returns **404** (never 403), so its existence is not revealed.
- Responses never contain chunk ownership metadata (`user_id`) or raw exception text.
- A quarantined or wiped account cannot change data (403).
- Rate-limited endpoints return **429** with a `Retry-After` header.

## Health

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | public | Service name, environment, links to `/docs` and `/api/health` |
| GET | `/api/health` | public | Status of Ollama (with its models), PostgreSQL, Redis and ChromaDB |

## Authentication — `api/v1/auth.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/auth/firebase` | public | `{id_token}` from Firebase Google sign-in → access + refresh JWT. Creates the account on first sign-in (role `user`) |
| POST | `/auth/refresh` | public, body `{refresh_token}` | Returns a new token pair; blacklisted refresh tokens are refused |
| POST | `/auth/logout` | user, optional body `{refresh_token}` | Blacklists the access (and refresh) token in Redis; fails closed with 503 if Redis is down |

## Users — `api/v1/users.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/users` | admin | List users |
| GET | `/users/me` | user | The signed-in user |
| DELETE | `/users/me` | user | Delete own account (soft delete, private collection purged) |
| DELETE | `/users/me/private-collection` | user | Delete own private vector collection |
| DELETE | `/users/{user_id}` | user (self) or admin | Delete an account; 409 if quarantined |
| PATCH | `/users/{user_id}/role` | admin | Change a user's role |

## Documents — `api/v1/documents.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/documents/upload-check` | user | Check a planned batch (names, sizes) against batch, storage and rate limits before sending files |
| POST | `/documents` | user | Upload (multipart: `file`, `visibility` = private/public, optional `collection_id`). 201, status `queued`; 400 bad type, 409 duplicate, 413 / 429 over limits |
| GET | `/documents` | user | Own documents and public documents |
| GET | `/documents/{id}` | user | One document (`user_id` shown only to the owner) |
| PUT | `/documents/{id}` | user (owner) | Replace the file and/or change its collection; 202, re-indexed in the background |
| POST | `/documents/{id}/retry` | user (owner) | Re-queue a failed document; 202 |
| POST | `/documents/{id}/publish` | user (owner) | Publish an indexed private document as a new public document; 201 |
| GET | `/documents/{id}/content` | user | Safe preview copy for the viewer (PDF, PNG, JPG or text) |
| GET | `/documents/{id}/download` | user (owner) | Original file; other users get 404 and an audit entry `download_blocked` |
| DELETE | `/documents/{id}` | user (owner; admin for public) | Delete the document, its chunks, vectors, images and files; 204 |

Supported types: `.pdf`, `.docx`, `.txt`, `.png`, `.jpg`, `.jpeg`; at most 1 GB per file and 10 files
per batch. Statuses: `queued`, `scanning`, `processing`, `indexed`, `failed`, `rejected` (and the older
`pending`). See [ARCHITECTURE.md](ARCHITECTURE.md) §4.

## Collections — `api/v1/collections.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/collections` | user | Own collections |
| POST | `/collections` | user | Create (`{name}`, unique per user); 201 |
| GET | `/collections/{id}` | user (owner) | One collection |
| PUT | `/collections/{id}` | user (owner) | Rename |
| DELETE | `/collections/{id}` | user (owner) | Delete; its documents become "Uncategorized"; 204 |

## Search — `api/v1/retrieval.py`, `keyword_search.py`, `live_search.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/retrieval/query` | user | `query`, `mode` (`semantic` / `keyword` / `hybrid`), `top_k` (≤ 50), filters, `min_relevance`, `rerank`, `include_public` / `include_private`. Returns authorised chunks, `no_relevant_results`, `reranked` |
| POST | `/retrieval/keyword` | user | BM25 keyword search |
| POST | `/retrieval/live` | user | Search-as-you-type: keyword under 3 characters, hybrid from 3; per-user rate limits |

Details: [RETRIEVAL_AUTHORIZATION.md](RETRIEVAL_AUTHORIZATION.md), [RELEVANCE_THRESHOLD.md](RELEVANCE_THRESHOLD.md),
[RERANKING.md](RERANKING.md).

## Chat — `api/v1/chat.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/chat/ask` | user | Ask a question; JSON or `text/event-stream`; 30 per minute |
| GET | `/chat/conversations` | user | Own conversations |
| GET | `/chat/conversations/{id}` | user (owner) | One conversation with messages and sources |
| DELETE | `/chat/conversations/{id}` | user (owner) | Delete; 204 |

Request, response, streaming events and errors: [API_CHAT.md](API_CHAT.md).

## Speech — `api/v1/speech.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/speech/transcribe` | user | Audio file (≤ 10 MB) → text, via Whisper in the `whisper` service. Used by the microphone button in chat |

> **Upgrade slot: live voice conversation.** Its endpoints (for example spoken replies) go here when merged.

## Public (guests) — `api/v1/public.py`

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/public/documents` | public | Names of the showcase documents |
| GET | `/public/limits` | public | The visitor's remaining free questions |
| POST | `/public/ask` | public | Question over showcase documents only; excerpts ≤ 400 characters; 5 per day per browser, 150 per IP |

## Admin — `api/v1/admin.py`

All require role `admin` (403 otherwise).

| Method | Path | Description |
|---|---|---|
| GET | `/admin/users` | List users |
| GET | `/admin/users/health` | Status, document count, storage used and storage limit, last activity per user (`limit` ≤ 200, `offset`). See [USER_HEALTH.md](USER_HEALTH.md) |
| PATCH | `/admin/users/{user_id}/role` | Change a role |
| POST | `/admin/users/{user_id}/wipe` | `{"confirm": true}` → delete all of a user's data; returns a summary. A security quarantine stays in place |
| POST | `/admin/users/{user_id}/unquarantine` | Lift a quarantine |
| PUT | `/admin/users/{user_id}/storage-limit` | `{"storage_limit_bytes": n}` (1 MB – 1 TB) sets one user's storage limit; `null` returns to the default (`MAX_USER_STORAGE_BYTES`). Nothing is deleted when the limit is below current use; uploads stop until the user is under it. Audit-logged |
| GET | `/admin/roles` | Available roles |
| GET | `/admin/audit-log` | Security audit log, paged |
| PATCH | `/admin/documents/{document_id}/showcase` | `{"showcase": true/false}` on a public, indexed document |

## Admin ChromaDB — `api/v1/admin_chroma.py`

All require role `admin`.

| Method | Path | Description |
|---|---|---|
| GET | `/admin/chromadb/status` | Connection status, collection and vector counts, configuration |
| POST | `/admin/chromadb/reconnect` | Reconnect the ChromaDB client |
| GET | `/admin/chromadb/collections` | Collections classified as public, private or unknown |
| GET | `/admin/chromadb/collections/{collection_name}` | Collection details with sample chunks |
| DELETE | `/admin/chromadb/collections/{collection_name}` | Delete a collection |
| GET | `/admin/chromadb/documents` | Documents aggregated across collections (filters, paging) |
| GET | `/admin/chromadb/documents/{collection_name}/{document_id}` | Every chunk of one document |
| POST | `/admin/chromadb/documents/bulk-delete` | Delete the vectors of selected documents |
| POST | `/admin/chromadb/documents/bulk-download` | Export selected documents' chunks |
| GET | `/admin/chromadb/integrity` | ChromaDB-side integrity report |

## Internal services (not exposed to browsers)

| Service | Endpoint | Used by |
|---|---|---|
| `whisper` :9000 | `GET /health`, `POST /ocr`, `GET /ocr/engines`, `POST /transcribe` | Worker (OCR), backend (speech) |
| `ollama` :11434 | `POST /api/embed` | Backend and worker (embeddings) |
| `clamav` :3310 | clamd protocol | Worker (malware scan) |
