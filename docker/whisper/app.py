import io
import os
import tempfile
import threading
from typing import Optional

import whisper
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

import ocr_pipeline
import pdf_ocr

WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")

app = FastAPI(
    title="OpenAI Whisper ASR Service",
    description="Speech-to-text API powered by openai/whisper",
    version="1.0.0",
)

model = None
_transcribe_lock = threading.Lock()


def _run_transcribe(audio_path: str, options: dict) -> dict:
    with _transcribe_lock:
        return model.transcribe(audio_path, **options)


@app.on_event("startup")
def load_model() -> None:
    global model
    model = whisper.load_model(WHISPER_MODEL)


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok" if model is not None else "loading",
        "model": WHISPER_MODEL,
    }


@app.post("/transcribe")
async def transcribe(
    file: UploadFile = File(...),
    language: Optional[str] = Form(default=None),
    task: str = Form(default="transcribe"),
) -> dict:
    if model is None:
        raise HTTPException(status_code=503, detail="Model is still loading")
    if task not in {"transcribe", "translate"}:
        raise HTTPException(status_code=400, detail="task must be 'transcribe' or 'translate'")

    suffix = os.path.splitext(file.filename or "audio.wav")[1] or ".wav"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(await file.read())
        tmp_path = tmp.name

    try:
        options = {"task": task}
        if language:
            options["language"] = language
        result = await run_in_threadpool(_run_transcribe, tmp_path, options)
        return {
            "text": result.get("text", "").strip(),
            "language": result.get("language"),
            "segments": result.get("segments", []),
        }
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)


ENGINES = {"auto", "tesseract", "rapidocr"}
FORMATS = {"plain", "markdown", "lines", "blocks"}
DEFAULT_MIN_CHARS = int(os.getenv("OCR_MIN_TEXT_CHARS", os.getenv("IMAGE_MIN_TEXT_CHARS", "20")))


@app.get("/ocr/engines")
def list_ocr_engines() -> dict:
    """List all registered OCR engines and their availability in this container."""
    from ocr_pipeline.engines import get_engine

    names = ["tesseract", "rapidocr"]
    available = [name for name in names if get_engine(name) is not None]
    return {
        "available": available,
        "modes": ["auto", *available],
    }


def _readable_chars(text: str) -> int:
    return sum(ch.isalnum() for ch in text)


@app.post("/ocr")
async def ocr_image(
    file: UploadFile = File(...),
    lang: str = Form(default="eng"),
    engine: str = Form(default="auto"),
    format: str = Form(default="plain"),
    min_chars: int = Form(default=DEFAULT_MIN_CHARS),
) -> dict:
    """Adaptive, layout-aware OCR for images and PDFs.

    - engine: auto (Tesseract + quality-triggered fallback), tesseract, rapidocr.
    - format: plain (lines joined with ' - ', default), markdown, lines, blocks.
    - min_chars: minimum alphanumeric characters required (default 20); 0 skips the 422 check.
    """
    if engine not in ENGINES:
        raise HTTPException(status_code=400, detail=f"engine must be one of {sorted(ENGINES)}")
    if format not in FORMATS:
        raise HTTPException(status_code=400, detail=f"format must be one of {sorted(FORMATS)}")
    if min_chars < 0:
        raise HTTPException(status_code=400, detail="min_chars must be >= 0")

    contents = await file.read()
    if pdf_ocr.is_pdf(contents, file.filename, file.content_type):
        try:
            pdf_result = await run_in_threadpool(
                pdf_ocr.ocr_pdf, contents, lang, engine, format
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"OCR failed: {type(exc).__name__}: {exc}")

        rendered = pdf_result["text"]
        readable = _readable_chars(rendered)
        if readable < min_chars:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Not enough readable text found in document "
                    f"(found {readable} characters; minimum {min_chars} required)."
                ),
            )

        response = {
            "text": rendered,
            "lang": lang,
            "engine": pdf_result["primary_engine"],
            "confidence": round(pdf_result["quality"] * 100, 2),
            "format": format,
            "engines": pdf_result["engines"],
            "preprocessing": pdf_result["steps"],
            "dropped_noise_lines": pdf_result["dropped_lines"],
            "seconds": pdf_result["seconds"],
            "pages": pdf_result["pages"],
        }
        if format == "blocks":
            response["blocks"] = pdf_result.get("blocks", [])
        return response

    try:
        result = await run_in_threadpool(ocr_pipeline.run, contents, lang, engine)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"OCR failed: {type(exc).__name__}: {exc}")

    rendered = ocr_pipeline.render(result, "markdown" if format == "blocks" else format)
    readable = _readable_chars(rendered)
    if readable < min_chars:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Not enough readable text found in image "
                f"(found {readable} characters; minimum {min_chars} required)."
            ),
        )

    response = {
        "text": rendered,
        "lang": lang,
        "engine": result.primary_engine,
        "confidence": round(result.quality * 100, 2),
        "format": format,
        "engines": result.engines,
        "preprocessing": result.steps,
        "dropped_noise_lines": result.dropped_lines,
        "seconds": result.seconds,
    }
    if format == "blocks":
        response["blocks"] = ocr_pipeline.to_blocks(result)
        response["image_profile"] = result.profile
    return response
