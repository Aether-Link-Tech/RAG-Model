"""Download the re-ranker model into the Hugging Face cache ahead of time (FR-026 / AL-231).

    python -m backend.app.scripts.download_models                     # on the host
    docker compose run --rm backend python -m backend.app.scripts.download_models

In Docker the cache is the `hf_cache` volume shared by the backend and worker, so the
model is downloaded once and survives rebuilds. Downloads resume if the network drops.
"""
from __future__ import annotations

import sys
import time

from backend.app.services.reranker import model_repo

PATTERNS = ["*.json", "*.safetensors", "*.model", "*.txt"]


def main(attempts: int = 5) -> int:
    from huggingface_hub import snapshot_download

    for attempt in range(1, attempts + 1):
        try:
            path = snapshot_download(model_repo(), allow_patterns=PATTERNS)
        except Exception as exc:  # network errors; partial files are resumed next time
            print(f"Attempt {attempt}/{attempts} failed: {type(exc).__name__}", file=sys.stderr)
            time.sleep(min(30, 5 * attempt))
            continue
        print(f"{model_repo()} is cached at {path}")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
