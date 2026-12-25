# Entity-Relationship Diagram (ERD)

Aether Link stores relational data in **PostgreSQL 17**: 14 application tables plus `alembic_version`.

| Checked against | Value |
|---|---|
| Branch | `develop` (commit `7609ed2`, 25 Dec 2026) |
| Migration head | `a6c2e9f4b8d1` (per-user storage limit, FR-085 / AL-351) |
| Sources | SQLAlchemy models in `backend/app/models/`, the migrations in `backend/alembic/versions/`, and the live database's foreign keys and CHECK constraints (read 25 Dec 2026) |
| Last updated | 25 Dec 2026 |

Search vectors are **not** in PostgreSQL: they live in ChromaDB (one private collection per user,
`user_{user_id}_private`, plus the shared `public_knowledge` collection). `document_chunks.chroma_id`
links each PostgreSQL chunk row to its vector. Files live on disk (see `ARCHITECTURE.md` §6).

Rendered image: [`erd/01_ERD_database.png`](erd/01_ERD_database.png) (source `erd/01_ERD_database.mmd`,
re-render with `python docs/tools/render_docs.py diagrams`).

```mermaid
erDiagram
    users ||--o{ user_roles : "has"
    roles ||--o{ user_roles : "granted as"
    users ||--o{ collections : "owns"
    users ||--o{ documents : "owns"
    collections |o--o{ documents : "groups (same owner)"
    documents ||--o{ document_chunks : "split into"
    documents ||--o{ document_images : "contains"
    document_images |o--o{ document_chunks : "OCR text of"
    documents ||--o| document_fingerprints : "MinHash signature"
    documents ||--o{ document_fingerprint_bands : "LSH bands"
    users ||--o{ conversations : "owns"
    conversations ||--o{ messages : "holds (same owner)"
    messages ||--o{ citations : "cites (same owner)"
    documents ||--o{ citations : "cited in"
    users |o--o{ security_audit_log : "subject of"

    users {
        uuid id PK
        varchar email UK "plaintext, lowercased"
        varchar firebase_uid UK "nullable, Google account"
        varchar hashed_password "nullable (Google-only sign-in)"
        varchar full_name "nullable"
        bool is_verified
        varchar role "admin / user"
        varchar status "active / quarantined"
        int wipe_epoch "bumped by every wipe"
        bool wipe_in_progress "wipe holds its own quarantine"
        bigint storage_limit_bytes "nullable, admin-set storage limit"
        bool is_deleted "soft delete"
        timestamptz created_at
    }
    roles {
        smallint id PK
        varchar name UK "admin / user"
        varchar description
    }
    user_roles {
        uuid user_id PK, FK
        smallint role_id PK, FK
        timestamptz assigned_at
    }
    collections {
        uuid id PK
        uuid user_id FK
        varchar name "unique per user, not blank"
        timestamptz created_at
        timestamptz updated_at
    }
    documents {
        uuid id PK
        uuid user_id FK
        uuid collection_id FK "nullable = Uncategorized"
        varchar filename
        varchar file_path
        varchar mime_type
        int file_size
        varchar file_hash "SHA-256"
        varchar status "see status list"
        varchar visibility "private / public"
        bool showcase "admin-selected for guests"
        text error_message
        timestamptz processing_deadline "FR-087"
        timestamptz staged_at "FR-091, NULL once promoted"
        varchar preview_path "FR-091 safe preview copy"
        varchar preview_mime_type
        timestamptz created_at
        timestamptz updated_at
    }
    document_chunks {
        uuid id PK
        uuid document_id FK
        uuid user_id FK
        varchar visibility
        int chunk_index "unique per document"
        int page
        varchar section
        text context_summary
        text content
        int token_count
        tsvector search_vector "generated"
        varchar embedding_model
        varchar chroma_id UK "vector id in ChromaDB"
        varchar source_type "text / ocr"
        uuid image_id FK "nullable"
        jsonb bbox
        float ocr_confidence "0..1"
        timestamptz created_at
    }
    document_images {
        uuid id PK
        uuid document_id FK
        uuid user_id FK
        int image_index "unique per document"
        int page "NULL for DOCX"
        jsonb bbox
        int width
        int height
        int size_bytes
        varchar file_path
        varchar ocr_status "pending / done / skipped"
        text ocr_text
        float ocr_confidence
        varchar ocr_engine
        varchar ocr_error
        timestamptz created_at
    }
    document_fingerprints {
        uuid document_id PK, FK
        uuid user_id FK
        varchar visibility
        smallint num_perm "128"
        bytea signature "num_perm x uint64"
        timestamptz created_at
    }
    document_fingerprint_bands {
        uuid document_id PK, FK
        smallint band PK
        bigint hash "indexed with band"
        uuid user_id FK
        varchar visibility
    }
    conversations {
        uuid id PK
        uuid user_id FK
        varchar title
        timestamptz created_at
        timestamptz updated_at
    }
    messages {
        uuid id PK
        uuid conversation_id FK
        uuid user_id FK
        varchar role "user / assistant / system"
        text content
        jsonb citations "answer metadata for the UI"
        timestamptz created_at
    }
    citations {
        uuid id PK
        uuid message_id FK
        uuid user_id FK
        int marker "the [n] in the answer, >= 1"
        uuid document_id FK
        varchar chunk_id "nullable"
        int page
        varchar section
        timestamptz created_at
    }
    security_audit_log {
        uuid id PK
        uuid user_id FK "nullable, SET NULL"
        varchar event_type
        varchar filename
        varchar reason
        text ip_address "AES-256-GCM encrypted"
        timestamptz created_at
    }
```

