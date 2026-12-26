"""Adaptive, layout-aware, multi-engine OCR pipeline.

    analyse -> conditional preprocessing -> page pass (Tesseract)
    -> handwriting check (low Tesseract confidence, no tables): whole page to RapidOCR, done
    -> layout (tables, XY-cut)
    -> region OCR (reuse page words when already reliable, otherwise re-read the region)
    -> quality score -> per-region fallback (RapidOCR) only when needed
    -> generic post-processing -> block classification -> OCRResult

Engines run once per region in the normal case; a fallback engine runs only for regions whose
combined quality score is below OCR_FALLBACK_QUALITY.
"""
from __future__ import annotations

import io
import logging
import os
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Union

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

os.environ.setdefault("OMP_THREAD_LIMIT", "1")  # Tesseract runs in parallel per region

from .analysis import analyze  # noqa: E402
from .engines import get_engine, group_into_lines  # noqa: E402
from .layout import _line_count, crop_box, plan_regions  # noqa: E402
from .preprocess import prepare  # noqa: E402
from .quality import lines_quality, looks_handwritten  # noqa: E402
from .structure import classify, drop_noise_lines, merge_close_tokens  # noqa: E402
from .types import Block, Line, OCRResult, Word, bbox_of  # noqa: E402

logger = logging.getLogger("ocr.pipeline")

FALLBACK_Q = float(os.getenv("OCR_FALLBACK_QUALITY", "0.70"))
FALLBACK_MARGIN = float(os.getenv("OCR_FALLBACK_MARGIN", "0.05"))
REUSE_CONF = float(os.getenv("OCR_REUSE_MIN_CONF", "80"))
WORKERS = int(os.getenv("OCR_WORKERS", "4"))
BUDGET = float(os.getenv("OCR_PIPELINE_BUDGET_SECONDS", "60"))
MAX_INPUT_SIDE = int(os.getenv("OCR_MAX_INPUT_SIDE", "4000"))
FALLBACK_ORDER = [e.strip() for e in os.getenv("OCR_FALLBACK_ENGINES", "rapidocr").split(",") if e.strip()]

ImageInput = Union[bytes, Image.Image, np.ndarray]


def available() -> bool:
    return get_engine("tesseract") is not None or get_engine("rapidocr") is not None


def load_rgb(image: ImageInput) -> np.ndarray:
    if isinstance(image, np.ndarray):
        arr = image
        if arr.ndim == 2:
            arr = np.stack([arr] * 3, axis=-1)
        return arr[..., :3].astype(np.uint8)
    if isinstance(image, (bytes, bytearray)):
        try:
            image = Image.open(io.BytesIO(image))
            image.load()
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
            raise ValueError("Corrupt or unsupported image") from exc
    image = ImageOps.exif_transpose(image).convert("RGB")
    image.thumbnail((MAX_INPUT_SIDE, MAX_INPUT_SIDE))
    return np.array(image)


def _lines_from_words(words: list[Word]) -> list[Line]:
    by_key: dict[tuple, list[Word]] = {}
    for w in words:
        by_key.setdefault(w.key, []).append(w)
    lines = [Line(sorted(ws, key=lambda w: w.left)) for ws in by_key.values()]
    return sorted(lines, key=lambda l: l.bbox[1])


def _read_table(table, gray, lang, tess) -> Block:
    rows: list[list[str]] = []
    for row in table.cells:
        cells = []
        for x0, y0, x1, y1 in row:
            inset = 3
            crop = gray[y0 + inset:max(y0 + inset + 1, y1 - inset), x0 + inset:max(x0 + inset + 1, x1 - inset)]
            if crop.size == 0 or crop.min() > 200:  # empty cell
                cells.append("")
                continue
            lines = tess.read_region(crop, (x0, y0), lang, single_line=(y1 - y0) < 60)
            cells.append(" ".join(l.text for l in lines).strip())
        if any(cells):
            rows.append(cells)
    return Block([], table.bbox, kind="table", engine="tesseract", quality=0.0, rows=rows)


