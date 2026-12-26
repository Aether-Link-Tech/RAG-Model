"""OCR service (the `whisper` container): adaptive, layout-aware OCR for images and PDFs.

GET  /health        -> which OCR engines are ready
GET  /ocr/engines   -> available engines and modes
POST /ocr           -> text, blocks, engines used, quality

Speech moved to the `whisper-voice` container (AL-428); this service no longer has a speech model
(AL-426), so it needs no PyTorch. Only the backend and worker call it.
"""
import os

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool

import ocr_pipeline
import pdf_ocr
from ocr_pipeline.engines import get_engine

app = FastAPI(
    title="OCR service",
    description="Adaptive multi-engine OCR (Tesseract + RapidOCR PP-OCRv6) for images and PDFs",
    version="2.0.0",
)

ENGINE_NAMES = ["tesseract", "rapidocr"]


@app.on_event("startup")
def warm_engines() -> None:
    """Load the RapidOCR models once at startup, so the first page does not pay the load time."""
    engine = get_engine("rapidocr")
    if engine is not None and hasattr(engine, "warm"):
        engine.warm()


@app.get("/health")
def health() -> dict:
    available = [name for name in ENGINE_NAMES if get_engine(name) is not None]
    return {"status": "ok" if available else "degraded", "engines": available}


ENGINES = {"auto", "tesseract", "rapidocr"}
FORMATS = {"plain", "markdown", "lines", "blocks"}
DEFAULT_MIN_CHARS = int(os.getenv("OCR_MIN_TEXT_CHARS", os.getenv("IMAGE_MIN_TEXT_CHARS", "20")))


@app.get("/ocr/engines")
def list_ocr_engines() -> dict:
    """List all registered OCR engines and their availability in this container."""
    available = [name for name in ENGINE_NAMES if get_engine(name) is not None]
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

    - engine: auto (Tesseract + quality-triggered fallback; handwritten pages go to RapidOCR
      directly), tesseract, rapidocr.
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
