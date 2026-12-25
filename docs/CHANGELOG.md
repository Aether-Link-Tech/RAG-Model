# Changelog

Every pull request merged into `develop`, newest first, grouped by month.
The PR number links to GitHub (`Aether-Nova-Dev/RAG-Model`). Jira keys are in project `AL`.

To regenerate the raw list:

```bash
git log develop --merges --first-parent --format='%cs %s%n%b'
```

## Upgrade slots

| Planned | Where it lands |
|---|---|
| Live voice conversation (speak a question, hear the answer) | `whisper-voice` service, `/api/v1/speech/*`, chat composer. See [ARCHITECTURE.md §10](ARCHITECTURE.md) |
| Next items | Add a row here when the PR is opened |

---

## December 2026

| Date | PR | Change |
|---|---|---|
| 2026-12-25 | #130 | 1 GB uploads and admin-set per-user storage limits (FR-085 / AL-350 – AL-352) |
| 2026-12-25 | #129 | Lens magnifier in the PDF and TXT viewers |
| 2026-12-24 | #128 | ChromaDB explorer API and admin page, User Health redesign, unified sticky header with sidebar toggle |
| 2026-12-24 | #126 | Retry no longer crashes on an image that still has no readable text (AL-433) |
| 2026-12-24 | #125 | UI redesign across workspace, documents, auth and admin pages |
| 2026-12-23 | #124 | Keep LF line endings for shell scripts on every OS |
| 2026-12-23 | #123 | Retrieval overhaul: sentence-aware chunking, grounding rules, reliable streaming |
| 2026-12-22 | #122 | OCR retries with Tesseract only when the sandbox runs out of memory (AL-87) |
| 2026-12-22 | #121 | Questions about images; text cleaning and chunk min/max limits (AL-344, AL-34, AL-35) |
| 2026-12-22 | #120 | PDF viewer worker fix (AL-384) |
| 2026-12-22 | #119 | Wipe / quarantine test fixed on CI (AL-263) |
| 2026-12-22 | #118 | Sources, evidence inspector and User Health styles; pages scroll (AL-71, AL-273) |
| 2026-12-22 | #117 | Search the document a question names (AL-128) |
| 2026-12-22 | #116 | Fall back to a second Groq model when the first hits its limits (AL-368) |
| 2026-12-22 | #115 | Keep a PDF's text when its image OCR fails; OCR language English (AL-419) |
| 2026-12-22 | #114 | Review follow-ups after the Sprint 4 merges (build, NUL characters in text) |
| 2026-12-22 | #113 | Uploads and their progress stay visible on every page (AL-365) |
| 2026-12-22 | #112 | LLM semantic intent router |
| 2026-12-22 | #111 | Adaptive OCR pipeline inside the parser sandbox (AL-419) |
| 2026-12-22 | #109 | Stop OCR when a document is deleted; time budget checked per image (AL-421, AL-422) |
| 2026-12-22 | #108 | Security quarantine survives a user wipe (FR-073 / AL-263) |
| 2026-12-22 | #107 | Safe preview copy for every upload (AL-376) |
| 2026-12-22 | #106 | Upload documents from the chat (AL-361) |
| 2026-12-22 | #105 | Live search with results as you type (AL-406) |
| 2026-12-22 | #104 | Multi-file upload list with per-file progress and retry (AL-359) |
| 2026-12-22 | #95 | Conversation context prioritized for follow-up questions (AL-65) |
| 2026-12-22 | #87 | Query rewriter tests for multi-turn follow-ups |
| 2026-12-19 | #103 | Staged upload pipeline with background malware scan (AL-373) |
| 2026-12-18 | #101 | CI: single Alembic head check, pinned torch |
| 2026-12-18 | #100 | Answers through Groq with Alibaba Cloud fallback (FR-089 / AL-368) |
| 2026-12-16 | #98 | Firebase Google sign-in |
| 2026-12-15 | #97 | User email and full name stored as plain columns |
| 2026-12-15 | #96 | Workspace UI redesign; Celery broker environment in Docker |
| 2026-12-15 | #91 | Citation privacy filter and TC-ISO-04 tests (FR-047 / AL-73) |
| 2026-12-14 | #92 | Ollama in Docker, PNG detection, team workflow rules |
| 2026-12-13 | #94 | Per-user storage limit, upload rate limit, batch pre-check (FR-087 / AL-357) |
| 2026-12-13 | #93 | Per-user processing queue and size-based time limits (FR-087 / AL-358) |
| 2026-12-11 | #90 | PNG/JPG upload with OCR and a clear "not enough text" message (FR-084 / AL-344) |
| 2026-12-11 | #89 | User health API for the admin dashboard (FR-076 / AL-107) |
| 2026-12-11 | #88 | Guest Q&A on the landing page |
| 2026-12-11 | #86 | More security isolation tests |
| 2026-12-09 | #85 | Automatic quarantine and admin un-quarantine (FR-074 / AL-105) |
| 2026-12-09 | #83 | Citations table with RLS and persistence (AL-315, AL-316, AL-318) |
| 2026-12-08 | #84 | Configurable backend port (`BACKEND_PORT`) |
| 2026-12-07 | #82 | Sandbox waits for Docker's own container removal |
| 2026-12-07 | #81 | Per-source attribution (FR-036 / AL-60) |
| 2026-12-07 | #80 | Query rewriting for follow-up questions (FR-029 / AL-52) |
| 2026-12-07 | #79 | Evidence inspector panel for citations (FR-045 / AL-71) |
| 2026-12-07 | #76 | ERD and data flow diagrams |
| 2026-12-06 | #75 | Optional cross-encoder re-ranking (FR-026 / AL-230 – AL-232) |
| 2026-12-05 | #67 | Frontend pages |
| 2026-12-01 | #74 | Empty section left out of the embedding header so the relevance threshold holds |
| 2026-12-01 | #73 | Relevance threshold with a no-results signal (FR-027 / AL-233 – AL-235) |
| 2026-12-01 | #72 | End-to-end public knowledge base and integrity tests (FR-078 / AL-276 – AL-278) |
| 2026-12-01 | #66 | Enrich and persist document chunks |

