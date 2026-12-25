# Aether Link — Product Context (`PRODUCT.md`)

Aether Link is a document-grounded RAG (Retrieval-Augmented Generation) workspace for uploading, organizing, searching, and querying private and public knowledge bases with verifiable citations and OCR support.

---

## 1. User Roles & Access Boundaries
- **Guest (unauthenticated):**
  - Can browse the public landing page (`/`) and ask questions over admin-selected showcase documents (subject to guest quota).
  - Redirected to `/login` (Google Sign-In via Firebase) for workspace routes.
- **Member (authenticated user):**
  - Uploads and manages their own private documents and collections (`/documents`), views PDF/TXT files (`/documents/:documentId/view`), and optionally publishes indexed private documents to the shared public knowledge base.
  - Queries private documents, public knowledge, or both in `/chat` with streamed answers, inline `[n]` citations, and follow-up suggestions.
- **Admin (`role === 'admin'`):**
  - All Member capabilities, plus landing-page showcase curation on public indexed documents.
  - Access to administration consoles:
    - `/admin/users` (**User Health**): account status, storage/document counts, quarantine lift, and user data wipe.
    - `/admin/audit` (**Audit Log**): rejected uploads, blocked downloads, and denied actions (90-day retention).
    - `/admin/chromadb` (**ChromaDB Admin**): vector collection inspection, configuration, and integrity checks.

---

## 2. Core Screens & Routes (`frontend/src/App.tsx`)

| Route | Guard | Primary Purpose |
| --- | --- | --- |
| `/` | Public | Project overview and guest Q&A over showcase documents |
| `/login` | `GuestOnly` | Google-only sign-in (`/signup` and `/verify-email` redirect here) |
| `/chat` | `RequireAuth` | Streamed grounded Q&A, scope toggles (`Private Docs`, `Public Knowledge`), citation chips, `SourcesPanel` modal, `EvidenceInspector` drawer, quick `UploadPanel` modal |
| `/documents` | `RequireAuth` | Document library, collection filters, multi-file upload queue, `DocumentDrawer` details & actions |
| `/documents/:documentId/view` | `RequireAuth` | In-app PDF/TXT viewer with page navigation, zoom, and search |
| `/admin/users` | `RequireAdmin` | User health metrics, un-quarantine, and user wipe |
| `/admin/audit` | `RequireAdmin` | Filterable security & moderation audit log |
| `/admin/chromadb` | `RequireAdmin` | ChromaDB collections, config, and integrity diagnostics |

---

## 3. Grounding, Accuracy & UX Copy Rules
- **Citation fidelity:** Every claim in `/chat` is backed by inline `[n]` citation chips opening `EvidenceInspector` (document name, page, section, relevance %, OCR badge when extracted from an image, and highlighted supporting sentence).
- **Honest uncertainty:** When evidence is insufficient, unverified, or flagged for prompt injection, the UI surfaces explicit notices rather than fabricating answers.
- **Clear destructive confirmations:** Irreversible actions (delete document, publish to everyone, wipe user data) require explicit confirmation dialogs; high-risk admin wipes require typing the target user's email.
- **Plain, direct copy:** No generic marketing filler or placeholder text; status labels (`Queued`, `Scanning`, `Processing`, `Ready`, `Failed`, `Rejected`) must match backend document states accurately.
