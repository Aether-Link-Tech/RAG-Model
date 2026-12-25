"""POST /api/v1/speech/synthesize (live voice replies) and the whisper-voice TTS client."""
from __future__ import annotations

import io
import uuid
import wave
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.api.deps import get_current_user
from backend.app.api.v1 import speech as speech_api
from backend.app.core.config import settings
from backend.app.main import app
from backend.app.services import speech as speech_service
from backend.app.services.speech import (
    SpeechTimeoutError,
    SpeechUnavailableError,
    SpeechUpstreamError,
    WhisperVoiceTTSClient,
)


def _wav() -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(24000)
        w.writeframes(b"\x00\x00" * 240)
    return buf.getvalue()


class FakeTTS:
    def __init__(self, result=None, error: Exception | None = None):
        self.result = result if result is not None else _wav()
        self.error = error
        self.calls: list[dict] = []

    async def synthesize(self, text, *, voice=None, speed=1.0, timeout=30.0):
        self.calls.append({"text": text, "voice": voice, "speed": speed, "timeout": timeout})
        if self.error:
            raise self.error
        return self.result


@pytest.fixture
def fake_user():
    return SimpleNamespace(id=uuid.uuid4(), email="tester@example.com", role="user", status="active", is_deleted=False)


@pytest.fixture
def client(fake_user, monkeypatch):
    # Never touch the real Redis from these tests.
    monkeypatch.setattr(settings, "TTS_RATE_LIMIT_PER_MINUTE", 0)
    app.dependency_overrides[get_current_user] = lambda: fake_user
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        speech_service.set_tts_client(None)


def test_synthesize_requires_authentication():
    speech_service.set_tts_client(FakeTTS())
    try:
        with TestClient(app) as c:
            resp = c.post("/api/v1/speech/synthesize", json={"text": "Hello"})
        assert resp.status_code == 401
    finally:
        speech_service.set_tts_client(None)


def test_synthesize_returns_wav_and_forwards_options(client):
    fake = FakeTTS()
    speech_service.set_tts_client(fake)
    resp = client.post("/api/v1/speech/synthesize", json={"text": "  Hello there.  ", "voice": "af_heart", "speed": 1.2})
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/wav"
    assert resp.headers["cache-control"] == "no-store"
    assert resp.content.startswith(b"RIFF")
    assert fake.calls == [
        {"text": "Hello there.", "voice": "af_heart", "speed": 1.2, "timeout": settings.TTS_TIMEOUT_SECONDS}
    ]


@pytest.mark.parametrize(
    "payload",
    [
        {"text": ""},
        {"text": "hi", "voice": "../../etc/passwd"},
        {"text": "hi", "speed": 5},
        {"text": "x" * 2001},
    ],
)
def test_synthesize_rejects_invalid_payload(client, payload):
    speech_service.set_tts_client(FakeTTS())
    assert client.post("/api/v1/speech/synthesize", json=payload).status_code == 422


def test_synthesize_rejects_text_over_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "TTS_MAX_CHARS", 10)
    speech_service.set_tts_client(FakeTTS())
    assert client.post("/api/v1/speech/synthesize", json={"text": "a" * 11}).status_code == 413


def test_synthesize_disabled_returns_503(client, monkeypatch):
    monkeypatch.setattr(settings, "TTS_ENABLED", False)
    speech_service.set_tts_client(FakeTTS())
    assert client.post("/api/v1/speech/synthesize", json={"text": "hi"}).status_code == 503


@pytest.mark.parametrize(
    "error,status",
    [
        (SpeechTimeoutError("t"), 504),
        (SpeechUnavailableError("u"), 503),
        (SpeechUpstreamError("onnxruntime crashed at /models/x"), 502),
    ],
)
def test_synthesize_maps_upstream_errors_without_leaking(client, error, status):
    speech_service.set_tts_client(FakeTTS(error=error))
    resp = client.post("/api/v1/speech/synthesize", json={"text": "hi"})
    assert resp.status_code == status
    assert "onnx" not in resp.text and "/models" not in resp.text


def test_synthesize_rate_limit_returns_429(client, monkeypatch):
    class FakeRedis:
        def __init__(self):
            self.n = 0

        async def incr(self, _key):
            self.n += 1
            return self.n

        async def expire(self, _key, _ttl):
            return True

    redis = FakeRedis()
    monkeypatch.setattr(settings, "TTS_RATE_LIMIT_PER_MINUTE", 2)
    monkeypatch.setattr(speech_api, "get_redis", lambda: redis)
    speech_service.set_tts_client(FakeTTS())
    codes = [client.post("/api/v1/speech/synthesize", json={"text": "hi"}).status_code for _ in range(3)]
    assert codes == [200, 200, 429]


# ------------------------------------------------------------------ client against a mock transport

@pytest.mark.asyncio
async def test_tts_client_posts_json_and_returns_wav():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = request.content
        return httpx.Response(200, content=_wav(), headers={"content-type": "audio/wav"})

    client = WhisperVoiceTTSClient("http://voice:9000/", transport=httpx.MockTransport(handler))
    audio = await client.synthesize("Hello", voice="af_heart", speed=1.0)
    assert audio.startswith(b"RIFF")
    assert seen["url"] == "http://voice:9000/synthesize"
    assert b'"voice":"af_heart"' in seen["body"].replace(b" ", b"")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "response,error",
    [
        (httpx.Response(404), SpeechUnavailableError),   # old whisper container has no /synthesize
        (httpx.Response(503), SpeechUnavailableError),
        (httpx.Response(500), SpeechUpstreamError),
        (httpx.Response(200, content=b"<html>", headers={"content-type": "text/html"}), SpeechUpstreamError),
        (httpx.Response(200, content=b"not-a-wav", headers={"content-type": "audio/wav"}), SpeechUpstreamError),
    ],
)
async def test_tts_client_maps_bad_responses(response, error):
    client = WhisperVoiceTTSClient("http://voice:9000", transport=httpx.MockTransport(lambda _r: response))
    with pytest.raises(error):
        await client.synthesize("Hello")


@pytest.mark.asyncio
async def test_tts_client_maps_connection_errors():
    def boom(_request):
        raise httpx.ConnectError("refused")

    client = WhisperVoiceTTSClient("http://voice:9000", transport=httpx.MockTransport(boom))
    with pytest.raises(SpeechUnavailableError):
        await client.synthesize("Hello")


def test_tts_url_falls_back_to_stt_url(monkeypatch):
    monkeypatch.setattr(settings, "WHISPER_TTS_URL", "")
    monkeypatch.setattr(settings, "WHISPER_STT_URL", "http://whisper-voice:9000/")
    assert settings.whisper_tts_url == "http://whisper-voice:9000"
    monkeypatch.setattr(settings, "WHISPER_TTS_URL", "http://tts:9000")
    assert settings.whisper_tts_url == "http://tts:9000"
