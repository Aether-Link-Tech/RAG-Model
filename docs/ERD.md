# Entity-Relationship Diagram (ERD)

Aether Link stores relational data in **PostgreSQL 17**. This diagram is generated from the
SQLAlchemy models in `backend/app/models/` and checked against the live schema's foreign keys
(December 2026, migration head `cff4ae890625`).

Search vectors are **not** in PostgreSQL: they live in ChromaDB (one private collection per user,
`user_{user_id}_private`, plus the shared `public_knowledge` collection). `document_chunks.chroma_id`
links each PostgreSQL chunk row to its vector.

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
    users |o--o{ security_audit_log : "subject of"

    users {
        uuid id PK
        text email "encrypted"
        varchar email_hash UK "for lookup"
        varchar hashed_password
        text full_name
        bool is_verified
        varchar role "user / admin"
        varchar status "active / quarantined"
        int wipe_epoch
        bool is_deleted
        timestamptz created_at
    }
    roles {
        smallint id PK
        varchar name UK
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
        varchar name
        timestamptz created_at
        timestamptz updated_at
    }
    documents {
        uuid id PK
        uuid user_id FK
        uuid collection_id FK "nullable"
        varchar filename
        varchar file_path
        varchar mime_type
        bigint file_size
        varchar file_hash "SHA-256"
        varchar status "pending / processing / indexed / failed"
        varchar visibility "private / public"
        bool showcase "admin-selected for guests"
        text error_message
        timestamptz created_at
        timestamptz updated_at
    }
    document_chunks {
        uuid id PK
        uuid document_id FK
        uuid user_id FK
        varchar visibility
        int chunk_index
        int page
        varchar section
        text context_summary
        text content
        int token_count
        tsvector search_vector
        varchar embedding_model
        varchar chroma_id "vector id in ChromaDB"
        varchar source_type "text / ocr"
        uuid image_id FK "nullable"
        jsonb bbox
        float ocr_confidence
        timestamptz created_at
    }
    document_images {
        uuid id PK
        uuid document_id FK
        uuid user_id FK
        int image_index
        int page
        jsonb bbox
        int width
        int height
        int size_bytes
        varchar file_path
        varchar ocr_status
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
        smallint num_perm
        bytea signature
        timestamptz created_at
    }
    document_fingerprint_bands {
        uuid document_id PK, FK
        smallint band PK
        bigint hash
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
        jsonb citations
        timestamptz created_at
    }
    security_audit_log {
        uuid id PK
        uuid user_id FK "nullable, SET NULL"
        varchar event_type
        varchar filename
        varchar reason
        text ip_address "encrypted"
        timestamptz created_at
    }
```

## Relationship rules

| Relationship | Delete rule | Why |
|---|---|---|
| user → collections, documents, chunks, images, fingerprints, conversations | CASCADE | Deleting a user removes all of their data |
| user → security_audit_log | SET NULL | The audit trail is kept when a user is deleted |
| document → chunks, images, fingerprints, bands | CASCADE | A document's derived data goes with it |
| image → chunk (`image_id`) | SET NULL | A chunk can outlive the stored image file |
| (collection_id, user_id) → collections (id, user_id) | SET NULL | Composite key: a document can only sit in a collection of the **same** owner |
| (conversation_id, user_id) → conversations (id, user_id) | CASCADE | Composite key: a message can only belong to a conversation of the **same** owner |
| role → user_roles | RESTRICT | A role in use cannot be deleted |

## Security notes

- **Row-level security is enabled on every table** except `alembic_version`. Queries run as the
  non-superuser `rag_app` role with `app.user_id` / `app.user_role` set per transaction
  (`backend/app/db/rls.py`), so PostgreSQL itself refuses other users' rows.
- `users.email` and `security_audit_log.ip_address` are encrypted at rest; `email_hash` allows lookup
  without decrypting.
- A document can be `showcase` (offered to guests on the landing page) only if it is public: a CHECK
  constraint enforces it, and only an admin can change the flag (database trigger).
- Duplicate uploads are detected by `documents.file_hash` (exact, SHA-256) and by the MinHash tables
  (near-duplicates of 50% or more).
