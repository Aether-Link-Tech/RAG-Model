"""Authenticated Speech-to-Text endpoint backed by the internal rag_whisper service.

POST /api/v1/speech/transcribe -> TranscriptionResponse
POST /api/v1/speech/synthesize -> audio/wav (live voice replies)
"""
from __future__ import annotations

import logging
import os
import re

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile, status
from redis.exceptions import RedisError

from backend.app.api.deps import CurrentUser
from backend.app.core.config import settings
from backend.app.core.redis import get_redis
from backend.app.schemas.speech import SynthesisRequest, TranscriptionResponse
from backend.app.services.speech import (
    SpeechTimeoutError,
    SpeechUnavailableError,
    SpeechUpstreamError,
    get_stt_client,
    get_tts_client,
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


async def _enforce_tts_rate_limit(user_id) -> None:
    """Per-user 60 s Redis limit on synthesis; fails open (with a warning) if Redis is down."""
    limit = settings.TTS_RATE_LIMIT_PER_MINUTE
    if limit <= 0:
        return
    key = f"tts:rate:{user_id}"
    try:
        redis = get_redis()
        count = await redis.incr(key)
        if count == 1:
            await redis.expire(key, 60)
        if count > limit:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many voice replies. Please wait a moment.",
                headers={"Retry-After": "60"},
            )
    except HTTPException:
        raise
    except (RedisError, OSError) as exc:
        logger.warning("TTS rate limit unavailable; failing open: %s", exc)


@router.post(
    "/synthesize",
    response_class=Response,
    responses={200: {"content": {"audio/wav": {}}, "description": "Spoken reply as 16-bit WAV"}},
)
async def synthesize_speech(payload: SynthesisRequest, current_user: CurrentUser) -> Response:
    """Turn one sentence of an answer into speech for live voice (whisper-voice / Kokoro)."""
    if not settings.TTS_ENABLED:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Voice replies are currently disabled.",
        )
    text = payload.text.strip()
    if not text:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Text is empty.")
    if len(text) > settings.TTS_MAX_CHARS:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Text is longer than {settings.TTS_MAX_CHARS} characters.",
        )

    await _enforce_tts_rate_limit(current_user.id)

    try:
        audio = await get_tts_client().synthesize(
            text,
            voice=payload.voice,
            speed=payload.speed,
            timeout=settings.TTS_TIMEOUT_SECONDS,
        )
    except SpeechTimeoutError:
        logger.warning("Speech synthesis timed out for user %s", current_user.id)
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Voice reply timed out.",
        )
    except SpeechUnavailableError:
        logger.warning("TTS service unavailable for user %s", current_user.id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Voice reply service is currently unavailable.",
        )
    except SpeechUpstreamError as exc:
        logger.warning("TTS upstream failure for user %s: %s", current_user.id, exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Voice reply failed. Please try again.",
        )

    return Response(content=audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})
