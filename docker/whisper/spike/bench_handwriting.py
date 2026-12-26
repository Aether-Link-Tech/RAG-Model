"""AL-425 / FR-104 handwriting OCR spike: same data, same CPU, every candidate engine.

Data (not committed; see README):
  /data/iam_test.parquet   Teklia/IAM-line test split  (single handwritten lines)
  /data/gnhk_test.parquet  GNHK page-level test split  (phone photos of handwritten pages, CC-BY-4.0)
  /app/realworld           backend/tests/fixtures/ocr/realworld (printed pages: regression + time check)

Every engine runs in its own process, so peak RAM (ru_maxrss) belongs to that engine alone.
The first item of every run is a warm-up and is left out of the timings (load time is reported apart).

  python -I bench_handwriting.py --set iam --n 200 --engines all --out /out
"""
from __future__ import annotations

import argparse
import io
import json
import multiprocessing as mp
import os
import random
import re
import resource
import statistics
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
WHISPER_DIR = HERE.parent  # docker/whisper, for ocr_pipeline
THREADS = int(os.getenv("SPIKE_THREADS", "4"))

LINE_ENGINES = ["tesseract", "ppv4", "ppv5_mobile", "ppv5_server", "ppv5_en", "ppv6_tiny", "ppv6_small", "ppv6_medium", "trocr_small"]
PAGE_ENGINES = ["tesseract", "current_pipeline", "ppv4", "ppv5_mobile", "ppv5_server", "ppv6_small", "ppv6_medium",
                "det_v5+trocr", "gate_ppv5_mobile", "gate_ppv6_small", "gate_ppv6_medium", "gate_ppv6_small+trocr"]

# Handwriting gate (spike finding): Tesseract's own word confidence separates handwriting from print far
# better than the current quality score. A region is "unreadable for Tesseract" when its mean word
# confidence is below GATE_CONF and at least GATE_LOW_SHARE of its words are under 60.
GATE_CONF = float(os.getenv("GATE_CONF", "65"))
GATE_LOW_SHARE = float(os.getenv("GATE_LOW_SHARE", "0.3"))

RAPID3 = {  # name -> (ocr_version, model_type, det_lang, rec_lang)
    "ppv5_mobile": ("PP-OCRv5", "mobile", "ch", "ch"),
    "ppv5_server": ("PP-OCRv5", "server", "ch", "ch"),
    "ppv5_en": ("PP-OCRv5", "mobile", "ch", "en"),
    "ppv6_tiny": ("PP-OCRv6", "tiny", "ch", "ch"),
    "ppv6_small": ("PP-OCRv6", "small", "ch", "ch"),
    "ppv6_medium": ("PP-OCRv6", "medium", "ch", "ch"),
}


# --------------------------------------------------------------------------- data
def load_items(name: str, n: int, seed: int) -> list[dict]:
    if name == "realworld":
        root = Path(os.getenv("REALWORLD_DIR", "/app/realworld"))
        items = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
        return [{"id": it["id"], "image": (root / it["path"]).read_bytes(), "text": it["ground_truth"],
                 "category": it["category"]} for it in items if (root / it["path"]).exists()][: n or None]
    import pyarrow.parquet as pq

    table = pq.read_table(f"/data/{name}_test.parquet").to_pylist()
    rows = list(range(len(table)))
    random.Random(seed).shuffle(rows)
    rows = rows[:n] if n else rows
    out = []
    for i in rows:
        r = table[i]
        out.append({"id": r.get("filename") or f"{name}_{i}", "image": r["image"]["bytes"], "text": r["text"]})
    return out


# --------------------------------------------------------------------------- metrics
def _norm(t: str) -> str:
    return re.sub(r"\s+", " ", t).strip()


