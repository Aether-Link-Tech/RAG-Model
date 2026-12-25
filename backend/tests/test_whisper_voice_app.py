"""Contract tests for docker/whisper-voice/app.py (live voice + dictation service).

The real models (faster-whisper, Kokoro) are replaced with fakes, so no Docker or model files are needed.
"""
from __future__ import annotations

import importlib.util
import io
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

_APP_PATH = Path(__file__).resolve().parents[2] / "docker" / "whisper-voice" / "app.py"


@pytest.fixture()
def voice_app():
    spec = importlib.util.spec_from_file_location("whisper_voice_test_app", _APP_PATH)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeSTT:
    def __init__(self):
        self.calls: list[dict] = []

    def transcribe(self, path, **opts):
        self.calls.append({"path": path, "opts": opts})
        segments = iter(
            [SimpleNamespace(start=0.0, end=1.2, text=" hello "), SimpleNamespace(start=1.2, end=2.0, text="world ")]
        )
        return segments, SimpleNamespace(language=opts.get("language") or "en")


class FakeTTS:
    def __init__(self):
        self.calls: list[dict] = []

    def create(self, text, *, voice, speed, lang):
        self.calls.append({"text": text, "voice": voice, "speed": speed, "lang": lang})
        return np.zeros(2400, dtype=np.float32), 24000


def test_transcribe_contract_matches_old_whisper_service(voice_app):
    stt = FakeSTT()
    voice_app.stt_model = stt
    client = TestClient(voice_app.app)

    resp = client.post(
        "/transcribe",
        files={"file": ("clip.webm", b"fake-audio", "audio/webm")},
        data={"language": "en", "task": "transcribe"},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["text"] == "hello world"
    assert body["language"] == "en"
    assert body["segments"] == [
        {"start": 0.0, "end": 1.2, "text": "hello"},
        {"start": 1.2, "end": 2.0, "text": "world"},
    ]
    opts = stt.calls[0]["opts"]
    assert opts["language"] == "en" and opts["task"] == "transcribe"
    assert opts["vad_filter"] is True
    assert stt.calls[0]["path"].endswith(".webm")


def test_transcribe_autodetect_passes_no_language(voice_app):
    stt = FakeSTT()
    voice_app.stt_model = stt
    resp = TestClient(voice_app.app).post("/transcribe", files={"file": ("a.wav", b"x", "audio/wav")})
    assert resp.status_code == 200
    assert stt.calls[0]["opts"]["language"] is None


def test_transcribe_while_loading_returns_503(voice_app):
    voice_app.stt_model = None
    resp = TestClient(voice_app.app).post("/transcribe", files={"file": ("a.wav", b"x", "audio/wav")})
    assert resp.status_code == 503


def test_transcribe_rejects_empty_and_bad_task(voice_app):
    voice_app.stt_model = FakeSTT()
    client = TestClient(voice_app.app)
    assert client.post("/transcribe", files={"file": ("a.wav", b"", "audio/wav")}).status_code == 400
    bad = client.post("/transcribe", files={"file": ("a.wav", b"x", "audio/wav")}, data={"task": "rm -rf"})
    assert bad.status_code == 400


def test_transcribe_decoder_failure_hides_internal_error(voice_app):
    class Broken:
        def transcribe(self, *_a, **_k):
            raise RuntimeError("av.error.InvalidDataError: /tmp/secret path")

    voice_app.stt_model = Broken()
    resp = TestClient(voice_app.app).post("/transcribe", files={"file": ("a.wav", b"x", "audio/wav")})
    assert resp.status_code == 422
    assert "secret" not in resp.text and "av.error" not in resp.text


def test_synthesize_returns_wav_and_strips_markdown_and_citations(voice_app):
    tts = FakeTTS()
    voice_app.tts_model = tts
    resp = TestClient(voice_app.app).post(
        "/synthesize", json={"text": "**Refunds** take 14 days [1]. See [the policy](http://x)."}
    )

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(resp.content)) as w:
        assert w.getframerate() == 24000 and w.getsampwidth() == 2
    assert tts.calls[0]["text"] == "Refunds take 14 days . See the policy."
    assert tts.calls[0]["voice"] == voice_app.TTS_DEFAULT_VOICE


@pytest.mark.parametrize(
    "payload,status",
    [
        ({"text": "**"}, 400),
        ({"text": "a" * 5000}, 413),
        ({"text": "hi", "speed": 9}, 422),
        ({"text": "hi", "lang": "../etc"}, 422),
    ],
)
def test_synthesize_rejects_bad_input(voice_app, payload, status):
    voice_app.tts_model = FakeTTS()
    assert TestClient(voice_app.app).post("/synthesize", json=payload).status_code == status


def test_synthesize_while_loading_returns_503(voice_app):
    voice_app.tts_model = None
    assert TestClient(voice_app.app).post("/synthesize", json={"text": "hi"}).status_code == 503


def test_health_reports_each_model(voice_app):
    voice_app.stt_model = FakeSTT()
    voice_app.tts_model = None
    body = TestClient(voice_app.app).get("/health").json()
    assert body["status"] == "loading"
    assert body["stt"]["ready"] is True and body["tts"]["ready"] is False
