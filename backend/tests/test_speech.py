"""Unit tests for authenticated Speech-to-Text endpoint, WhisperSTTClient, and Whisper app."""
from __future__ import annotations

import importlib.util
import sys
import types
import uuid
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from backend.app.api.deps import get_current_user
from backend.app.core.config import settings
from backend.app.main import app
from backend.app.services import speech as speech_service
from backend.app.services.speech import WhisperSTTClient

_WHISPER_DIR = Path(__file__).resolve().parents[2] / "docker" / "whisper"


@pytest.fixture
def fake_user():
    return SimpleNamespace(
        id=uuid.uuid4(),
        email="tester@example.com",
        role="user",
        status="active",
        is_deleted=False,
    )


@pytest.fixture
def authed_client(fake_user):
    app.dependency_overrides[get_current_user] = lambda: fake_user
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.pop(get_current_user, None)
        speech_service.set_stt_client(None)


def test_transcribe_requires_authentication():
    with TestClient(app) as client:
        resp = client.post(
            "/api/v1/speech/transcribe",
            files={"file": ("clip.webm", b"fake-audio-bytes", "audio/webm")},
        )
    assert resp.status_code == 401


def test_transcribe_english_success_and_forwards_language(authed_client):
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["body"] = request.content.decode("utf-8", errors="ignore")
        return httpx.Response(
            200,
            json={"text": "  Hello from Whisper  ", "language": "en", "segments": []},
        )

    speech_service.set_stt_client(
        WhisperSTTClient(base_url="http://whisper:9000", transport=httpx.MockTransport(handler))
    )

    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("voice.webm", b"RIFF....WAVE", "audio/webm;codecs=opus")},
        data={"language": "en"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"text": "Hello from Whisper", "language": "en"}
    assert captured["url"] == "http://whisper:9000/transcribe"
    assert 'name="language"' in captured["body"]
    assert "en" in captured["body"]


def test_transcribe_arabic_autodetect_omits_language(authed_client):
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["body"] = request.content.decode("utf-8", errors="ignore")
        return httpx.Response(
            200,
            json={"text": "مرحباً كيف حالك", "language": "ar", "segments": []},
        )

    speech_service.set_stt_client(
        WhisperSTTClient(base_url="http://whisper:9000", transport=httpx.MockTransport(handler))
    )

    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("arabic.webm", b"fake-webm-bytes", "audio/webm")},
    )
    assert resp.status_code == 200
    assert resp.json() == {"text": "مرحباً كيف حالك", "language": "ar"}
    assert 'name="language"' not in captured["body"]


def test_transcribe_rejects_empty_file(authed_client):
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("empty.webm", b"", "audio/webm")},
    )
    assert resp.status_code == 400
    assert "empty" in resp.json()["detail"].lower()


def test_transcribe_rejects_oversized_file(authed_client, monkeypatch):
    monkeypatch.setattr(settings, "STT_MAX_UPLOAD_BYTES", 1024)
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("large.webm", b"x" * 2048, "audio/webm")},
    )
    assert resp.status_code == 413
    assert "maximum allowed size" in resp.json()["detail"].lower()


@pytest.mark.parametrize(
    ("filename", "mime"),
    [
        ("notes.txt", "text/plain"),
        ("doc.pdf", "application/pdf"),
        ("pic.png", "image/png"),
        ("blob.bin", "application/octet-stream"),
    ],
)
def test_transcribe_rejects_invalid_audio_format(authed_client, filename, mime):
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": (filename, b"not-audio", mime)},
    )
    assert resp.status_code == 400
    assert "unsupported audio format" in resp.json()["detail"].lower()


def test_transcribe_rejects_invalid_language_code(authed_client):
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("clip.webm", b"audio", "audio/webm")},
        data={"language": "invalid_lang_123!"},
    )
    assert resp.status_code == 400
    assert "language" in resp.json()["detail"].lower()


def test_transcribe_disabled_returns_503(authed_client, monkeypatch):
    monkeypatch.setattr(settings, "STT_ENABLED", False)
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("clip.webm", b"audio", "audio/webm")},
    )
    assert resp.status_code == 503


def test_transcribe_timeout_returns_504(authed_client):
    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("upstream timed out")

    speech_service.set_stt_client(
        WhisperSTTClient(base_url="http://whisper:9000", transport=httpx.MockTransport(handler))
    )
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("clip.webm", b"audio", "audio/webm")},
    )
    assert resp.status_code == 504
    assert "timed out" in resp.json()["detail"].lower()


def test_transcribe_connection_error_returns_503(authed_client):
    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("cannot connect to http://whisper:9000")

    speech_service.set_stt_client(
        WhisperSTTClient(base_url="http://whisper:9000", transport=httpx.MockTransport(handler))
    )
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("clip.webm", b"audio", "audio/webm")},
    )
    assert resp.status_code == 503
    detail = resp.json()["detail"].lower()
    assert "unavailable" in detail
    assert "http://whisper:9000" not in detail


def test_transcribe_whisper_500_returns_clean_502(authed_client):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"detail": "Internal torch traceback"})

    speech_service.set_stt_client(
        WhisperSTTClient(base_url="http://whisper:9000", transport=httpx.MockTransport(handler))
    )
    resp = authed_client.post(
        "/api/v1/speech/transcribe",
        files={"file": ("clip.webm", b"audio", "audio/webm")},
    )
    assert resp.status_code == 502
    assert "torch" not in resp.json()["detail"].lower()


def test_whisper_container_app_transcribe_contract(monkeypatch):
    """Verify docker/whisper/app.py /transcribe uses threadpool helper and returns contract."""
    if str(_WHISPER_DIR) not in sys.path:
        sys.path.insert(0, str(_WHISPER_DIR))
    if "whisper" not in sys.modules:
        stub = types.ModuleType("whisper")
        stub.load_model = lambda _name: None
        monkeypatch.setitem(sys.modules, "whisper", stub)
    if "ocr_pipeline" not in sys.modules:
        monkeypatch.setitem(sys.modules, "ocr_pipeline", types.ModuleType("ocr_pipeline"))
    if "pdf_ocr" not in sys.modules:
        monkeypatch.setitem(sys.modules, "pdf_ocr", types.ModuleType("pdf_ocr"))

    spec = importlib.util.spec_from_file_location("whisper_stt_test_app", _WHISPER_DIR / "app.py")
    whisper_app = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(whisper_app)

    calls: list[dict] = []

    class FakeModel:
        def transcribe(self, path: str, **opts):
            calls.append({"path": path, "opts": opts})
            return {"text": "  hello world  ", "language": opts.get("language") or "en", "segments": []}

    whisper_app.model = FakeModel()
    client = TestClient(whisper_app.app)
    resp = client.post(
        "/transcribe",
        files={"file": ("sample.webm", b"fake-bytes", "audio/webm")},
        data={"task": "transcribe"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"text": "hello world", "language": "en", "segments": []}
    assert len(calls) == 1
    assert calls[0]["opts"] == {"task": "transcribe"}
