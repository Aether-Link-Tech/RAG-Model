FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    git \
    tesseract-ocr \
    tesseract-ocr-ara \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch && \
    pip install --no-cache-dir \
    git+https://github.com/openai/whisper.git \
    fastapi \
    "uvicorn[standard]" \
    python-multipart \
    pytesseract \
    Pillow \
    easyocr

# Adaptive OCR pipeline: OSD data for orientation/script, fonts for the synthetic evaluation set,
# GL/GLib for RapidOCR's OpenCV build, RapidOCR (ONNX PaddleOCR models) as the fallback engine,
# rapidfuzz + pytest for evaluation and tests. (easyocr above is no longer used by the pipeline;
# it stays in the cached layer only to avoid re-downloading torch, and can be dropped later.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr-osd \
    fonts-dejavu-core \
    fonts-liberation \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir rapidocr_onnxruntime==1.4.4 rapidfuzz pytest

# Optional Florence-2 vision-language OCR engine (reuses CPU torch installed above).
RUN pip install --no-cache-dir "transformers>=4.40.0"

# Shared package from backend/app/services/ocr_pipeline (compose additional build context).
COPY --from=ocr_pipeline . /app/ocr_pipeline
COPY app.py ./

EXPOSE 9000

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9000"]