## Document status values

`check_document_status` allows: `pending` (old name, kept for existing rows), `queued`, `scanning`,
`processing`, `indexed`, `failed`, `rejected`. The lifecycle is drawn in `ARCHITECTURE.md` §5.3.

## Relationship rules

| Relationship | Delete rule | Why |
|---|---|---|
| user → collections, documents, chunks, images, fingerprints, bands, conversations | CASCADE | Deleting a user removes all of their data |
| user → security_audit_log | SET NULL | The audit trail is kept when a user is deleted |
| document → chunks, images, fingerprints, bands, citations | CASCADE | A document's derived data goes with it |
| image → chunk (`image_id`) | SET NULL | A chunk can outlive the stored image file |
| (collection_id, user_id) → collections (id, user_id) | SET NULL (collection_id only) | Composite key: a document can only sit in a collection of the **same** owner |
| (conversation_id, user_id) → conversations (id, user_id) | CASCADE | Composite key: a message can only belong to a conversation of the **same** owner |
| (message_id, user_id) → messages (id, user_id) | CASCADE | Composite key: a citation can only belong to a message of the **same** owner |
| role → user_roles | RESTRICT | A role in use cannot be deleted |

## Unique indexes and CHECK constraints

| Table | Constraint | Rule |
|---|---|---|
| users | `ix_users_email`, `firebase_uid` unique | One account per email and per Google account |
| users | `check_user_role`, `check_user_status` | role ∈ admin/user; status ∈ active/quarantined |
| users | `ck_users_storage_limit_positive` | `storage_limit_bytes` is NULL (default limit) or > 0 |
| documents | `uq_documents_private_user_hash` | UNIQUE (user_id, file_hash) WHERE private: per-user duplicate check |
| documents | `uq_documents_public_hash` | UNIQUE (file_hash) WHERE public: global duplicate check |
| documents | `ck_documents_showcase_public` | showcase only on public documents |
| documents | `check_document_visibility`, `check_document_status` | see above |
| collections | `uq_collections_user_name`, `check_collection_name_not_blank` | Names unique per owner, not blank |
| document_chunks | `uq_document_chunks_chroma_id`, `uq_document_chunks_document_index` | One row per vector; one row per chunk position |
| document_chunks | `check_chunk_source_type`, `check_chunk_ocr_confidence`, `check_chunk_index` | text/ocr; 0 ≤ confidence ≤ 1; index ≥ 0 |
| document_images | `uq_document_images_index`, `check_document_image_ocr_status` | One row per image position; pending/done/skipped |
| messages | `check_message_role` | user/assistant/system |
| citations | `uq_citations_message_marker`, `check_citation_marker_positive` | One row per [n] per message; n ≥ 1 |

## Database functions and triggers

These run inside PostgreSQL. `SECURITY DEFINER` functions run as their owner so they can do one
narrow job that RLS would otherwise block; each checks the caller's `app.user_id` / `app.user_role`.

| Object | Kind | Migration | What it does |
|---|---|---|---|
| `publish_document(...)` | SECURITY DEFINER function | `26d21e70da5d` (AL-184) | Copies a private document (row, chunks, images) to a new public document |
| `begin_user_wipe` / `complete_user_wipe` / `delete_user_owned_records` | SECURITY DEFINER functions | `cff4ae890625` (AL-261), `e7f3b1c9a2d4` (AL-263) | Admin wipe of one user's data; a security quarantine stays in place |
| `admin_user_health_stats(uuid[])` | SECURITY DEFINER function | `f2a8c41d9b37` (AL-272) | Document count, storage and last activity per user for the admin page, numbers only |
| `trg_users_sync_user_roles` → `sync_user_roles()` | trigger | `a7c3e5f2b801` (AL-123) | Keeps `user_roles` in step with `users.role` |
| `trg_documents_immutable_owner_and_visibility` → `prevent_document_ownership_or_scope_change()` | trigger | `f4a7d91c3e21` | Blocks changing a document's `user_id` or `visibility` |
| `documents_showcase_admin_only` → `prevent_non_admin_showcase_change()` | trigger | `7a8b9c0d1e2f` | Only an admin can change `showcase` |

