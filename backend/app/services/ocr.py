"""OCR client (FR-059 / AL-239, AL-240): HTTP client for the internal Whisper OCR service.

Any failure is reported per image as OCRFailure, never raised for a single image, so the
pipeline can skip it (FR-063).
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Protocol, Sequence, Union

import httpx

from backend.app.core.config import settings


@dataclass(frozen=True)
class OCRText:
    text: str
    confidence: float  # 0..1 normalized confidence
    engine: str


@dataclass(frozen=True)
class OCRFailure:
    reason: str


OCROutcome = Union[OCRText, OCRFailure]


class OCRClient(Protocol):
    async def recognize(self, images: Sequence[bytes], timeout: float) -> list[OCROutcome]: ...


class WhisperOCRClient:
    """Async HTTP client that posts images to the Whisper OCR microservice."""

    def __init__(
        self,
        base_url: str,
        lang: str = "eng",
        fmt: str = "markdown",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.lang = lang
        self.fmt = fmt
        self.transport = transport

    async def recognize(self, images: Sequence[bytes], timeout: float) -> list[OCROutcome]:
        if not images:
            return []

        deadline = time.monotonic() + timeout
        outcomes: list[OCROutcome] = []
        url = f"{self.base_url}/ocr"

        async with httpx.AsyncClient(transport=self.transport) as client:
            for data in images:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    outcomes.append(OCRFailure("OCR timed out"))
                    continue

                try:
                    resp = await client.post(
                        url,
                        files={"file": ("image.png", data, "application/octet-stream")},
                        data={
                            "lang": self.lang,
                            "engine": "auto",
                            "format": self.fmt,
                            "min_chars": "0",
                        },
                        timeout=remaining,
                    )
                except httpx.TimeoutException:
                    outcomes.append(OCRFailure("OCR timed out"))
                    continue
                except httpx.HTTPError:
                    outcomes.append(OCRFailure("OCR service unavailable"))
                    continue
                except Exception as exc:
                    outcomes.append(OCRFailure(f"OCR failed: {type(exc).__name__}"))
                    continue

                if resp.status_code < 200 or resp.status_code >= 300:
                    reason = f"OCR service error ({resp.status_code})"
                    if resp.status_code == 400:
                        try:
                            body = resp.json()
                            if isinstance(body, dict) and body.get("detail"):
                                reason = str(body["detail"])
                        except Exception:
                            pass
                    outcomes.append(OCRFailure(reason))
                    continue

                try:
                    payload = resp.json()
                    if not isinstance(payload, dict):
                        outcomes.append(OCRFailure("OCR service returned invalid response"))
                        continue
                    raw_conf = float(payload.get("confidence", 0.0))
                except Exception:
                    outcomes.append(OCRFailure("OCR service returned invalid response"))
                    continue

                conf = max(0.0, min(1.0, raw_conf / 100.0))
                text = str(payload.get("text", ""))
                engine = str(payload.get("engine") or "whisper")
                outcomes.append(OCRText(text=text, confidence=conf, engine=engine))

        return outcomes


_client: OCRClient | None = None
_default: WhisperOCRClient | None = None
_lock = threading.Lock()


def get_ocr_client() -> OCRClient:
    global _default
    if _client is not None:
        return _client
    with _lock:
        if _default is None:
            _default = WhisperOCRClient(
                base_url=settings.WHISPER_OCR_URL,
                lang=settings.OCR_ADAPTIVE_LANG,
                fmt=settings.OCR_ADAPTIVE_FORMAT,
            )
        return _default


def set_ocr_client(client: OCRClient | None) -> None:
    """Tests replace the OCR client with a fake engine."""
    global _client
    _client = client
