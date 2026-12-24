"""Authenticated Speech-to-Text endpoint backed by the internal rag_whisper service.

POST /api/v1/speech/transcribe -> TranscriptionResponse
"""
from __future__ import annotations

import logging
import os
import re

from fastapi import APIRouter, File, Form, HTTPException, UploadFile, status

from backend.app.api.deps import CurrentUser
from backend.app.core.config import settings
from backend.app.schemas.speech import TranscriptionResponse
from backend.app.services.speech import (
    SpeechTimeoutError,
    SpeechUnavailableError,
    SpeechUpstreamError,
    get_stt_client,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/speech", tags=["speech"])

ALLOWED_AUDIO_MIME_TYPES = frozenset(
    {
        "audio/webm",
        "audio/wav",
        "audio/x-wav",
        "audio/wave",
        "audio/mpeg",
        "audio/mp3",
        "audio/mp4",
        "audio/x-m4a",
        "audio/m4a",
        "audio/ogg",
        "audio/flac",
        "audio/aac",
    }
)

ALLOWED_AUDIO_EXTENSIONS = frozenset(
    {".webm", ".wav", ".mp3", ".mp4", ".m4a", ".ogg", ".flac", ".aac"}
)

_LANGUAGE_PATTERN = re.compile(r"^[a-zA-Z]{2,5}(?:-[a-zA-Z]{2,4})?$")
_READ_CHUNK_SIZE = 64 * 1024


def _normalize_mime(content_type: str | None) -> str:
    if not content_type:
        return ""
    return content_type.split(";", 1)[0].strip().lower()


def _validate_audio_format(filename: str | None, content_type: str | None) -> tuple[str, str]:
    base_mime = _normalize_mime(content_type)
    ext = os.path.splitext(filename or "")[1].lower()

    if base_mime in ALLOWED_AUDIO_MIME_TYPES:
        safe_filename = os.path.basename(filename or "") or f"recording{_ext_for_mime(base_mime)}"
        return safe_filename, base_mime

    if base_mime in {"", "application/octet-stream"} and ext in ALLOWED_AUDIO_EXTENSIONS:
        safe_filename = os.path.basename(filename or "") or f"recording{ext}"
        return safe_filename, "application/octet-stream"

    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Unsupported audio format. Please upload a valid audio recording.",
    )


def _ext_for_mime(mime: str) -> str:
    mapping = {
        "audio/webm": ".webm",
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "audio/wave": ".wav",
        "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3",
        "audio/mp4": ".mp4",
        "audio/x-m4a": ".m4a",
        "audio/m4a": ".m4a",
        "audio/ogg": ".ogg",
        "audio/flac": ".flac",
        "audio/aac": ".aac",
    }
    return mapping.get(mime, ".webm")


def _validate_language(language: str | None) -> str | None:
    if language is None:
        return None
    cleaned = language.strip().lower()
    if not cleaned:
        return None
    if not _LANGUAGE_PATTERN.match(cleaned):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid language code.",
        )
    return cleaned


async def _read_bounded_audio(upload: UploadFile, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(_READ_CHUNK_SIZE)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail="Audio file exceeds the maximum allowed size of 10 MB.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


@router.post("/transcribe", response_model=TranscriptionResponse)
async def transcribe_speech(
    current_user: CurrentUser,
    file: UploadFile = File(...),
    language: str | None = Form(default=None),
) -> TranscriptionResponse:
    """Transcribe an uploaded voice recording using the internal Whisper service."""
    _ = current_user  # enforces authenticated active user via CurrentUser dependency

    if not settings.STT_ENABLED:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Speech-to-text is currently disabled.",
        )

    validated_language = _validate_language(language)
    safe_filename, safe_mime = _validate_audio_format(file.filename, file.content_type)
    audio_bytes = await _read_bounded_audio(file, settings.STT_MAX_UPLOAD_BYTES)

    if not audio_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Audio file is empty.",
        )

    try:
        result = await get_stt_client().transcribe(
            audio_bytes,
            filename=safe_filename,
            content_type=safe_mime,
            language=validated_language,
            timeout=settings.STT_TIMEOUT_SECONDS,
        )
    except SpeechTimeoutError:
        logger.warning("Speech transcription timed out for user %s", current_user.id)
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Speech transcription timed out. Please try a shorter recording.",
        )
    except SpeechUnavailableError:
        logger.warning("Whisper STT service unavailable for user %s", current_user.id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Speech transcription service is currently unavailable.",
        )
    except SpeechUpstreamError as exc:
        logger.warning("Whisper STT upstream failure for user %s: %s", current_user.id, exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Speech transcription failed. Please try again.",
        )

    return TranscriptionResponse(text=result.text, language=result.language)
