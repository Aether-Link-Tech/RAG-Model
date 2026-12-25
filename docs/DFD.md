# Data Flow Diagrams (DFD)

How data moves through Aether Link, from the outside world down to the internal processes and data
stores. Based on the code in `backend/app/` (December 2026). All AI models run locally through
Ollama: no document or question leaves our own servers.

## Level 0: context diagram

The whole system as one process, with everything it exchanges data with.

```mermaid
flowchart LR
    U([Registered user])
    A([Administrator])
    G([Guest visitor])
    O[[Ollama<br/>local AI models]]
    C[[ClamAV<br/>virus scanner]]
    F[[Firebase Auth<br/>Google Sign-In]]

    S((0<br/>Aether Link<br/>system))

    U -- "Google sign-in, documents, questions" --> S
    S -- "answers with cited sources, document status" --> U
    A -- "user actions, showcase choices" --> S
    S -- "user health, audit log, wipe summary" --> A
    G -- "questions about showcase documents" --> S
    S -- "answers with highlighted sources, free-question count" --> G
    S -- "text to embed, prompts" --> O
    O -- "vectors, generated answers" --> S
    S -- "uploaded file bytes" --> C
    C -- "clean / infected" --> S
    S -- "Firebase ID token verification" --> F
    F -- "verified Google identity (UID, email)" --> S
```

## Level 1: main processes and data stores

```mermaid
flowchart TB
    U([User])
    A([Admin])
    G([Guest])
    O[[Ollama]]
    C[[ClamAV]]
    F[[Firebase Auth]]

    P1((1<br/>Authenticate<br/>and manage account))
    P2((2<br/>Upload and<br/>check document))
    P3((3<br/>Process and<br/>index document))
    P4((4<br/>Search and<br/>answer questions))
    P5((5<br/>Public guest<br/>Q&amp;A))
    P6((6<br/>Administration<br/>and audit))

    D1[(D1 PostgreSQL<br/>users, documents, chunks,<br/>conversations, audit log)]
    D2[(D2 ChromaDB<br/>private and public vectors)]
    D3[(D3 File storage<br/>per-user and public folders)]
    D4[(D4 Redis<br/>job queue, rate limits)]

    U -- "Firebase ID token" --> P1
    P1 -- "JWT tokens" --> U
    P1 <-- "verify token (Google)" --> F
    P1 <-- "user record" --> D1

    U -- "file + visibility" --> P2
    P2 -- "file bytes" --> C
    P2 -- "stored file" --> D3
    P2 -- "document row (pending)" --> D1
    P2 -- "indexing job" --> D4
    P2 -- "accepted / rejected" --> U

    D4 -- "next job" --> P3
    D3 -- "file" --> P3
    P3 -- "passages" --> O
    O -- "768-number vectors" --> P3
    P3 -- "vectors" --> D2
    P3 -- "chunks, images, fingerprints, status" --> D1

    U -- "question" --> P4
    P4 -- "question text, prompt" --> O
    O -- "query vector, answer" --> P4
    D2 -- "candidate passages" --> P4
    D1 -- "ownership check (RLS), history" --> P4
    P4 -- "saved turn" --> D1
    P4 -- "answer + citations" --> U

    G -- "question" --> P5
    D4 <-- "free-question counters" --> P5
    D2 -- "showcase passages" --> P5
    P5 -- "prompt" --> O
    P5 -- "answer + highlights" --> G

    A -- "wipe, quarantine, showcase" --> P6
    D1 <-- "user health, audit events" --> P6
    P6 -- "delete user vectors" --> D2
    P6 -- "delete user files" --> D3
    P6 -- "reports" --> A
```

| Process | What it does | Main code |
|---|---|---|
| 1 Authenticate | Firebase Google Sign-In (`POST /auth/firebase`), internal JWT issuance, refresh rotation, logout blacklist, roles | `api/v1/auth.py`, `services/firebase_auth.py`, `api/v1/users.py` |
| 2 Upload and check | File type and size, magic-byte check, ClamAV scan, exact-duplicate check (SHA-256), store file, queue job | `api/v1/documents.py` |
| 3 Process and index | Sandboxed parsing, OCR of images, near-duplicate check, cleaning, chunking, enrichment, embedding, storage | `tasks/document_tasks.py`, `services/document_ingest.py` |
| 4 Search and answer | Keyword, semantic and hybrid search, filters, relevance cut-off, grounded answer, citations, history (re-ranking is in review, PR #75) | `api/v1/retrieval.py`, `api/v1/chat.py`, `services/qa.py` |
| 5 Public guest Q&A | Answers over admin-selected showcase documents, with free-question limits | `api/v1/public.py` |
| 6 Administration | User health, quarantine, user wipe, showcase selection, security audit log | `api/v1/admin.py` |

## Level 2: process 3, document processing (background worker)

```mermaid
flowchart LR
    Q[(D4 Redis job)] --> W1[3.1 Parse in sandbox<br/>no network, read-only]
    W1 --> W2[3.2 Find images<br/>and read them with OCR]
    W2 --> W3[3.3 Near-duplicate check<br/>MinHash 50% or more]
    W3 --> W4[3.4 Clean and split<br/>~1,000-character chunks]
    W4 --> W5[3.5 Enrich<br/>document, page, section]
    W5 --> W6[3.6 Embed<br/>nomic-embed-text via Ollama]
    W6 --> V[(D2 ChromaDB)]
    W5 --> P[(D1 document_chunks)]
    W6 --> S[(D1 status: indexed)]
    W1 -. "fails" .-> F[(D1 status: failed<br/>+ reason, Retry button)]
```

## Level 2: process 4, answering a question

```mermaid
flowchart LR
    Qn([Question]) --> A1[4.1 Embed question<br/>Ollama]
    A1 --> A2[4.2 Search own private<br/>+ public vectors]
    A2 --> A3[4.3 Re-check every passage<br/>against PostgreSQL RLS]
    A3 --> A4[4.4 Relevance cut-off<br/>enough evidence?]
    A4 -- "no" --> N([Not enough information])
    A4 -- "yes" --> A5[4.5 Remove injected instructions,<br/>fit context window]
    A5 --> A6[4.6 Generate answer<br/>qwen2.5:3b, temperature 0.1]
    A6 --> A7[4.7 Verify claims against<br/>passages, add citations]
    A7 --> Ans([Answer + highlighted sources])
    A7 --> H[(D1 conversation history)]
```

## Trust boundaries

- **Untrusted input** (uploaded files, questions, retrieved text) is checked before use: files are
  scanned and parsed in an isolated container; retrieved text is cleaned of instructions; model
  output is verified against the source passages.
- **Every read of user data** goes through PostgreSQL row-level security, and every vector search
  result is re-checked against PostgreSQL before it reaches the model or the user.
- **Guests** never see private documents and can never download files; they only receive highlighted
  excerpts from documents an admin marked as showcase.
