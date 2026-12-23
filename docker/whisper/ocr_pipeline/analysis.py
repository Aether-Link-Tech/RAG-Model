"""Measure image characteristics so preprocessing can be chosen per image (not one recipe for all).

Every measurement is generic (no document-type assumptions):
- contrast: grey-level standard deviation
- blur: variance of the Laplacian (low = blurry)
- noise: Immerkaer fast noise-sigma estimate
- chroma: share of saturated, bright pixels (coloured backgrounds / highlights)
- dark_background: light text on dark background (screenshots in dark mode, posters)
- text_height: median height of character-sized connected components
- skew: dominant text-line angle from a projection-profile search
"""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass

import cv2
import numpy as np


@dataclass
class ImageProfile:
    width: int
    height: int
    contrast: float
    blur: float
    noise: float
    chroma: float
    dark_background: bool
    text_height: float
    skew: float

    def as_dict(self) -> dict:
        return {k: (round(v, 3) if isinstance(v, float) else v) for k, v in asdict(self).items()}


def to_gray(rgb: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)


def text_mask(gray: np.ndarray, dark_background: bool) -> np.ndarray:
    """Binary mask with text pixels = 255 (Otsu)."""
    src = 255 - gray if dark_background else gray
    _, mask = cv2.threshold(src, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    return mask


def estimate_noise(gray: np.ndarray) -> float:
    h, w = gray.shape
    if h < 3 or w < 3:
        return 0.0
    kernel = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], dtype=np.float32)
    conv = cv2.filter2D(gray.astype(np.float32), -1, kernel)
    return float(np.sum(np.abs(conv[1:-1, 1:-1])) * math.sqrt(0.5 * math.pi) / (6.0 * (w - 2) * (h - 2)))


def estimate_text_height(mask: np.ndarray) -> float:
    h, w = mask.shape
    n, _, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    heights = [
        int(stats[i, cv2.CC_STAT_HEIGHT])
        for i in range(1, n)
        if stats[i, cv2.CC_STAT_AREA] >= 8
        and 4 <= stats[i, cv2.CC_STAT_HEIGHT] <= 0.15 * h
        and stats[i, cv2.CC_STAT_WIDTH] <= 0.3 * w
    ]
    if len(heights) < 5:
        return 0.0
    return float(np.median(heights))


def _rotate(img: np.ndarray, angle: float, border: int = 0) -> np.ndarray:
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    return cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_NEAREST, borderValue=border)


def estimate_skew(mask: np.ndarray) -> float:
    """Angle (degrees) that makes text rows horizontal; 0 when there is too little text."""
    h, w = mask.shape
    if np.count_nonzero(mask) < 200:
        return 0.0
    scale = min(1.0, 800.0 / max(h, w))
    small = cv2.resize(mask, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)

    def score(angle: float) -> float:
        profile = _rotate(small, angle).sum(axis=1, dtype=np.float64)
        return float(np.var(profile))

    coarse = max(np.arange(-8.0, 8.01, 0.5), key=score)
    fine = max(np.arange(coarse - 0.5, coarse + 0.51, 0.1), key=score)
    # Ignore tiny, statistically meaningless angles.
    if score(fine) <= score(0.0) * 1.02:
        return 0.0
    return float(round(fine, 2))


def analyze(rgb: np.ndarray) -> ImageProfile:
    gray = to_gray(rgb)
    h, w = gray.shape
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    chroma = float(np.mean((hsv[..., 1] > 60) & (hsv[..., 2] > 80)))
    dark = float(np.median(gray)) < 100
    mask = text_mask(gray, dark)
    return ImageProfile(
        width=w,
        height=h,
        contrast=float(gray.std()),
        blur=float(cv2.Laplacian(gray, cv2.CV_64F).var()),
        noise=estimate_noise(gray),
        chroma=chroma,
        dark_background=dark,
        text_height=estimate_text_height(mask),
        skew=estimate_skew(mask),
    )
