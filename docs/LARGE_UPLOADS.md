# Large uploads: limits for 1 GB files (FR-085 / AL-352)

For the testing phase a single upload may be up to **1 GB**. Every step that a file passes
through had its own, much smaller limit, so each one was raised. All values are settings: lower
them in `.env` for production.

## The limits, step by step

| Step | Setting (where) | Before | Now | Why |
| --- | --- | --- | --- | --- |
| Upload size (API) | `MAX_UPLOAD_BYTES` (`config.py`, `.env`) | 25 MB | 1 GB | The rule itself. The API checks the size header and again while streaming. |
| Upload panel | `MAX_UPLOAD_BYTES` (`frontend/src/services/config.ts`) | 25 MB | 1 GB | The browser refuses bigger files before sending them. Must match the API. |
| nginx | `client_max_body_size` (`frontend/nginx.conf`) | 30 MB | 1100 MB | Room for multipart overhead. Uploads are streamed to the API (`proxy_request_buffering off`), not saved inside the nginx container first. Proxy timeouts 600 s. |
| ClamAV | `CLAMD_CONF_StreamMaxLength`, `MaxFileSize`, `MaxScanSize` (`docker-compose.yml`) | 30 MB / default / default | 1100 MB / 1100 MB / 2000 MB | clamd must accept the whole stream and scan all of it, including unpacked DOCX/PDF content. |
| ClamAV client | `CLAMAV_TIMEOUT_SECONDS` | 25 s | 600 s | Streaming and scanning 1 GB takes minutes. |
| Sandbox input | `PARSER_MAX_INPUT_BYTES` (`docker/parser/runner.py`) | 30 MB | 1100 MB | Stdin mode now copies the file 1 MB at a time and stops as soon as it is too big. |
| Sandbox scratch space | `PARSER_TMPFS_SIZE` | 64 MB (fixed) | 1200 MB | In stdin mode the whole file lives in the `/tmp` tmpfs. |
| Sandbox memory | `PARSER_MEMORY_LIMIT` | 512 MB | 2 GB | tmpfs pages count against the container's memory, so the limit covers the file plus the parser. |
| Sandbox time | `PARSER_TIMEOUT_SECONDS` | 60 s | 600 s | Reading a very large document. |
| Extracted text | `PARSER_MAX_OUTPUT_BYTES` | 10 MB | 200 MB | Text from one document. |
| Layout output | `PARSER_LAYOUT_MAX_OUTPUT_BYTES` | 40 MB | 400 MB | Text per page plus embedded images. |
| OCR | `OCR_DOCUMENT_BUDGET_SECONDS` | 30 s | 300 s | Total OCR time for the images of one document. |
| Whole job | `PROCESSING_TIME_LIMIT_*` (FR-087 / AL-358) | — | 300 s + 60 s per 100 MB, max 1800 s | Already scales with file size; unchanged. |

Per-user storage (`MAX_USER_STORAGE_BYTES`, 1 GB) and upload rate limits come from FR-087 / AL-357.

## What did not change

The sandbox is as strict as before: no network, read-only root filesystem, unprivileged user
`10001:10001`, all capabilities dropped, `no-new-privileges`, 1 CPU, 64 processes, removed after
every run, and it still fails closed. Only its size, memory and time were raised.

## After changing these values

- Rebuild the parser image: `docker build -t rag-parser-sandbox:latest docker/parser`
- Rebuild and restart the stack: `docker compose up -d --build`
- Check ClamAV picked up its limits:
  `docker compose exec clamav grep -E "StreamMaxLength|MaxFileSize|MaxScanSize" /etc/clamav/clamd.conf`
- Docker Desktop needs enough memory for a 2 GB sandbox next to the rest of the stack
  (Settings → Resources; 8 GB or more is comfortable).

The presentation images in `docs/presentation/` still show the old 25 MB / 512 MB / 60 s values.
