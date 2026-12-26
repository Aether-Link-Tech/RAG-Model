# OCR service (container `whisper`, kept under its old name so no compose or backend URL changes).
# Speech moved to docker/whisper-voice (AL-428), so since AL-426 this image has no speech model,
# no PyTorch, no ffmpeg: every neural engine runs on ONNX Runtime.
FROM python:3.11-slim

# Tesseract (+ Arabic, + OSD for orientation/script), fonts for the synthetic evaluation set,
# GL/GLib for OpenCV.
RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-ara \
    tesseract-ocr-osd \
    fonts-dejavu-core \
    fonts-liberation \
    libgl1 \
    libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# RapidOCR 3.x runs the PaddleOCR models (PP-OCRv6 small by default, AL-425 spike) on ONNX Runtime.
# PyMuPDF renders PDF pages; rapidfuzz + pytest for evaluation and tests.
RUN pip install --no-cache-dir \
    fastapi \
    "uvicorn[standard]" \
    python-multipart \
    pytesseract \
    Pillow \
    onnxruntime==1.32.0 \
    rapidocr==3.10.1 \
    pymupdf==1.24.10 \
    rapidfuzz \
    pytest

COPY ocr_pipeline /app/ocr_pipeline
COPY pdf_ocr.py app.py ./

# Download the RapidOCR models now, so the container never downloads anything at run time.
RUN python -I -c "import sys; sys.path.insert(0, '/app'); from ocr_pipeline.engines import RapidOCREngine; e = RapidOCREngine(); assert e._get() is not None, 'RapidOCR models failed to load'"

EXPOSE 9000

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9000"]
