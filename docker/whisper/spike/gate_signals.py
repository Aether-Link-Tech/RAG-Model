"""Which cheap signal separates handwritten pages from printed ones? (AL-425 spike)

For every page: Tesseract's page pass (already done by the pipeline, so the signal costs nothing extra),
then the current quality score, mean word confidence, share of words under 60 confidence and the
ink stroke-width variation. Printed = realworld set, handwritten = GNHK.
"""
from __future__ import annotations

import json
import statistics
import sys
import time

sys.path.insert(0, "/app/whisper")
sys.path.insert(0, "/app/whisper/spike")

import cv2  # noqa: E402
import numpy as np  # noqa: E402

import bench_handwriting as bench  # noqa: E402
from ocr_pipeline.analysis import analyze, text_mask  # noqa: E402
from ocr_pipeline.engines import get_engine  # noqa: E402
from ocr_pipeline.pipeline import load_rgb  # noqa: E402
from ocr_pipeline.preprocess import prepare  # noqa: E402
from ocr_pipeline.quality import text_quality  # noqa: E402


def stroke_cv(gray: np.ndarray, dark: bool) -> float:
    """Coefficient of variation of stroke width (distance transform on ink skeleton): pens vary, fonts don't."""
    mask = text_mask(gray, dark)
    if np.count_nonzero(mask) < 200:
        return 0.0
    dist = cv2.distanceTransform(mask, cv2.DIST_L2, 3)
    ridge = dist[(dist >= cv2.dilate(dist, np.ones((3, 3), np.uint8))) & (dist > 0)]
    return float(ridge.std() / ridge.mean()) if ridge.size else 0.0


def signals(image: bytes) -> dict:
    t0 = time.perf_counter()
    rgb = load_rgb(image)
    profile = analyze(rgb)
    gray = prepare(rgb, profile).image
    words = get_engine("tesseract").page_words(gray, "eng", psm=3)
    t1 = time.perf_counter()
    confs = [w.conf for w in words if w.conf >= 0]
    out = {
        "words": len(words),
        "quality": text_quality([w.text for w in words], confs),
        "mean_conf": statistics.fmean(confs) if confs else 0.0,
        "low_conf_share": sum(c < 60 for c in confs) / max(1, len(confs)),
        "tess_s": t1 - t0,
    }
    t2 = time.perf_counter()
    out["stroke_cv"] = stroke_cv(gray, profile.dark_background)
    out["stroke_s"] = time.perf_counter() - t2
    return out


def main() -> None:
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    result = {}
    for set_name in ("realworld", "gnhk"):
        rows = []
        for it in bench.load_items(set_name, n, 0):
            s = signals(it["image"])
            s["id"] = it["id"]
            rows.append(s)
        result[set_name] = rows
        for key in ("quality", "mean_conf", "low_conf_share", "stroke_cv", "stroke_s"):
            vals = sorted(r[key] for r in rows)
            print(f"{set_name:9s} {key:15s} min {vals[0]:.3f}  p10 {vals[len(vals)//10]:.3f}  median {statistics.median(vals):.3f}"
                  f"  p90 {vals[(9*len(vals))//10]:.3f}  max {vals[-1]:.3f}", flush=True)
    with open("/out/gate_signals.json", "w") as f:
        json.dump(result, f, indent=1)


if __name__ == "__main__":
    main()
