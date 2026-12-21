"""Generic post-processing and block classification.

Rules use geometry (box gaps, heights, left alignment) and character classes only. They never
contain expected words, names, dates or document-specific phrases, and they never invent text:
they merge, relabel or drop what the engine produced.
"""
from __future__ import annotations

import os
import re

from .quality import lines_quality
from .types import Block, Line, Word

MERGE_GAP = float(os.getenv("OCR_MERGE_GAP", "0.12"))  # x token height
NOISE_LINE_Q = float(os.getenv("OCR_NOISE_LINE_QUALITY", "0.45"))
HEADING_RATIO = float(os.getenv("OCR_HEADING_HEIGHT_RATIO", "1.25"))

# Glyphs that bullets are rendered as, plus what OCR engines commonly misread bullets as.
_BULLET_GLYPHS = set("•·●○◦▪■□►▸‣⁃∙*-–—«»¢©®°eoO")
_NUMBER_MARKER = re.compile(r"^(?:\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxlcIVXLC]{1,6}[.)])$")
_TERMINAL = (".", ",", ";", "!", "?", ":")


# ---------------------------------------------------------------- token / line level
def merge_close_tokens(line: Line) -> Line:
    """Join tokens whose gap is far smaller than a normal word space (e.g. a split '2 6')."""
    if len(line.words) < 2:
        return line
    out: list[Word] = [line.words[0]]
    for w in line.words[1:]:
        prev = out[-1]
        gap = w.left - prev.right
        ref = max(prev.height, w.height)
        same_class = (prev.text[-1:].isdigit() and w.text[:1].isdigit()) or (
            prev.text[-1:].isalpha() and w.text[:1].isalpha()
        )
        if same_class and gap < MERGE_GAP * ref:
            out[-1] = Word(prev.text + w.text, prev.left, min(prev.top, w.top), w.right - prev.left,
                           max(prev.bottom, w.bottom) - min(prev.top, w.top), min(prev.conf, w.conf), prev.key)
        else:
            out.append(w)
    return Line(out)


def drop_noise_lines(lines: list[Line]) -> tuple[list[Line], int]:
    """Remove lines whose recognition quality says they are decoration/noise, not text."""
    kept, dropped = [], 0
    for line in lines:
        if not line.text.strip():
            continue
        if lines_quality([line]) < NOISE_LINE_Q:
            dropped += 1
            continue
        kept.append(line)
    return kept, dropped


def dehyphenate(lines: list[str]) -> str:
    text = ""
    for line in lines:
        line = line.strip()
        if not line:
            continue
        if text.endswith("-") and line[:1].islower() and len(text) > 1 and text[-2].isalpha():
            text = text[:-1] + line
        else:
            text = f"{text} {line}" if text else line
    return text


# ---------------------------------------------------------------- block classification
def _marker(line: Line, h: float) -> str | None:
    """'bullet', 'number' or None, decided by the first token's shape and position."""
    if len(line.words) < 2:
        return None
    first, second = line.words[0], line.words[1]
    gap = second.left - first.right
    if _NUMBER_MARKER.match(first.text):
        return "number"
    if len(first.text) <= 2 and all(c in _BULLET_GLYPHS for c in first.text) and first.width <= 1.3 * h and gap >= 0.25 * h:
        return "bullet"
    return None


def classify(block: Block, page_h: float) -> Block:
    lines = block.lines
    if not lines:
        return block
    markers = [_marker(l, page_h) for l in lines]
    marked = [i for i, m in enumerate(markers) if m]
    if len(marked) >= 2:
        lefts = [lines[i].words[0].left for i in marked]
        if max(lefts) - min(lefts) <= 1.0 * page_h:  # markers share a column
            items: list[list[str]] = []
            ordered = sum(1 for i in marked if markers[i] == "number") > len(marked) / 2
            for line, m in zip(lines, markers):
                if m == "bullet":
                    items.append([" ".join(w.text for w in line.words[1:])])
                elif m == "number":
                    items.append([line.text])
                elif items:
                    items[-1].append(line.text)
                else:
                    items.append([line.text])
            block.kind = "list"
            block.ordered = ordered
            block.items = [dehyphenate(parts) for parts in items]
            return block

    if len(lines) == 1:
        text = lines[0].text.strip()
        words = text.split()
        taller = lines[0].height >= HEADING_RATIO * page_h
        short = 0 < len(words) <= 12 and not text.endswith(_TERMINAL)
        if short or taller:
            block.kind = "heading"
            return block
    block.kind = "paragraph"
    return block
