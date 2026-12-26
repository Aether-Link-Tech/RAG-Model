"""OCR engine adapters. Every engine reads a greyscale region crop and returns Lines of Words
in page coordinates (crop offset added). New engines only need `name`, `available()` and
`read_region()`; the router picks them by recognition quality, never by document type."""
from __future__ import annotations

import importlib.util
import logging
import os
import shutil
import threading
from typing import Optional, Protocol

import cv2
import numpy as np

from ..types import Line, Word

logger = logging.getLogger("ocr.pipeline.engines")


class RegionEngine(Protocol):
    name: str

    def available(self) -> bool: ...

    def read_region(self, crop: np.ndarray, offset: tuple[int, int], lang: str, single_line: bool = False) -> list[Line]: ...


def group_into_lines(words: list[Word]) -> list[Line]:
    """Group words by vertical overlap, then sort left-to-right (engine-agnostic)."""
    lines: list[list[Word]] = []
    for w in sorted(words, key=lambda w: (w.cy, w.left)):
        placed = False
        for line in lines:
            ref_top = min(x.top for x in line)
            ref_bot = max(x.bottom for x in line)
            overlap = min(ref_bot, w.bottom) - max(ref_top, w.top)
            if overlap >= 0.5 * min(w.height, ref_bot - ref_top):
                line.append(w)
                placed = True
                break
        if not placed:
            lines.append([w])
    out = [Line(sorted(l, key=lambda w: w.left)) for l in lines]
    return sorted(out, key=lambda l: l.bbox[1])


# --------------------------------------------------------------------------- Tesseract
class TesseractEngine:
    name = "tesseract"

    def available(self) -> bool:
        return shutil.which("tesseract") is not None and importlib.util.find_spec("pytesseract") is not None

    @staticmethod
    def _data(img: np.ndarray, lang: str, psm: int) -> dict:
        import pytesseract

        return pytesseract.image_to_data(
            img, lang=lang, config=f"--oem 1 --psm {psm}", output_type=pytesseract.Output.DICT
        )

    @staticmethod
    def words(data: dict, offset: tuple[int, int] = (0, 0)) -> list[Word]:
        dx, dy = offset
        out = []
        for i, text in enumerate(data.get("text", [])):
            text = (text or "").strip()
            conf = float(data["conf"][i])
            if not text or conf < 0:
                continue
            out.append(
                Word(
                    text,
                    int(data["left"][i]) + dx,
                    int(data["top"][i]) + dy,
                    int(data["width"][i]),
                    int(data["height"][i]),
                    conf,
                    (data["block_num"][i], data["par_num"][i], data["line_num"][i]),
                )
            )
        return out

    def page_words(self, img: np.ndarray, lang: str, psm: int = 3) -> list[Word]:
        return self.words(self._data(img, lang, psm))

    def read_region(self, crop, offset, lang, single_line=False) -> list[Line]:
        words = self.words(self._data(crop, lang, 7 if single_line else 6), offset)
        by_key: dict[tuple, list[Word]] = {}
        for w in words:
            by_key.setdefault(w.key, []).append(w)
        lines = [Line(sorted(ws, key=lambda w: w.left)) for ws in by_key.values()]
        return sorted(lines, key=lambda l: l.bbox[1])


# --------------------------------------------------------------------------- RapidOCR
RAPID_VERSION = os.getenv("OCR_RAPID_VERSION", "PP-OCRv6")
RAPID_MODEL = os.getenv("OCR_RAPID_MODEL", "small")
RAPID_THREADS = int(os.getenv("OCR_RAPID_THREADS", "4"))


class RapidOCREngine:
    """PaddleOCR detection + recognition in ONNX via RapidOCR 3.x (Apache-2.0, CPU).

    Default PP-OCRv6 small: in the AL-425 spike it halved the character errors of PP-OCRv4 on
    handwritten pages at the same speed (docs/HANDWRITING_OCR_SPIKE.md). The models are baked
    into the image at build time, so nothing is downloaded at run time.
    """

    name = "rapidocr"

    def __init__(self) -> None:
        self._ocr = None
        self._lock = threading.Lock()
        self._failed = False

    def available(self) -> bool:
        return not self._failed and importlib.util.find_spec("rapidocr") is not None

    def _get(self):
        with self._lock:
            if self._ocr is None and not self._failed:
                try:
                    from rapidocr import LangDet, LangRec, ModelType, OCRVersion, RapidOCR

                    version, model = OCRVersion(RAPID_VERSION), ModelType(RAPID_MODEL)
                    self._ocr = RapidOCR(params={
                        "Global.log_level": "warning",
                        "EngineConfig.onnxruntime.intra_op_num_threads": RAPID_THREADS,
                        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
                        "Det.ocr_version": version, "Det.model_type": model, "Det.lang_type": LangDet.CH,
                        "Rec.ocr_version": version, "Rec.model_type": model, "Rec.lang_type": LangRec.CH,
                    })
                except Exception as exc:  # missing native libs, bad install, unknown model name
                    logger.warning("RapidOCR unavailable: %s", exc)
                    self._failed = True
            return self._ocr

    def warm(self) -> None:
        self._get()

    @staticmethod
    def _results(output) -> list:
        """RapidOCR 3.x output -> [(points, text, score), ...]."""
        boxes, txts, scores = getattr(output, "boxes", None), getattr(output, "txts", None), getattr(output, "scores", None)
        if boxes is None or txts is None:
            return []
        return list(zip(boxes, txts, scores if scores is not None else [1.0] * len(txts)))

    def read_region(self, crop, offset, lang, single_line=False) -> list[Line]:
        ocr = self._get()
        if ocr is None:
            return []
        dx, dy = offset
        words: list[Word] = []
        for points, text, score in self._results(ocr(cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR))):
            xs = [p[0] for p in points]
            ys = [p[1] for p in points]
            x0, y0 = int(min(xs)), int(min(ys))
            # RapidOCR returns phrase-level boxes; split into words with realistic inter-word gaps
            # so downstream geometric token merging does not glue separate words together.
            raw = str(text).strip()
            tokens = raw.split()
            if not tokens:
                continue
            width = max(1, int(max(xs)) - x0)
            height = max(1, int(max(ys)) - y0)
            char_w = width / max(1, len(raw))
            space_gap = max(2, int(round(char_w)))
            cursor = x0
            for t in tokens:
                tw = max(1, int(round(char_w * len(t))))
                words.append(Word(t, cursor + dx, y0 + dy, tw, height, float(score) * 100))
                cursor += tw + space_gap
        return group_into_lines(words)


_registry: dict[str, RegionEngine] = {}


def get_engine(name: str) -> Optional[RegionEngine]:
    if name not in _registry:
        factory = {"tesseract": TesseractEngine, "rapidocr": RapidOCREngine}.get(name)
        if factory is None:
            return None
        _registry[name] = factory()
    engine = _registry[name]
    return engine if engine.available() else None
