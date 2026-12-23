"""Layout analysis: tables (ruling lines), blocks/columns (recursive XY-cut) and reading order.

All thresholds are relative to the median word height `h` of the page, so the same rules apply
to any resolution, font size or document type.
"""
from __future__ import annotations

import os
from dataclasses import dataclass

import cv2
import numpy as np

from .types import Word, bbox_of

HCUT = float(os.getenv("OCR_LAYOUT_HCUT", "0.8"))  # vertical whitespace (x h) that separates blocks
VCUT = float(os.getenv("OCR_LAYOUT_VCUT", "2.0"))  # horizontal whitespace (x h) that separates columns
MIN_COLUMN_LINES = 2


@dataclass
class TableRegion:
    bbox: tuple[int, int, int, int]
    row_edges: list[int]
    col_edges: list[int]

    @property
    def cells(self) -> list[list[tuple[int, int, int, int]]]:
        return [
            [(self.col_edges[c], self.row_edges[r], self.col_edges[c + 1], self.row_edges[r + 1])
             for c in range(len(self.col_edges) - 1)]
            for r in range(len(self.row_edges) - 1)
        ]


def median_height(words: list[Word]) -> float:
    hs = sorted(w.height for w in words)
    return float(hs[len(hs) // 2]) if hs else 0.0


def is_layout_word(w: Word, page_h: int) -> bool:
    """Words used to compute geometry: drop pure-symbol specks and absurd boxes."""
    if not any(c.isalnum() for c in w.text) and w.conf < 60:
        return False
    if w.height > 0.4 * page_h:
        return False
    return True


def _edges(projection: np.ndarray, min_fill: float, length: int) -> list[int]:
    idx = np.where(projection >= min_fill * length)[0]
    if idx.size == 0:
        return []
    groups, start, prev = [], idx[0], idx[0]
    for i in idx[1:]:
        if i - prev > 3:
            groups.append((start + prev) // 2)
            start = i
        prev = i
    groups.append((start + prev) // 2)
    return [int(g) for g in groups]


def detect_tables(gray: np.ndarray) -> list[TableRegion]:
    """Ruled tables: >= 3 horizontal and >= 3 vertical lines forming a grid."""
    h, w = gray.shape
    binary = cv2.adaptiveThreshold(255 - gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY, 15, -2)
    horiz = cv2.morphologyEx(binary, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (max(10, w // 25), 1)))
    vert = cv2.morphologyEx(binary, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(10, h // 40))))
    grid = cv2.dilate(horiz | vert, np.ones((3, 3), np.uint8))
    contours, _ = cv2.findContours(grid, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    tables = []
    for c in contours:
        x, y, cw, ch = cv2.boundingRect(c)
        if cw < 0.15 * w or ch < 0.03 * h:
            continue
        rows = _edges(horiz[y:y + ch, x:x + cw].sum(axis=1) / 255, 0.6, cw)
        cols = _edges(vert[y:y + ch, x:x + cw].sum(axis=0) / 255, 0.6, ch)
        if len(rows) >= 3 and len(cols) >= 3:
            tables.append(TableRegion((x, y, x + cw, y + ch), [y + r for r in rows], [x + c for c in cols]))
    return tables


def _gaps(intervals: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Whitespace gaps between merged 1-D intervals: list of (gap_start, gap_end)."""
    merged: list[list[int]] = []
    for a, b in sorted(intervals):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return [(merged[i][1], merged[i + 1][0]) for i in range(len(merged) - 1)]


def _line_count(words: list[Word], h: float) -> int:
    ys = sorted(w.cy for w in words)
    count, last = 0, None
    for y in ys:
        if last is None or y - last > 0.6 * h:
            count += 1
            last = y
    return count


def xy_cut(words: list[Word], h: float) -> list[list[Word]]:
    """Recursive XY-cut -> blocks in reading order (top-to-bottom, columns left-to-right)."""
    if len(words) <= 1 or h <= 0:
        return [words] if words else []

    ygaps = _gaps([(w.top, w.bottom) for w in words])
    xgaps = _gaps([(w.left, w.right) for w in words])
    best_y = max(ygaps, key=lambda g: g[1] - g[0], default=None)
    best_x = max(xgaps, key=lambda g: g[1] - g[0], default=None)

    y_ratio = ((best_y[1] - best_y[0]) / (HCUT * h)) if best_y else 0.0
    x_ratio = ((best_x[1] - best_x[0]) / (VCUT * h)) if best_x else 0.0

    if x_ratio >= 1.0 and x_ratio >= y_ratio:
        cut = (best_x[0] + best_x[1]) / 2
        left = [w for w in words if w.right <= cut]
        right = [w for w in words if w.right > cut]
        # A real column holds several lines; a single wide-spaced line is not split.
        if _line_count(left, h) >= MIN_COLUMN_LINES and _line_count(right, h) >= MIN_COLUMN_LINES:
            return xy_cut(left, h) + xy_cut(right, h)
    if y_ratio >= 1.0:
        cut = (best_y[0] + best_y[1]) / 2
        top = [w for w in words if w.bottom <= cut]
        bottom = [w for w in words if w.bottom > cut]
        if top and bottom:
            return xy_cut(top, h) + xy_cut(bottom, h)
    return [words]


def plan_regions(words: list[Word], gray: np.ndarray) -> tuple[list[TableRegion], list[list[Word]], float]:
    page_h = gray.shape[0]
    tables = detect_tables(gray)
    layout_words = [w for w in words if is_layout_word(w, page_h)]

    def in_table(w: Word) -> bool:
        cx, cy = w.left + w.width / 2, w.cy
        return any(t.bbox[0] <= cx <= t.bbox[2] and t.bbox[1] <= cy <= t.bbox[3] for t in tables)

    free = [w for w in layout_words if not in_table(w)]
    h = median_height(free or layout_words)
    return tables, xy_cut(free, h), h


def crop_box(words: list[Word], h: float, shape: tuple[int, int]) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = bbox_of(words)
    pad_x, pad_y = int(1.2 * h), int(0.4 * h)
    return max(0, x0 - pad_x), max(0, y0 - pad_y), min(shape[1], x1 + pad_x), min(shape[0], y1 + pad_y)
