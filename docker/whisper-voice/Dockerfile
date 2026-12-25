# whisper-voice: low-latency speech service for live voice and dictation.
#   STT: faster-whisper (CTranslate2, int8 on CPU), same /transcribe contract as docker/whisper
#   TTS: Kokoro-82M via kokoro-onnx (ONNX Runtime, CPU)
# Models are downloaded at build time, so the container needs no internet at runtime.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HUB_DISABLE_TELEMETRY=1

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

# --- Models (baked into the image) -----------------------------------------------------------
ARG WHISPER_MODEL=base
ARG KOKORO_RELEASE=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
ARG KOKORO_MODEL_FILE=kokoro-v1.0.int8.onnx

RUN mkdir -p /models/whisper /models/kokoro \
    && python -c "from faster_whisper import WhisperModel; WhisperModel('${WHISPER_MODEL}', device='cpu', compute_type='int8', download_root='/models/whisper')" \
    && curl -fsSL -o /models/kokoro/${KOKORO_MODEL_FILE} ${KOKORO_RELEASE}/${KOKORO_MODEL_FILE} \
    && curl -fsSL -o /models/kokoro/voices-v1.0.bin ${KOKORO_RELEASE}/voices-v1.0.bin

COPY app.py .

# Unprivileged runtime user; the model files stay root-owned and read-only.
# ("voice" is already a Debian system group, so the user gets its own name)
RUN useradd --uid 10002 --user-group --no-create-home --shell /usr/sbin/nologin ragvoice
USER 10002:10002

ENV WHISPER_MODEL=${WHISPER_MODEL} \
    WHISPER_MODEL_DIR=/models/whisper \
    KOKORO_MODEL_PATH=/models/kokoro/${KOKORO_MODEL_FILE} \
    KOKORO_VOICES_PATH=/models/kokoro/voices-v1.0.bin \
    HF_HUB_OFFLINE=1

EXPOSE 9000

HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
    CMD curl -fsS http://127.0.0.1:9000/health || exit 1

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9000"]