def _words(t: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", t.lower())


def score(rows: list[dict]) -> dict:
    from collections import Counter

    from rapidfuzz.distance import Levenshtein

    ch_err = ch_tot = ci_err = w_err = w_tot = matched = pred_words = truth_words = 0
    for r in rows:
        p, t = _norm(r["pred"]), _norm(r["text"])
        ch_err += Levenshtein.distance(p, t)
        ci_err += Levenshtein.distance(p.lower(), t.lower())
        ch_tot += max(1, len(t))
        pw, tw = _words(r["pred"]), _words(r["text"])
        w_err += Levenshtein.distance(pw, tw)
        w_tot += max(1, len(tw))
        m = sum((Counter(pw) & Counter(tw)).values())
        matched += m
        pred_words += len(pw)
        truth_words += len(tw)
    times = sorted(r["seconds"] for r in rows)
    return {
        "items": len(rows),
        "cer": ch_err / ch_tot,
        "cer_ci": ci_err / ch_tot,
        "wer": w_err / w_tot,
        "word_recall": matched / max(1, truth_words),
        "hallucination": (pred_words - matched) / max(1, pred_words),
        "p50_s": statistics.median(times) if times else 0.0,
        "p95_s": times[min(len(times) - 1, int(round(0.95 * (len(times) - 1))))] if times else 0.0,
        "mean_s": statistics.fmean(times) if times else 0.0,
    }


# --------------------------------------------------------------------------- engines
def _pil(b: bytes):
    from PIL import Image, ImageOps

    return ImageOps.exif_transpose(Image.open(io.BytesIO(b))).convert("RGB")


def _rapid3(name: str):
    from rapidocr import LangDet, LangRec, ModelType, OCRVersion, RapidOCR

    version, model_type, det_lang, rec_lang = RAPID3[name]
    version, model_type = OCRVersion(version), ModelType(model_type)
    return RapidOCR(params={
        "Global.log_level": "warning",
        "EngineConfig.onnxruntime.intra_op_num_threads": THREADS,
        "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        "Det.ocr_version": version, "Det.model_type": model_type, "Det.lang_type": LangDet(det_lang),
        "Rec.ocr_version": version, "Rec.model_type": model_type, "Rec.lang_type": LangRec(rec_lang),
    })


def _order_lines(boxes: list[tuple[float, float, float, float, str]]) -> str:
    """boxes: (x0, y0, x1, y1, text) -> text lines top-to-bottom, left-to-right."""
    lines: list[list[tuple]] = []
    for b in sorted(boxes, key=lambda b: ((b[1] + b[3]) / 2, b[0])):
        for line in lines:
            top = min(x[1] for x in line)
            bot = max(x[3] for x in line)
            if min(bot, b[3]) - max(top, b[1]) >= 0.5 * min(b[3] - b[1], bot - top):
                line.append(b)
                break
        else:
            lines.append([b])
    lines.sort(key=lambda l: min(x[1] for x in l))
    return "\n".join(" ".join(x[4] for x in sorted(l, key=lambda x: x[0])) for l in lines)


def _poly_box(points) -> tuple[float, float, float, float]:
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return min(xs), min(ys), max(xs), max(ys)


def _crop(img, box, pad: int = 4):
    x0, y0, x1, y1 = box
    return img.crop((max(0, int(x0) - pad), max(0, int(y0) - pad), min(img.width, int(x1) + pad), min(img.height, int(y1) + pad)))


def make_engine(name: str, mode: str):
    """Return fn(image_bytes) -> text."""
    import numpy as np

    if name == "tesseract":
        import pytesseract

        psm = 7 if mode == "line" else 3
        return lambda b: pytesseract.image_to_string(_pil(b), lang="eng", config=f"--oem 1 --psm {psm}")

    if name == "ppv4":
        from rapidocr_onnxruntime import RapidOCR

        eng = RapidOCR(intra_op_num_threads=THREADS, inter_op_num_threads=1)

        def ppv4(b):
            arr = np.asarray(_pil(b))[:, :, ::-1].copy()
            if mode == "line":
                res, _ = eng(arr, use_det=False, use_cls=False, use_rec=True)
                return " ".join(str(r[0]) for r in res or [])
            res, _ = eng(arr)
            return _order_lines([(*_poly_box(p), str(t)) for p, t, _s in res or []])

        return ppv4

    if name in RAPID3:
        eng = _rapid3(name)

        def rapid3(b):
            arr = np.asarray(_pil(b))[:, :, ::-1].copy()
            if mode == "line":
                out = eng(arr, use_det=False, use_cls=False, use_rec=True)
                return " ".join(out.txts or [])
            out = eng(arr)
            if out.boxes is None or out.txts is None:
                return ""
            return _order_lines([(*_poly_box(p), t) for p, t in zip(out.boxes, out.txts)])

        return rapid3

    if name == "trocr_small":
        sys.path.insert(0, str(HERE))
        from trocr_onnx import TrOCR

        model = TrOCR()
        return lambda b: model.read_lines([_pil(b)])[0][0]

    if name == "det_v5+trocr":
        sys.path.insert(0, str(HERE))
        from trocr_onnx import TrOCR

        det = _rapid3("ppv5_mobile")
        model = TrOCR()

        def det_trocr(b):
            img = _pil(b)
            out = det(np.asarray(img)[:, :, ::-1].copy(), use_det=True, use_cls=False, use_rec=False)
            if out.boxes is None:
                return ""
            boxes = [_poly_box(p) for p in out.boxes]
            texts = model.read_lines([_crop(img, bx) for bx in boxes])
            return _order_lines([(*bx, t) for bx, (t, _c) in zip(boxes, texts)])

        return det_trocr

    if name == "current_pipeline" or name.startswith("gate_"):
        # gate_<rapid model>[+trocr]: the deployed pipeline with (1) the RapidOCR engine switched to the
        # given PP-OCR model, (2) the handwriting gate added to the region quality score, and
        # (3) optionally TrOCR as a last fallback.
        if name.startswith("gate_"):
            model, _, extra = name[len("gate_"):].partition("+")
            os.environ["OCR_FALLBACK_ENGINES"] = "rapidocr,trocr" if extra == "trocr" else "rapidocr"
        sys.path.insert(0, str(WHISPER_DIR))
        sys.path.insert(0, str(HERE))
        import ocr_pipeline
        from ocr_pipeline import engines as reg
        from ocr_pipeline import pipeline as pl

        if name.startswith("gate_"):
            from spike_engines import RapidRegionEngine, TrOCRRegionEngine

            rapid = _rapid3(model)
            reg._registry["rapidocr"] = RapidRegionEngine(rapid)
            if extra == "trocr":
                reg._registry["trocr"] = TrOCRRegionEngine(rapid)
            plain_quality = pl.lines_quality

            def gated_quality(lines):
                q = plain_quality(lines)
                confs = [w.conf for l in lines for w in l.words if w.conf >= 0]
                # only Tesseract words carry a (block, par, line) key; other engines leave it empty
                if confs and all(w.key for l in lines for w in l.words):
                    low = sum(c < 60 for c in confs) / len(confs)
                    if sum(confs) / len(confs) < GATE_CONF and low >= GATE_LOW_SHARE:
                        return min(q, 0.5)  # below OCR_FALLBACK_QUALITY: send the region on
                return q

            pl.lines_quality = gated_quality

        def pipe(b):
            res = ocr_pipeline.run(b, lang="eng", engine="auto")
            pipe.last_engines = dict(res.engines)
            return ocr_pipeline.render(res, "lines")

        pipe.last_engines = {}
        return pipe

    raise ValueError(f"unknown engine {name}")


# --------------------------------------------------------------------------- runner
def _child(name: str, mode: str, set_name: str, n: int, seed: int, q) -> None:
    try:
        items = load_items(set_name, n, seed)
        base_rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        t0 = time.perf_counter()
        fn = make_engine(name, mode) if name != "baseline" else None
        load_s = time.perf_counter() - t0
        rows = []
        if fn is not None:
            fn(items[0]["image"])  # warm-up, not timed
            for it in items:
                t = time.perf_counter()
                pred = fn(it["image"])
                rows.append({"id": it["id"], "text": it["text"], "pred": pred, "seconds": time.perf_counter() - t,
                             "engines": dict(getattr(fn, "last_engines", {}) or {}), "category": it.get("category")})
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        q.put({"engine": name, "load_s": load_s, "rss_data_mb": base_rss / 1024, "rss_peak_mb": peak / 1024, "rows": rows})
    except Exception as exc:  # report, never hang the parent
        import traceback

        q.put({"engine": name, "error": f"{exc!r}", "trace": traceback.format_exc()})


def run_engine(name: str, mode: str, set_name: str, n: int, seed: int) -> dict:
    ctx = mp.get_context("spawn")
    q = ctx.Queue()
    p = ctx.Process(target=_child, args=(name, mode, set_name, n, seed, q))
    p.start()
    res = q.get()
    p.join()
    return res


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--set", choices=["iam", "gnhk", "realworld"], required=True)
    ap.add_argument("--n", type=int, default=0, help="items (0 = all)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--engines", default="all")
    ap.add_argument("--out", default="/out")
    args = ap.parse_args()

    mode = "line" if args.set == "iam" else "page"
    names = (LINE_ENGINES if mode == "line" else PAGE_ENGINES) if args.engines == "all" else args.engines.split(",")
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    base = run_engine("baseline", mode, args.set, args.n, args.seed)
    summary = {"set": args.set, "n": args.n, "seed": args.seed, "threads": THREADS, "cpus": os.cpu_count(),
               "baseline_rss_mb": base.get("rss_peak_mb"), "engines": {}}
    for name in names:
        print(f"[{args.set}] {name} ...", flush=True)
        res = run_engine(name, mode, args.set, args.n, args.seed)
        if "error" in res:
            print(f"  ERROR {res['error']}\n{res.get('trace', '')}", flush=True)
            summary["engines"][name] = {"error": res["error"]}
            continue
        s = score(res["rows"])
        s.update({"load_s": res["load_s"], "rss_peak_mb": res["rss_peak_mb"],
                  "rss_engine_mb": res["rss_peak_mb"] - (base.get("rss_peak_mb") or 0)})
        usage: dict[str, int] = {}
        for r in res["rows"]:
            for k, v in (r.get("engines") or {}).items():
                usage[k] = usage.get(k, 0) + v
        if usage:
            s["engine_usage"] = usage
        summary["engines"][name] = s
        (out / f"{args.set}_{name.replace('+', '_')}_rows.json").write_text(json.dumps(res["rows"], indent=1, ensure_ascii=False))
        print(f"  CER {s['cer']:.3f}  CER(ci) {s['cer_ci']:.3f}  WER {s['wer']:.3f}  recall {s['word_recall']:.2f}  "
              f"halluc {s['hallucination']:.2f}  p50 {s['p50_s']:.3f}s  p95 {s['p95_s']:.3f}s  "
              f"load {s['load_s']:.1f}s  RAM +{s['rss_engine_mb']:.0f} MB", flush=True)
    (out / f"{args.set}_summary.json").write_text(json.dumps(summary, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