## November 2026

| Date | PR | Change |
|---|---|---|
| 2026-11-30 | #71 | Admin user wipe endpoint (AL-262) |
| 2026-11-30 | #68 | User-scoped wipe service (AL-261) |
| 2026-11-30 | #65 | Cross-user vector isolation tests (AL-257) |
| 2026-11-29 | #64 | Per-user storage isolation (AL-101) |
| 2026-11-29 | #63 | Frontend theme, navigation and pages |
| 2026-11-29 | #62 | Page and section recorded for each chunk (FR-022 / AL-217) |
| 2026-11-29 | #61 | Semantic search scores, `top_k` and source fields (FR-022 / AL-42) |
| 2026-11-28 | #60 | Conversation history saved |
| 2026-11-28 | #59 | Retry for failed documents |
| 2026-11-26 | #58 | Presentation slides |
| 2026-11-26 | #57 | Per-user health dashboard (FR-076 / AL-273) |
| 2026-11-26 | #56 | Local-only ports and per-browser guest limits |
| 2026-11-26 | #44 | Document indexing as a Celery job |
| 2026-11-24 | #55 | Guest free-question allowance with sign-in prompt |
| 2026-11-24 | #54 | Landing page with guest Q&A over showcase documents |
| 2026-11-24 | #53 | Public documents in a shared public directory (AL-101) |
| 2026-11-24 | #52 | BM25 keyword search over authorized chunks (FR-023 / AL-43) |
| 2026-11-24 | #51 | Frontend connected to the backend: chat, publish, Docker |
| 2026-11-17 | #50 | RapidOCR engine and OCR resource limits (AL-283) |
| 2026-11-17 | #49 | `document_chunks` table with RLS and OCR columns (AL-205, AL-284) |
| 2026-11-17 | #48 | RAG evaluation harness and report (FR-052 – FR-056 / AL-80 – AL-84) |
| 2026-11-17 | #46 | Hallucination defence and claim linking (FR-044, FR-048 – FR-051) |
| 2026-11-15 | #45 | Grounded Q&A endpoint with citations (FR-028, FR-030, FR-031, FR-046) |
| 2026-11-15 | #43 | OCR model loaded from the local cache first (AL-241) |
| 2026-11-14 | #42 | Hardened per-user storage path builder (AL-253) |
| 2026-11-13 | #41 | Stale-chunk cleanup on re-index, `chunk_id` metadata |
| 2026-11-13 | #40 | Embedding batching, retry with backoff, dimension check |
| 2026-11-13 | #39 | Chunk context and metadata builder |
| 2026-11-13 | #38 | Section-aware text chunking |
| 2026-11-13 | #37 | Text cleaning (Unicode normalization, whitespace, broken characters) |
| 2026-11-13 | #36 | Text extraction for PDF, DOCX and TXT |
| 2026-11-11 | #34 | Extracted OCR images kept when a document is published (AL-90) |
| 2026-11-11 | #33 | UI screenshots |
| 2026-11-10 | #32 | User status and quarantine block (AL-265, AL-266) |
| 2026-11-10 | #31 | OCR of images inside PDF/DOCX (FR-058 – FR-063 / AL-87 – AL-92) |
| 2026-11-10 | #30 | Near-duplicate detection (≥ 50 % similar) with privacy-safe messages (FR-081 / AL-113) |
| 2026-11-09 | #27 | `publish_document` SECURITY DEFINER function (AL-184) |
| 2026-11-08 | #25 | Sprint 1 completion: audit log, isolation, HTTPS, frontend, Docker |
| 2026-11-08 | #23 | Per-user collections and storage layout (FR-012 / AL-147, AL-139, AL-140) |
| 2026-11-08 | #18 | Frontend pages |
| 2026-11-07 | #17 | Only the root `lib/` is git-ignored |
| 2026-11-07 | #15 | Document download endpoint (AL-182) |
| 2026-11-07 | #10 | ClamAV scan of uploads (FR-066) |
| 2026-11-07 | #9 | MIME type spoofing detection (FR-065) |
| 2026-11-07 | #6 | Update and re-index documents (FR-010) |
| 2026-11-06 | #8 | Dangerous double-extension detection (FR-064) |
| 2026-11-04 | #14 | Malicious-file sandbox tests (AL-165) |
| 2026-11-04 | #13 | Parser output reading on Windows hosts (FR-067) |
| 2026-11-03 | #12 | Sandboxed file parsing (FR-067) |
| 2026-11-03 | #11 | Chunk-level access control with PostgreSQL RLS (AL-128) |

## October 2026

| Date | PR | Change |
|---|---|---|
| 2026-10-30 | #2 | Scoped SHA-256 duplicate detection (AL-176) |
| 2026-10-29 | #1 | Document management and API structure |
