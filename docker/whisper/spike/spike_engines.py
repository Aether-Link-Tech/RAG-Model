"""Region engines for the spike's router prototype: plug PP-OCRv5 and TrOCR into the existing
quality-gated fallback of ocr_pipeline (same `read_region` contract as engines/__init__.py)."""
from __future__ import annotations

import cv2
import numpy as np
from PIL import Image

from ocr_pipeline.engines import group_into_lines
from ocr_pipeline.types import Line, Word


def _words_from_phrase(text: str, box, score: float, dx: int, dy: int) -> list[Word]:
    """Split one detected phrase box into words with realistic gaps (as the RapidOCR adapter does)."""
    x0, y0, x1, y1 = (int(v) for v in box)
    raw = text.strip()
    tokens = raw.split()
    if not tokens:
        return []
    width, height = max(1, x1 - x0), max(1, y1 - y0)
    char_w = width / max(1, len(raw))
    gap = max(2, int(round(char_w)))
    cursor, words = x0, []
    for t in tokens:
        tw = max(1, int(round(char_w * len(t))))
        words.append(Word(t, cursor + dx, y0 + dy, tw, height, float(score)))
        cursor += tw + gap
    return words


def _box(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return min(xs), min(ys), max(xs), max(ys)


class RapidRegionEngine:
    """RapidOCR 3.x (PP-OCRv5 / v6) behind the same contract as today's RapidOCR (PP-OCRv4) adapter."""

    name = "rapidocr"

    def __init__(self, rapid) -> None:
        self.rapid = rapid

    def available(self) -> bool:
        return True

    def read_region(self, crop, offset, lang, single_line=False) -> list[Line]:
        dx, dy = offset
        out = self.rapid(cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR))
        if out.boxes is None or out.txts is None:
            return []
        words: list[Word] = []
        for pts, text, sc in zip(out.boxes, out.txts, out.scores):
            words += _words_from_phrase(text, _box(pts), float(sc) * 100, dx, dy)
        return group_into_lines(words)


class TrOCRRegionEngine:
    """PP-OCRv5 detection finds the text lines in the region; TrOCR-small reads each line."""

    name = "trocr"

    def __init__(self, rapid_det) -> None:
        from trocr_onnx import TrOCR

        self.det = rapid_det
        self.model = TrOCR()

    def available(self) -> bool:
        return True

    def read_region(self, crop, offset, lang, single_line=False) -> list[Line]:
        dx, dy = offset
        bgr = cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR)
        out = self.det(bgr, use_det=True, use_cls=False, use_rec=False)
        if out.boxes is None:
            return []
        img = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
        boxes = [_box(p) for p in out.boxes]
        crops = [img.crop((max(0, int(x0) - 4), max(0, int(y0) - 4), min(img.width, int(x1) + 4), min(img.height, int(y1) + 4)))
                 for x0, y0, x1, y1 in boxes]
        words: list[Word] = []
        for bx, (text, conf) in zip(boxes, self.model.read_lines(crops)):
            words += _words_from_phrase(text, bx, conf, dx, dy)
        return group_into_lines(words)
