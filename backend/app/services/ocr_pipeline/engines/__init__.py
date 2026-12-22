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
class RapidOCREngine:
    """PaddleOCR detection+recognition models in ONNX (Apache-2.0, ~15 MB, CPU)."""

    name = "rapidocr"

    def __init__(self) -> None:
        self._ocr = None
        self._lock = threading.Lock()
        self._failed = False

    def available(self) -> bool:
        return not self._failed and importlib.util.find_spec("rapidocr_onnxruntime") is not None

    def _get(self):
        with self._lock:
            if self._ocr is None and not self._failed:
                try:
                    from rapidocr_onnxruntime import RapidOCR

                    self._ocr = RapidOCR()
                except Exception as exc:  # missing native libs, bad install
                    logger.warning("RapidOCR unavailable: %s", exc)
                    self._failed = True
            return self._ocr

    def read_region(self, crop, offset, lang, single_line=False) -> list[Line]:
        ocr = self._get()
        if ocr is None:
            return []
        dx, dy = offset
        boxes, _ = ocr(cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR))
        words: list[Word] = []
        for points, text, score in boxes or []:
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


# --------------------------------------------------------------------------- Florence-2
class FlorenceEngine:
    """Optional vision-language OCR for stylised/cursive regions (needs transformers + torch)."""

    name = "florence-2"
    repo = os.getenv("OCR_FLORENCE_REPO", "florence-community/Florence-2-base")

    def __init__(self) -> None:
        self._model = None
        self._processor = None
        self._failed = False
        self._lock = threading.Lock()

    def available(self) -> bool:
        if self._failed or os.getenv("OCR_FLORENCE_ENABLED", "True").lower() not in ("true", "1"):
            return False
        return importlib.util.find_spec("transformers") is not None and importlib.util.find_spec("torch") is not None

    def _get(self):
        with self._lock:
            if self._model is None and not self._failed:
                try:
                    import torch
                    from transformers import AutoProcessor, Florence2ForConditionalGeneration

                    self._processor = AutoProcessor.from_pretrained(self.repo)
                    self._model = Florence2ForConditionalGeneration.from_pretrained(self.repo, dtype=torch.float32).eval()
                except Exception as exc:
                    logger.warning("Florence-2 unavailable: %s", exc)
                    self._failed = True
            return self._model

    def read_region(self, crop, offset, lang, single_line=False) -> list[Line]:
        model = self._get()
        if model is None:
            return []
        import torch
        from PIL import Image

        image = Image.fromarray(crop).convert("RGB")
        inputs = self._processor(text=["<OCR>"], images=[image], return_tensors="pt")
        with torch.inference_mode():
            out = model.generate(**inputs, max_new_tokens=256, num_beams=1, do_sample=False,
                                 output_scores=True, return_dict_in_generate=True)
        text = self._processor.batch_decode(out.sequences, skip_special_tokens=True)[0].strip()
        scores = model.compute_transition_scores(out.sequences, out.scores, normalize_logits=True)
        conf = float(torch.exp(scores[0]).mean()) * 100 if scores.numel() else 0.0
        if not text:
            return []
        dx, dy = offset
        h, w = crop.shape[:2]
        tokens = text.split()
        step = max(1, w // max(1, len(tokens)))
        words = [Word(t, dx + i * step, dy, step, h, conf) for i, t in enumerate(tokens)]
        return [Line(words)]


_registry: dict[str, RegionEngine] = {}


def get_engine(name: str) -> Optional[RegionEngine]:
    if name not in _registry:
        factory = {"tesseract": TesseractEngine, "rapidocr": RapidOCREngine, "florence-2": FlorenceEngine}.get(name)
        if factory is None:
            return None
        _registry[name] = factory()
    engine = _registry[name]
    return engine if engine.available() else None
