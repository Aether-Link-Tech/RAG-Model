# Handwriting OCR spike image (AL-425 / FR-104). Benchmark only, never deployed.
#
# Same base and OCR stack as docker/whisper (Tesseract, RapidOCR 1.4.4 = PP-OCRv4), plus the
# candidates: RapidOCR 3.x with PP-OCRv5 models and TrOCR-small-handwritten as int8 ONNX.
# No PyTorch: every neural engine runs on ONNX Runtime.
#
#   docker build -t rag-ocr-spike:latest docker/whisper/spike
#   docker run --rm -v <data>:/data:ro -v <repo>/docker/whisper:/app/whisper:ro \
#       -v <out>:/out rag-ocr-spike:latest python -I /app/whisper/spike/bench_handwriting.py ...
FROM python:3.11-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    tesseract-ocr \
    tesseract-ocr-osd \
    libgl1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir \
    onnxruntime==1.32.0 \
    rapidocr_onnxruntime==1.4.4 \
    rapidocr==3.10.1 \
    tokenizers==0.21.1 \
    pytesseract \
    Pillow \
    numpy \
    pyarrow \
    rapidfuzz \
    psutil

# TrOCR-small-handwritten (MIT), int8 ONNX export by Xenova, pinned to one revision.
ARG TROCR_REV=02bea33ca09a70e2e2d91140a7e6e1a729606a5b
RUN mkdir -p /models/trocr-small && cd /models/trocr-small && \
    base=https://huggingface.co/Xenova/trocr-small-handwritten/resolve/${TROCR_REV} && \
    for f in onnx/encoder_model_quantized.onnx onnx/decoder_model_quantized.onnx \
             onnx/decoder_with_past_model_quantized.onnx tokenizer.json config.json \
             generation_config.json preprocessor_config.json; do \
        curl -fsSL --create-dirs -o "$f" "$base/$f"; \
    done

# Download the PP-OCRv5 models at build time so the benchmark never downloads during a run.
COPY warm_models.py /tmp/warm_models.py
RUN python -I /tmp/warm_models.py && rm /tmp/warm_models.py

ENV OMP_THREAD_LIMIT=1
WORKDIR /app
