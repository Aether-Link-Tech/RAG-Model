"""whisper-voice: internal speech service for live voice and dictation.

GET  /health       -> readiness of both models
POST /transcribe   -> {"text", "language", "segments", "seconds"}   (same contract as docker/whisper)
POST /synthesize   -> audio/wav (16-bit PCM) of the given text

Only the backend calls this service; it does its own auth, size and format checks first.
"""
import io
import os
import re
import tempfile
import threading
import time
import wave
from typing import Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, Field

WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")
WHISPER_MODEL_DIR = os.getenv("WHISPER_MODEL_DIR", "/models/whisper")
WHISPER_COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")
WHISPER_BEAM_SIZE = int(os.getenv("WHISPER_BEAM_SIZE", "1"))
STT_THREADS = int(os.getenv("STT_THREADS", "6"))

KOKORO_MODEL_PATH = os.getenv("KOKORO_MODEL_PATH", "/models/kokoro/kokoro-v1.0.int8.onnx")
KOKORO_VOICES_PATH = os.getenv("KOKORO_VOICES_PATH", "/models/kokoro/voices-v1.0.bin")
TTS_THREADS = int(os.getenv("TTS_THREADS", "6"))
TTS_DEFAULT_VOICE = os.getenv("TTS_VOICE", "af_heart")
TTS_MAX_CHARS = int(os.getenv("TTS_MAX_CHARS", "600"))

MAX_AUDIO_BYTES = int(os.getenv("MAX_AUDIO_BYTES", str(10 * 1024 * 1024)))

app = FastAPI(title="whisper-voice", version="1.0.0")

stt_model = None
tts_model = None
_stt_lock = threading.Lock()   # one transcription at a time (CTranslate2 already uses STT_THREADS)
_tts_lock = threading.Lock()   # one synthesis at a time


def _load_stt():
    from faster_whisper import WhisperModel

    return WhisperModel(
        WHISPER_MODEL,
        device="cpu",
        compute_type=WHISPER_COMPUTE_TYPE,
        cpu_threads=STT_THREADS,
        download_root=WHISPER_MODEL_DIR,
        local_files_only=True,
    )


def _load_tts():
    import onnxruntime as ort
    from kokoro_onnx import Kokoro

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = TTS_THREADS
    opts.inter_op_num_threads = 1
    session = ort.InferenceSession(
        KOKORO_MODEL_PATH, sess_options=opts, providers=["CPUExecutionProvider"]
    )
    return Kokoro.from_session(session, KOKORO_VOICES_PATH)


@app.on_event("startup")
def load_models() -> None:
    global stt_model, tts_model
    stt_model = _load_stt()
    tts_model = _load_tts()
    # Warm-up: the first call of each model is slow (graph setup); pay it now, not on the first user.
    try:
        _synthesize_wav("Ready.", TTS_DEFAULT_VOICE, 1.0, "en-us")
    except Exception:  # pragma: no cover - warm-up is best effort
        pass


@app.get("/health")
def health() -> dict:
    ready = stt_model is not None and tts_model is not None
    return {
        "status": "ok" if ready else "loading",
        "stt": {"model": WHISPER_MODEL, "ready": stt_model is not None},
        "tts": {"model": os.path.basename(KOKORO_MODEL_PATH), "ready": tts_model is not None},
    }


# ---------------------------------------------------------------- speech to text

def _run_transcribe(audio_path: str, language: Optional[str], task: str) -> dict:
    start = time.perf_counter()
    acquired = _stt_lock.acquire(timeout=10.0)
    if not acquired:
        raise HTTPException(status_code=503, detail="Transcription service is busy; please try again")
    try:
        segments, info = stt_model.transcribe(
            audio_path,
            language=language,
            task=task,
            beam_size=WHISPER_BEAM_SIZE,
            vad_filter=True,                      # drops silence, which stops "Thank you." hallucinations
            condition_on_previous_text=False,
        )
        items = [
            {"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
            for s in segments                     # the generator does the decoding work here
        ]
    finally:
        _stt_lock.release()
    return {
        "text": " ".join(item["text"] for item in items).strip(),
        "language": info.language,
        "segments": items,
        "seconds": round(time.perf_counter() - start, 3),
    }


@app.post("/transcribe")
async def transcribe(
    file: UploadFile = File(...),
    language: Optional[str] = Form(default=None),
    task: str = Form(default="transcribe"),
) -> dict:
    if stt_model is None:
        raise HTTPException(status_code=503, detail="Model is still loading")
    if task not in {"transcribe", "translate"}:
        raise HTTPException(status_code=400, detail="task must be 'transcribe' or 'translate'")

    data = await file.read(MAX_AUDIO_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="Audio file is empty")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio file is too large")

    suffix = os.path.splitext(os.path.basename(file.filename or ""))[1][:8] or ".wav"
    tmp_path: Optional[str] = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            tmp_path = tmp.name
            tmp.write(data)
        return await run_in_threadpool(_run_transcribe, tmp_path, language or None, task)
    except HTTPException:
        raise
    except OSError:
        raise HTTPException(status_code=507, detail="Temporary storage is full; please try again")
    except Exception:
        raise HTTPException(status_code=422, detail="Could not decode or transcribe the audio")
    finally:
        if tmp_path is not None:
            try:
                os.remove(tmp_path)
            except OSError:
                pass


# ---------------------------------------------------------------- text to speech

_MARKDOWN = re.compile(r"[*_`#>|~]+")
_CITATION = re.compile(r"\[(?:\d+(?:\s*[,\-]\s*\d+)*)\]")
_LINK = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_SPACES = re.compile(r"\s+")


def clean_for_speech(text: str) -> str:
    """Remove markdown, links and [1]-style citations so the voice does not read symbols aloud."""
    text = _LINK.sub(r"\1", text)
    text = _CITATION.sub("", text)
    text = _MARKDOWN.sub(" ", text)
    return _SPACES.sub(" ", text).strip()


class SynthesizeRequest(BaseModel):
    text: str = Field(min_length=1)
    voice: Optional[str] = None
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    lang: str = Field(default="en-us", pattern=r"^[a-z]{2}(-[a-z]{2})?$")


def _synthesize_wav(text: str, voice: str, speed: float, lang: str) -> bytes:
    import numpy as np

    with _tts_lock:
        samples, sample_rate = tts_model.create(text, voice=voice, speed=speed, lang=lang)
    pcm = (np.clip(np.asarray(samples, dtype=np.float32), -1.0, 1.0) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


@app.post("/synthesize")
async def synthesize(req: SynthesizeRequest) -> Response:
    if tts_model is None:
        raise HTTPException(status_code=503, detail="Model is still loading")
    text = clean_for_speech(req.text)
    if not text:
        raise HTTPException(status_code=400, detail="Nothing to say")
    if len(text) > TTS_MAX_CHARS:
        raise HTTPException(status_code=413, detail=f"Text is longer than {TTS_MAX_CHARS} characters")

    start = time.perf_counter()
    try:
        wav = await run_in_threadpool(
            _synthesize_wav, text, req.voice or TTS_DEFAULT_VOICE, req.speed, req.lang
        )
    except Exception:
        raise HTTPException(status_code=422, detail="Could not synthesize this text")
    return Response(
        content=wav,
        media_type="audio/wav",
        headers={"X-Synthesis-Seconds": f"{time.perf_counter() - start:.3f}"},
    )
