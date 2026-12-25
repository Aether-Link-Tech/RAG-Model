# Data Flow Diagrams (DFD)

How data moves through Aether Link, from the outside world down to the internal processes and data
stores. Based on the code in `backend/app/` on `develop` (`7609ed2`, updated 25 Dec 2026).

Answers come from **hosted LLM APIs** (Groq, then Alibaba), drawn as an external entity. Embeddings
(Ollama), OCR and speech-to-text (whisper) run in our own containers and are drawn inside the system.
Rendered images: `dfd/02` … `dfd/05` (`.png`), sources next to them (`.mmd`); re-render with
`python docs/tools/render_docs.py diagrams`.

## Level 0: context diagram

```mermaid
flowchart LR
    U([Registered user])
    A([Administrator])
    G([Guest visitor])
    L[[Hosted LLM APIs<br/>Groq, Alibaba]]
    F[[Firebase Auth<br/>Google Sign-In]]

    S((0<br/>Aether Link<br/>system))

    U -- "Google sign-in, documents, questions, voice" --> S
    S -- "answers with cited sources, document status, previews" --> U
    A -- "user actions, showcase choices, vector store actions" --> S
    S -- "user health, audit log, wipe summary, ChromaDB reports" --> A
    G -- "questions about showcase documents" --> S
    S -- "answers with highlighted excerpts, free-question count" --> G
    S -- "question, recent turns, authorised passages" --> L
    L -- "intent decision, generated answer" --> S
    S -- "Firebase ID token" --> F
    F -- "verified Google identity (UID, email)" --> S
```

Everything else (PostgreSQL, ChromaDB, Redis, file storage, ClamAV, Ollama embeddings, whisper OCR/STT,
the parser sandbox) runs inside the system boundary on our own host.

## Level 1: main processes and data stores

```mermaid
flowchart TB
    U([User])
    A([Admin])
    G([Guest])
    L[[Hosted LLM APIs]]
    F[[Firebase Auth]]

    P1((1<br/>Authenticate<br/>and manage account))
    P2((2<br/>Upload and<br/>stage document))
    P3((3<br/>Scan, process<br/>and index))
    P4((4<br/>Search and<br/>answer questions))
    P5((5<br/>Public guest<br/>Q&amp;A))
    P6((6<br/>Administration<br/>and audit))
    P7((7<br/>Voice input))

    D1[(D1 PostgreSQL<br/>users, documents, chunks, images,<br/>conversations, citations, audit log)]
    D2[(D2 ChromaDB<br/>private and public vectors)]
    D3[(D3 File storage<br/>staging, originals, previews,<br/>images, quarantine)]
    D4[(D4 Redis<br/>job queue, token blacklist,<br/>rate limits, guest counters)]

    U -- "Firebase ID token" --> P1
    P1 -- "access + refresh JWT" --> U
    P1 <-- "verify token (Google)" --> F
    P1 <-- "user record" --> D1
    P1 <-- "blacklisted tokens" --> D4

    U -- "file + visibility + collection" --> P2
    P2 -- "staged file" --> D3
    P2 -- "document row (queued)" --> D1
    P2 -- "processing job" --> D4
    P2 -- "accepted / rejected" --> U

    D4 -- "next job" --> P3
    D3 -- "staged file" --> P3
    P3 -- "chunks, images, fingerprints, status" --> D1
    P3 -- "vectors" --> D2
    P3 -- "promoted file, preview copy, quarantined file" --> D3

    U -- "question" --> P4
    D1 -- "history, ownership check (RLS), keyword index" --> P4
    D2 -- "candidate passages" --> P4
    P4 -- "question, turns, passages" --> L
    L -- "intent, answer" --> P4
    P4 -- "saved turn + citations" --> D1
    P4 -- "answer + citations" --> U

    G -- "question" --> P5
    D4 <-- "free-question counters" --> P5
    D2 -- "showcase passages" --> P5
    P5 -- "question, passages" --> L
    P5 -- "answer + excerpts" --> G

    U -- "audio" --> P7
    P7 -- "transcript" --> U

    A -- "wipe, quarantine, showcase, roles" --> P6
    D1 <-- "user health, audit events" --> P6
    D2 <-- "collections, integrity, delete" --> P6
    P6 -- "delete user files" --> D3
    P6 -- "reports" --> A
```

