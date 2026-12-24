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
    Pillow

# Adaptive OCR pipeline: OSD data for orientation/script, fonts for the synthetic evaluation set,
# GL/GLib for RapidOCR's OpenCV build, RapidOCR (ONNX PaddleOCR models) as the fallback engine,
# PyMuPDF for PDF rendering, and rapidfuzz + pytest for evaluation and tests.
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr-osd \
    fonts-dejavu-core \
    fonts-liberation \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir rapidocr_onnxruntime==1.4.4 pymupdf==1.24.10 rapidfuzz pytest

COPY ocr_pipeline /app/ocr_pipeline
COPY pdf_ocr.py app.py ./

EXPOSE 9000

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9000"]
