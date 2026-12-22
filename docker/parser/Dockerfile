FROM python:3.12-slim

# Create dedicated unprivileged sandbox user and group (UID/GID 10001)
RUN groupadd -g 10001 sandboxgroup && \
    useradd -u 10001 -g sandboxgroup -s /sbin/nologin -M sandboxuser

# Tesseract OCR (+ Arabic, OSD) and minimal shared libs for headless OpenCV / ONNX Runtime
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        tesseract-ocr \
        tesseract-ocr-ara \
        tesseract-ocr-osd \
        libglib2.0-0 \
        libgomp1 && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Isolated parsing + adaptive OCR dependencies (no torch/transformers/Florence-2)
RUN pip install --no-cache-dir \
    PyPDF2==3.0.1 \
    python-docx==1.1.2 \
    pymupdf==1.24.10 \
    pytesseract==0.3.13 \
    pillow==13.0.0 \
    numpy==2.5.5 \
    rapidocr_onnxruntime==1.4.4 && \
    pip uninstall -y opencv-python && \
    pip install --no-cache-dir --no-deps --force-reinstall opencv-python-headless==4.10.0.84

COPY --from=ocr_pipeline . /app/ocr_pipeline
COPY runner.py /app/runner.py

RUN chown -R root:root /app && \
    chmod -R a+rX /app && \
    chmod 755 /app && \
    chmod 644 /app/runner.py

# Switch to unprivileged non-root user
USER 10001:10001

ENTRYPOINT ["python", "-u", "/app/runner.py"]

