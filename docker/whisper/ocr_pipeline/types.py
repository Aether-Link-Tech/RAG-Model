"""Data model shared by every stage of the adaptive OCR pipeline.

Coordinates are always in the *prepared* image space while the pipeline runs and are mapped
back to the original image (divided by the upscale factor) only when the result is exported.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional


@dataclass
class Word:
    text: str
    left: int
    top: int
    width: int
    height: int
    conf: float  # 0..100, engine-reported
    key: tuple = ()  # engine grouping key, e.g. Tesseract (block, par, line)

    @property
    def right(self) -> int:
        return self.left + self.width

    @property
    def bottom(self) -> int:
        return self.top + self.height

    @property
    def cy(self) -> float:
        return self.top + self.height / 2


@dataclass
class Line:
    words: list[Word]

    @property
    def text(self) -> str:
        return " ".join(w.text for w in self.words if w.text)

    @property
    def bbox(self) -> tuple[int, int, int, int]:
        return bbox_of(self.words)

    @property
    def height(self) -> float:
        hs = sorted(w.height for w in self.words) or [0]
        return float(hs[len(hs) // 2])


@dataclass
class Block:
    lines: list[Line]
    bbox: tuple[int, int, int, int]
    kind: str = "paragraph"  # heading | paragraph | list | table
    engine: str = "tesseract"
    quality: float = 0.0
    items: list[str] = field(default_factory=list)  # list items (kind == "list")
    ordered: bool = False
    rows: list[list[str]] = field(default_factory=list)  # table rows (kind == "table")

    def as_dict(self, scale: float = 1.0) -> dict:
        x0, y0, x1, y1 = self.bbox
        out = {
            "type": self.kind,
            "text": block_text(self),
            "bbox": [round(x0 / scale), round(y0 / scale), round(x1 / scale), round(y1 / scale)],
            "engine": self.engine,
            "quality": round(self.quality, 3),
        }
        if self.kind == "list":
            out["items"] = list(self.items)
            out["ordered"] = self.ordered
        if self.kind == "table":
            out["rows"] = [list(r) for r in self.rows]
        return out


@dataclass
class OCRResult:
    blocks: list[Block]
    lang: str
    scale: float = 1.0
    steps: list[str] = field(default_factory=list)
    profile: dict = field(default_factory=dict)
    engines: dict = field(default_factory=dict)  # engine name -> number of blocks
    quality: float = 0.0  # 0..1, combined score (not raw engine confidence)
    dropped_lines: int = 0
    seconds: float = 0.0
    error: Optional[str] = None

    @property
    def primary_engine(self) -> str:
        if not self.engines:
            return "none"
        return max(self.engines.items(), key=lambda kv: kv[1])[0]


def bbox_of(words) -> tuple[int, int, int, int]:
    if not words:
        return (0, 0, 0, 0)
    return (
        min(w.left for w in words),
        min(w.top for w in words),
        max(w.right for w in words),
        max(w.bottom for w in words),
    )


def block_text(block: Block) -> str:
    if block.kind == "list":
        return "\n".join(block.items)
    if block.kind == "table":
        return "\n".join(" | ".join(r) for r in block.rows)
    return "\n".join(l.text for l in block.lines if l.text)
