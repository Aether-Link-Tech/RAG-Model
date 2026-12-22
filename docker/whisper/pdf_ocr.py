"""PDF detection and page-by-page OCR helper using PyMuPDF and ocr_pipeline."""
from __future__ import annotations

import time
from typing import Optional

import fitz
import numpy as np

import ocr_pipeline


def is_pdf(
    data: bytes,
    filename: Optional[str] = None,
    content_type: Optional[str] = None,
) -> bool:
    """Return True if the uploaded payload looks like a PDF document."""
    if data and data[:5] == b"%PDF-":
        return True
    if filename and filename.lower().endswith(".pdf"):
        return True
    if content_type and content_type.split(";")[0].strip().lower() == "application/pdf":
        return True
    return False


def ocr_pdf(
    data: bytes,
    lang: str = "eng",
    engine: str = "auto",
    fmt: str = "plain",
    dpi: int = 200,
    max_pages: int = 50,
) -> dict:
    """Render each page of a PDF to RGB and run the adaptive OCR pipeline."""
    started = time.monotonic()
    if not data:
        raise ValueError("Empty PDF payload")

    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise ValueError("Corrupt or unreadable PDF") from exc

    try:
        total_pages = len(doc)
        if total_pages == 0:
            raise ValueError("PDF has no pages")

        num_pages = min(total_pages, max_pages) if max_pages > 0 else total_pages
        render_fmt = "markdown" if fmt == "blocks" else fmt

        page_texts: list[str] = []
        engines: dict[str, int] = {}
        steps: list[str] = []
        seen_steps: set[str] = set()
        dropped_lines = 0
        weighted_q = 0.0
        total_weight = 0
        page_qualities: list[float] = []
        all_blocks: list[dict] = []

        for idx in range(num_pages):
            page = doc.load_page(idx)
            pix = page.get_pixmap(dpi=dpi, alpha=False)
            rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
            if rgb.shape[2] > 3:
                rgb = rgb[..., :3]

            res = ocr_pipeline.run(rgb, lang=lang, engine=engine)
            rendered = ocr_pipeline.render(res, render_fmt)
            if rendered:
                page_texts.append(rendered)

            for eng_name, count in res.engines.items():
                engines[eng_name] = engines.get(eng_name, 0) + count

            for step in res.steps:
                if step not in seen_steps:
                    seen_steps.add(step)
                    steps.append(step)

            dropped_lines += res.dropped_lines
            weight = len(res.blocks)
            if weight > 0:
                weighted_q += res.quality * weight
                total_weight += weight
            page_qualities.append(res.quality)

            if fmt == "blocks":
                for block in ocr_pipeline.to_blocks(res):
                    block["page"] = idx + 1
                    all_blocks.append(block)
    finally:
        doc.close()

    if total_weight > 0:
        quality = weighted_q / total_weight
    elif page_qualities:
        quality = sum(page_qualities) / len(page_qualities)
    else:
        quality = 0.0

    primary_engine = max(engines.items(), key=lambda kv: kv[1])[0] if engines else "none"

    output = {
        "text": "\n\n".join(page_texts),
        "primary_engine": primary_engine,
        "quality": quality,
        "engines": engines,
        "steps": steps,
        "dropped_lines": dropped_lines,
        "seconds": round(time.monotonic() - started, 3),
        "pages": num_pages,
    }
    if fmt == "blocks":
        output["blocks"] = all_blocks
    return output
