# Aether Link: presentation slides

1920×1080 (16:9) slides for the class presentation, matching the code on `develop` (December 2026).
Numbers come from `backend/app/core/config.py`, [EVALUATION.md](../EVALUATION.md) and
[OCR_ACCURACY_ADAPTIVE.md](../OCR_ACCURACY_ADAPTIVE.md).

| Slide | What it shows |
| --- | --- |
| [01_system_architecture](01_system_architecture.png) | Every service and how they connect: browser → Caddy (HTTPS) → nginx → FastAPI; PostgreSQL with RLS, Redis, Celery worker, ChromaDB, Ollama embeddings, `whisper` (OCR + speech-to-text), ClamAV, parser sandbox, Firebase sign-in, hosted LLM APIs. Includes the live-voice upgrade slot |
| [02_upload_pipeline](02_upload_pipeline.png) | Staged upload: checks → queued → ClamAV scan → sandbox parsing → adaptive OCR → near-duplicate check → 400 / 80-token chunks → embeddings → safe preview copy → indexed |
| [03_question_pipeline](03_question_pipeline.png) | Intent router → hybrid search → RLS re-check of every chunk → relevance and evidence rules → injection cleaning → hosted LLM with fallback → cited, highlighted answer |
| [04_thresholds_and_decisions](04_thresholds_and_decisions.png) | Every threshold (router 0.65, distance 0.55, best + 0.12, evidence rule, 6,000-token context, 0.68 / 0.83, search 0.5 / 0.2, 50 % near-duplicate, limits) and what it decides |
| [05_ai_models](05_ai_models.png) | Models and where they run; evaluation of 25 Dec 2026 (98 % correct vs 75 % standard RAG, 100 % right citation, 0 % invented answers, MRR 0.94, OCR error 0.160 → 0.038) |
| [06_security_layers](06_security_layers.png) | Eight independent protections: sign-in, upload safety, sandbox, database RLS, vector isolation, AI safety, sharing rules, audit and limits |
| [07_public_link_cloudflare](07_public_link_cloudflare.png) | How the public demo link works with Cloudflare Tunnel, and what passes through Cloudflare |

## Editing a slide

Each PNG is rendered from an HTML file in [`src/`](src/) that shares [`src/slides.css`](src/slides.css).
Edit the HTML, then from the repository root:

```bash
python -I docs/tools/render_docs.py slides
```

The script uses headless Chrome or Edge. A new slide only needs a file named `NN_name.html` in `src/`.

Glossary: distance = how different two meanings are (0 = identical); similarity = 1 − distance;
RLS = PostgreSQL row-level security; OCR = reading text from images.