## Security notes

- **Row-level security is enabled and forced on 13 tables**: every table except `users` and
  `alembic_version`. `users` is exempt on purpose (sign-in must find a user before an identity
  exists); `rag_app` may only SELECT, INSERT and UPDATE it, never DELETE. The exemptions and their
  reasons are listed in `backend/tests/test_rls_guard.py`, which fails CI for any other table without
  FORCE RLS and a policy.
- Queries run as the non-superuser `rag_app` role with `app.user_id` / `app.user_role` set per
  transaction (`backend/app/db/rls.py`), so PostgreSQL itself refuses other users' rows. Guests on the
  landing page run with an empty `app.user_id` and `app.user_role = 'guest'`: only
  `documents_guest_select_policy` (public + showcase + indexed) matches.
- `security_audit_log.ip_address` is encrypted at rest with AES-256-GCM (`EncryptedText`). `users.email`
  and `users.full_name` are stored as plaintext (migration `b7e4c9a2f105`).
- Duplicate uploads are detected by `documents.file_hash` (exact, SHA-256) and by the MinHash tables
  (near-duplicates of 50% or more).
- New tables must follow the RLS workflow in `ARCHITECTURE.md` §7.4, or every request touching them
  fails with "permission denied".

## Migration chain (oldest → head)

| # | Revision | Date | Change |
|---|---|---|---|
| 1 | `24737d3d7b01` | 28 Oct | users + documents with SHA-256 `file_hash` |
| 2 | `c3a91f0e4b12` | 29 Oct | document `visibility` (private / public) |
| 3 | `e8b4c2d19f03` | 30 Oct | duplicate check scoped by visibility |
| 4 | `f4a7d91c3e21` | 30 Oct | `rag_app` role, RLS on documents, immutable owner trigger |
| 5 | `a7c3e5f2b801` | 7 Nov | roles + user_roles (FR-004) |
| 6 | `b5d1f8a3c902` | 7 Nov | `users.full_name`, `is_verified` (FR-001) |
| 7 | `c8e2a4d6f103` | 7 Nov | collections + `documents.collection_id` (FR-012) |
| 8 | `e1f2a3b4c5d6` | 8 Nov | encrypt user PII at rest (FR-007) |
| 9 | `9a1b2c3d4e5f` | 8 Nov | security_audit_log, admin-only read (FR-069) |
| 10 | `9b2c3d4e5f6a` | 8 Nov | conversations + messages, owner-only RLS (FR-006) |
| 11 | `26d21e70da5d` | 8 Nov | `publish_document` function (AL-184) |
| 12 | `9c3d4e5f6a7b` | 9 Nov | document_fingerprints + LSH bands (FR-081) |
| 13 | `9d4e5f6a7b8c` | 9 Nov | document_images (FR-058) |
| 14 | `49619796f3b1` | 10 Nov | `users.status` active / quarantined (AL-265) |
| 15 | `5e6f7a8b9c0d` | 17 Nov | document_chunks with RLS (FR-019) |
| 16 | `6f7a8b9c0d1e` | 17 Nov | OCR columns on document_chunks (FR-061) |
| 17 | `7a8b9c0d1e2f` | 23 Nov | `documents.showcase` for guest Q&A |
| 18 | `cff4ae890625` | 30 Nov | user wipe functions (AL-261) |
| 19 | `d1e2f3a4b5c6` | 7 Dec | citations table, FORCE RLS (FR-043) |
| 20 | `f2a8c41d9b37` | 10 Dec | `admin_user_health_stats` (FR-076) |
| 21 | `a3c58e1f7b92` | 12 Dec | `queued` status + `processing_deadline` (FR-087) |
| 22 | `b7e4c9a2f105` | 15 Dec | email / full_name plaintext, drop `email_hash` |
| 23 | `c4d8e2f1a903` | 16 Dec | `users.firebase_uid`, nullable `hashed_password` (Google sign-in) |
| 24 | `d5e1a7c3b9f2` | 19 Dec | `scanning` / `rejected` statuses, `staged_at` (FR-091) |
| 25 | `e8b4c2d6f1a7` | 20 Dec | safe preview copy columns (FR-091 / AL-376) |
| 26 | `e7f3b1c9a2d4` | 21 Dec | `users.wipe_in_progress`; wipe keeps a security quarantine (AL-263) |
| 27 | `a6c2e9f4b8d1` | 22 Dec | `users.storage_limit_bytes`, admin-set storage limit (FR-085 / AL-351) — **head** |

CI checks there is exactly one head (`backend/tests/test_alembic_single_head.py`).
