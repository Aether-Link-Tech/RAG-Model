"""Conditional preprocessing: only the steps the image profile asks for.

A clean, well-resolved, high-contrast image passes through untouched (apart from greyscale).
All thresholds are environment-configurable so they can be tuned on the evaluation set.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field

import cv2
import numpy as np

from .analysis import ImageProfile, to_gray

CHROMA_T = float(os.getenv("OCR_CHROMA_THRESHOLD", "0.005"))
MIN_TEXT_HEIGHT = float(os.getenv("OCR_MIN_TEXT_HEIGHT", "22"))
TARGET_TEXT_HEIGHT = float(os.getenv("OCR_TARGET_TEXT_HEIGHT", "32"))
MAX_UPSCALE = float(os.getenv("OCR_MAX_UPSCALE", "3.0"))
SKEW_T = float(os.getenv("OCR_SKEW_THRESHOLD", "0.4"))
NOISE_T = float(os.getenv("OCR_NOISE_THRESHOLD", "7.0"))
CONTRAST_T = float(os.getenv("OCR_CONTRAST_THRESHOLD", "40"))
MAX_SIDE = int(os.getenv("OCR_MAX_PREPARED_SIDE", "5000"))


@dataclass
class Prepared:
    image: np.ndarray  # uint8 greyscale, dark text on light background
    scale: float = 1.0
    steps: list[str] = field(default_factory=list)


def _rotate_keep(img: np.ndarray, angle: float) -> np.ndarray:
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    return cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC, borderValue=255)


def prepare(rgb: np.ndarray, profile: ImageProfile) -> Prepared:
    steps: list[str] = []
    if profile.chroma >= CHROMA_T:
        # max(R,G,B): coloured highlights/backgrounds become near-white, dark ink stays dark.
        gray = rgb.max(axis=2).astype(np.uint8)
        steps.append("chroma_suppression")
    else:
        gray = to_gray(rgb)

    if profile.dark_background:
        gray = 255 - gray
        steps.append("invert")

    scale = 1.0
    th = profile.text_height
    if 0 < th < MIN_TEXT_HEIGHT:
        scale = min(MAX_UPSCALE, TARGET_TEXT_HEIGHT / th)
    elif th == 0 and min(profile.width, profile.height) < 700:
        scale = 2.0
    scale = min(scale, MAX_SIDE / max(profile.width, profile.height))
    if scale > 1.05:
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        steps.append(f"upscale_x{scale:.2f}")
    else:
        scale = 1.0

    if abs(profile.skew) >= SKEW_T:
        gray = _rotate_keep(gray, profile.skew)
        steps.append(f"deskew_{profile.skew:+.1f}deg")

    if profile.noise >= NOISE_T:
        gray = cv2.fastNlMeansDenoising(gray, None, h=min(30.0, profile.noise * 1.5), templateWindowSize=7, searchWindowSize=21)
        steps.append("denoise")

    if profile.contrast < CONTRAST_T:
        gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
        steps.append("clahe")

    return Prepared(gray, scale, steps)
