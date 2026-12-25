"""Speech-to-text HTTP client for the internal Whisper ASR microservice."""
from __future__ import annotations

from dataclasses import dataclass
import threading
from typing import Protocol

import httpx

from backend.app.core.config import settings


@dataclass(frozen=True)
class TranscriptionResult:
    text: str
    language: str | None = None


class SpeechTranscriptionError(Exception):
    """Base error for speech transcription failures."""


class SpeechTimeoutError(SpeechTranscriptionError):
    """Raised when the upstream Whisper service times out."""


class SpeechUnavailableError(SpeechTranscriptionError):
    """Raised when the upstream Whisper service cannot be reached or is loading."""


class SpeechUpstreamError(SpeechTranscriptionError):
    """Raised when the upstream Whisper service returns an unexpected or invalid response."""


class STTClient(Protocol):
    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        filename: str,
        content_type: str,
        language: str | None = None,
        timeout: float = 60.0,
    ) -> TranscriptionResult: ...


class WhisperSTTClient:
    """Async HTTP client that posts audio uploads to the internal Whisper ASR service."""

    def __init__(
        self,
        base_url: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.transport = transport

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        filename: str,
        content_type: str,
        language: str | None = None,
        timeout: float = 60.0,
    ) -> TranscriptionResult:
        url = f"{self.base_url}/transcribe"
        form_data: dict[str, str] = {"task": "transcribe"}
        if language:
            form_data["language"] = language

        async with httpx.AsyncClient(transport=self.transport) as client:
            try:
                resp = await client.post(
                    url,
                    files={"file": (filename, audio_bytes, content_type)},
                    data=form_data,
                    timeout=timeout,
                )
            except httpx.TimeoutException as exc:
                raise SpeechTimeoutError("Whisper transcription timed out") from exc
            except httpx.HTTPError as exc:
                raise SpeechUnavailableError("Whisper transcription service unavailable") from exc

        if resp.status_code == 503:
            raise SpeechUnavailableError("Whisper model is still loading")
        if resp.status_code < 200 or resp.status_code >= 300:
            raise SpeechUpstreamError(f"Whisper service returned HTTP {resp.status_code}")

        try:
            payload = resp.json()
            if not isinstance(payload, dict) or "text" not in payload:
                raise SpeechUpstreamError("Whisper service returned invalid payload")
            raw_text = payload.get("text")
            if not isinstance(raw_text, str):
                raise SpeechUpstreamError("Whisper service returned non-string text")
            raw_language = payload.get("language")
            detected_language = str(raw_language) if raw_language is not None else None
        except SpeechUpstreamError:
            raise
        except Exception as exc:
            raise SpeechUpstreamError("Whisper service returned unreadable JSON") from exc

        return TranscriptionResult(text=raw_text.strip(), language=detected_language)


MAX_TTS_AUDIO_BYTES = 20 * 1024 * 1024


class TTSClient(Protocol):
    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        speed: float = 1.0,
        timeout: float = 30.0,
    ) -> bytes: ...


class WhisperVoiceTTSClient:
    """Async HTTP client for POST /synthesize on the internal whisper-voice service (returns WAV bytes)."""

    def __init__(
        self,
        base_url: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.transport = transport

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        speed: float = 1.0,
        timeout: float = 30.0,
    ) -> bytes:
        payload: dict[str, object] = {"text": text, "speed": speed}
        if voice:
            payload["voice"] = voice
        async with httpx.AsyncClient(transport=self.transport) as client:
            try:
                resp = await client.post(f"{self.base_url}/synthesize", json=payload, timeout=timeout)
            except httpx.TimeoutException as exc:
                raise SpeechTimeoutError("Speech synthesis timed out") from exc
            except httpx.HTTPError as exc:
                raise SpeechUnavailableError("Speech synthesis service unavailable") from exc

        if resp.status_code in (404, 503):
            # 404: the URL points at a service without TTS (e.g. the old whisper container).
            raise SpeechUnavailableError(f"Speech synthesis unavailable (HTTP {resp.status_code})")
        if resp.status_code < 200 or resp.status_code >= 300:
            raise SpeechUpstreamError(f"Speech synthesis returned HTTP {resp.status_code}")
        content_type = resp.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        audio = resp.content
        if content_type != "audio/wav" or not audio.startswith(b"RIFF") or len(audio) > MAX_TTS_AUDIO_BYTES:
            raise SpeechUpstreamError("Speech synthesis returned an invalid audio payload")
        return audio


_client: STTClient | None = None
_default: WhisperSTTClient | None = None
_tts_client: TTSClient | None = None
_tts_default: WhisperVoiceTTSClient | None = None
_lock = threading.Lock()


def get_tts_client() -> TTSClient:
    global _tts_default
    if _tts_client is not None:
        return _tts_client
    with _lock:
        if _tts_default is None:
            _tts_default = WhisperVoiceTTSClient(base_url=settings.whisper_tts_url)
        return _tts_default


def set_tts_client(client: TTSClient | None) -> None:
    """Allow tests to inject a fake or mock-transport TTS client."""
    global _tts_client
    _tts_client = client


def get_stt_client() -> STTClient:
    global _default
    if _client is not None:
        return _client
    with _lock:
        if _default is None:
            _default = WhisperSTTClient(base_url=settings.whisper_stt_url)
        return _default


def set_stt_client(client: STTClient | None) -> None:
    """Allow tests to inject a fake or mock-transport STT client."""
    global _client
    _client = client