def run(image: ImageInput, lang: str = "eng", engine: str = "auto") -> OCRResult:
    """engine: auto (Tesseract + quality-triggered fallback) | tesseract | rapidocr"""
    started = time.monotonic()
    deadline = started + BUDGET
    rgb = load_rgb(image)
    profile = analyze(rgb)
    if profile.contrast < 2.0:
        # Completely flat/blank image: skip preprocessing and OCR engines immediately.
        empty = OCRResult(blocks=[], lang=lang, scale=1.0, steps=["blank_skip"], profile=profile.as_dict())
        return _finish(empty, started)
    prep = prepare(rgb, profile)
    gray = prep.image
    result = OCRResult(blocks=[], lang=lang, scale=prep.scale, steps=list(prep.steps), profile=profile.as_dict())

    tess = get_engine("tesseract")
    forced = None if engine in ("auto", "tesseract") else get_engine(engine)
    if engine not in ("auto", "tesseract") and forced is None:
        raise ValueError(f"OCR engine '{engine}' is not available")
    if tess is None and forced is None:
        forced = get_engine("rapidocr")
        if forced is None:
            raise RuntimeError("No OCR engine available (install tesseract-ocr or rapidocr_onnxruntime)")

    if forced is not None:
        # Single engine on the whole page; layout still applied to its words.
        lines = forced.read_region(gray, (0, 0), lang)
        words = [w for l in lines for w in l.words]
        tables, groups, h = plan_regions(words, gray)
        blocks = []
        for g in groups:
            ls, dropped = drop_noise_lines([merge_close_tokens(l) for l in group_into_lines(g)])
            result.dropped_lines += dropped
            blocks.append(Block(ls, bbox_of(g), engine=forced.name, quality=lines_quality(ls)))
        result.blocks = [classify(b, h) for b in blocks if b.lines]
        result.engines = {forced.name: len(result.blocks)}
        return _finish(result, started)

    page_words = tess.page_words(gray, lang, psm=3)
    tables, groups, h = plan_regions(page_words, gray)

    if engine == "auto" and not tables:
        # Nothing readable for Tesseract (stylised/scene text), or a page it reads with low
        # confidence (handwriting): read the whole page with RapidOCR. Re-reading Tesseract's
        # regions does not help there, because its layout of handwriting is wrong too
        # (AL-425 spike: CER 0.73 region by region vs 0.41 whole page). Pages with tables keep
        # the normal path, which reads tables cell by cell.
        handwritten = bool(groups) and looks_handwritten([w.conf for w in page_words])
        if not groups or handwritten:
            rapid = get_engine("rapidocr")
            if rapid is not None:
                if handwritten:
                    result.steps.append("handwriting_route")
                return _finish_forced(result, rapid, gray, lang, started)

    def process(group: list[Word]) -> tuple[Block, int]:
        bbox = crop_box(group, h, gray.shape)
        x0, y0, x1, y1 = bbox
        crop = gray[y0:y1, x0:x1]
        keys = {w.key[:1] for w in group}
        reuse = len(keys) == 1 and all(w.conf >= REUSE_CONF for w in group)
        if reuse:
            lines = _lines_from_words(group)
        else:
            lines = tess.read_region(crop, (x0, y0), lang, single_line=_line_count(group, h) == 1)
        quality, used = lines_quality(lines), "tesseract"
        if engine == "auto" and quality < FALLBACK_Q:
            for name in FALLBACK_ORDER:
                if time.monotonic() >= deadline:
                    break
                alt_engine = get_engine(name)
                if alt_engine is None:
                    continue
                try:
                    alt = alt_engine.read_region(crop, (x0, y0), lang)
                except Exception as exc:  # one region failing never sinks the page
                    logger.warning("fallback %s failed on a region: %s", name, exc)
                    continue
                alt_q = lines_quality(alt)
                if alt and alt_q > quality + FALLBACK_MARGIN:
                    lines, quality, used = alt, alt_q, name
                if quality >= FALLBACK_Q:
                    break
        lines = [merge_close_tokens(l) for l in lines]
        lines, dropped = drop_noise_lines(lines)
        return Block(lines, bbox, engine=used, quality=lines_quality(lines) if lines else 0.0), dropped

    with ThreadPoolExecutor(max_workers=max(1, WORKERS)) as pool:
        outputs = list(pool.map(process, groups))
        table_blocks = list(pool.map(lambda t: _read_table(t, gray, lang, tess), tables))

    blocks = []
    for block, dropped in outputs:
        result.dropped_lines += dropped
        if block.lines:
            blocks.append(classify(block, h))
    for tb in table_blocks:  # place tables in reading order by their top edge
        if not tb.rows:
            continue
        cells = [c for r in tb.rows for c in r if c]
        tb.quality = lines_quality([Line([Word(t, 0, 0, 1, 1, -1) for c in cells for t in c.split()])])
        idx = next((i for i, b in enumerate(blocks) if b.bbox[1] > tb.bbox[1]), len(blocks))
        blocks.insert(idx, tb)

    result.blocks = blocks
    for b in blocks:
        result.engines[b.engine] = result.engines.get(b.engine, 0) + 1
    return _finish(result, started)


def _finish_forced(result: OCRResult, eng, gray, lang, started) -> OCRResult:
    lines = eng.read_region(gray, (0, 0), lang)
    words = [w for l in lines for w in l.words]
    _, groups, h = plan_regions(words, gray)
    for g in groups:
        ls, dropped = drop_noise_lines([merge_close_tokens(l) for l in group_into_lines(g)])
        result.dropped_lines += dropped
        if ls:
            result.blocks.append(classify(Block(ls, bbox_of(g), engine=eng.name, quality=lines_quality(ls)), h))
    result.engines = {eng.name: len(result.blocks)}
    return _finish(result, started)


def _finish(result: OCRResult, started: float) -> OCRResult:
    weights = []
    for b in result.blocks:
        n = sum(len(l.words) for l in b.lines) or sum(len(c.split()) for r in b.rows for c in r) or 1
        weights.append((b.quality, n))
    total = sum(n for _, n in weights)
    result.quality = sum(q * n for q, n in weights) / total if total else 0.0
    result.seconds = round(time.monotonic() - started, 3)
    return result