| Process | What it does | Main code |
|---|---|---|
| 1 Authenticate | Firebase Google Sign-In (`POST /auth/firebase`), internal JWTs, refresh rotation, logout blacklist, roles, account deletion | `api/v1/auth.py`, `services/firebase_auth.py`, `services/auth_state.py`, `api/v1/users.py` |
| 2 Upload and stage | Batch pre-check, limits, type and magic-byte check, double-extension check, SHA-256 duplicate check, staging file, queue job | `api/v1/documents.py`, `services/upload_limits.py`, `services/storage_paths.py` |
| 3 Scan, process, index | ClamAV scan, sandboxed parsing, OCR in whisper, near-duplicate check, cleaning, token chunking, enrichment, embedding, preview copy, promotion | `tasks/document_tasks.py`, `services/document_ingest.py` |
| 4 Search and answer | Intent routing, keyword / semantic / hybrid search, RLS re-check, relevance cut, grounded answer via hosted LLM, citations, history; live search | `api/v1/retrieval.py`, `api/v1/live_search.py`, `api/v1/chat.py`, `services/qa.py` |
| 5 Public guest Q&A | Answers over admin-selected showcase documents, per-browser and per-IP limits | `api/v1/public.py` |
| 6 Administration | User health, quarantine, wipe, roles, showcase, audit log, ChromaDB admin | `api/v1/admin.py`, `api/v1/admin_chroma.py` |
| 7 Voice input | Audio → whisper `/transcribe` → text placed in the question box | `api/v1/speech.py`, `services/speech.py` |

## Level 2: process 3, document processing (background worker)

```mermaid
flowchart LR
    Q[(D4 Redis job)] --> W0[3.0 Claim processing slot<br/>max 2 per user]
    W0 --> W1[3.1 ClamAV scan<br/>of staged file]
    W1 -- "infected" --> RJ[(D1 rejected<br/>D3 quarantine)]
    W1 --> W2[3.2 Parse in sandbox<br/>no network, read-only]
    W2 --> W3[3.3 OCR images<br/>whisper: Tesseract + RapidOCR]
    W3 --> W4[3.4 Near-duplicate check<br/>MinHash 50% or more]
    W4 --> W5[3.5 Clean and split<br/>400 tokens / 80 overlap]
    W5 --> W6[3.6 Enrich<br/>document, page, section, summary]
    W6 --> W7[3.7 Embed<br/>nomic-embed-text, Ollama container]
    W7 --> V[(D2 ChromaDB)]
    W6 --> P[(D1 document_chunks)]
    W7 --> W8[3.8 Safe preview copy<br/>in sandbox]
    W8 --> W9[3.9 Promote file<br/>status: indexed]
    W9 --> S[(D1 / D3)]
    W2 -. "fails / timeout / OOM" .-> F[(D1 status: failed<br/>+ reason, Retry button)]
```

## Level 2: process 4, answering a question

```mermaid
flowchart LR
    Qn([Question]) --> A0[4.0 Rate limit<br/>load history]
    A0 --> A1[4.1 Intent router<br/>hosted LLM]
    A1 -- "chat / general / refusal" --> Dir([Direct reply, no documents])
    A1 -- "document question" --> A2[4.2 Hybrid search<br/>own private + public]
    A2 --> A3[4.3 Re-check every passage<br/>against PostgreSQL RLS]
    A3 --> A4[4.4 Relevance cut-off<br/>enough evidence?]
    A4 -- "no" --> N([Not enough information])
    A4 -- "yes" --> A5[4.5 Remove injected instructions,<br/>fit context window]
    A5 --> A6[4.6 Generate answer<br/>Groq → Alibaba, temperature 0.1]
    A6 --> A7[4.7 Check citation markers,<br/>highlights, confidence]
    A7 --> Ans([Answer + highlighted sources])
    A7 --> H[(D1 messages + citations)]
```

## Trust boundaries

- **Untrusted input** (uploaded files, questions, audio, retrieved text, model output) is checked before
  use: files are staged, scanned and parsed in an isolated container; retrieved text is cleaned of
  instructions; model output is checked for invalid citations and injection.
- **Every read of user data** goes through PostgreSQL row-level security, and every vector search
  result is re-checked against PostgreSQL before it reaches the model or the user.
- **Hosted LLM boundary**: only the question, recent turns of the same conversation and passages the
  user is authorised to see cross it. Documents, files, vectors and user records never do.
- **Guests** never see private documents and can never download files; they only receive excerpts from
  documents an admin marked as showcase.
- **Admins** manage users, the audit log and the vector store from the admin pages; every admin action
  is checked against the admin role in the API and in PostgreSQL.

## Upgrade slot: live voice conversation

Live voice (speech in, spoken answers out) extends process 7. When it is merged, add its text-to-speech
service inside the system boundary and the flow "answer text → spoken reply → user" to Level 1 and a
Level 2 diagram here.
