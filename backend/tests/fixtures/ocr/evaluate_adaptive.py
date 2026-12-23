"""Evaluate legacy (raw Tesseract) vs adaptive OCR pipeline on realworld/manifest.json.

Measures:
- CER (Character Error Rate) and WER (Word Error Rate)
- Completeness (ground-truth word recall)
- Hallucination rate (predicted words with no ground-truth match)
- Reading order (Kendall tau on matched line positions)
- Structure F1 (headings, lists, tables matched by block type + anchor text)
- Latency (p50 / p95 seconds) and engine usage / fallback rate

Writes docs/OCR_ACCURACY_ADAPTIVE.md (or --out <path>).
"""
from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

from PIL import Image

HERE = Path(__file__).parent
REALWORLD = HERE / "realworld"
REPO = HERE.parents[3] if len(HERE.parents) > 3 else HERE
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text.lower()).strip()


def _words(text: str) -> list[str]:
    return re.findall(r"[\w]+", text.lower())


def _levenshtein(seq_a, seq_b) -> int:
    prev = list(range(len(seq_b) + 1))
    for i, a in enumerate(seq_a, 1):
        curr = [i]
        for j, b in enumerate(seq_b, 1):
            curr.append(min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a != b)))
        prev = curr
    return prev[-1]


def cer(pred: str, truth: str) -> float:
    p, t = _norm(pred), _norm(truth)
    return _levenshtein(p, t) / max(1, len(t))


def wer(pred: str, truth: str) -> float:
    p, t = _words(pred), _words(truth)
    return _levenshtein(p, t) / max(1, len(t))


def completeness_and_hallucination(pred: str, truth: str) -> tuple[float, float]:
    pw, tw = Counter(_words(pred)), Counter(_words(truth))
    matched = sum((pw & tw).values())
    recall = matched / max(1, sum(tw.values()))
    hallucination = (sum(pw.values()) - matched) / max(1, sum(pw.values()))
    return recall, hallucination


def reading_order_tau(pred: str, truth: str) -> float:
    """Kendall tau over the positions where each ground-truth line first appears in pred."""
    p_norm = _norm(pred)
    positions = []
    for line in truth.splitlines():
        key = _norm(line)
        if len(key) < 4:
            continue
        snippet = key[: min(24, len(key))]
        pos = p_norm.find(snippet)
        if pos >= 0:
            positions.append(pos)
    n = len(positions)
    if n < 2:
        return 1.0 if n == 1 else 0.0
    concordant = discordant = 0
    for i in range(n):
        for j in range(i + 1, n):
            if positions[i] < positions[j]:
                concordant += 1
            elif positions[i] > positions[j]:
                discordant += 1
    total = concordant + discordant
    return (concordant - discordant) / total if total else 1.0


def structure_f1(blocks: list[dict], expected: list[dict]) -> float:
    if not expected:
        return 1.0
    hits = 0
    for exp in expected:
        anchor = _norm(exp["text"])
        if any(b.get("type") == exp["type"] and anchor in _norm(b.get("text", "")) for b in blocks):
            hits += 1
    recall = hits / len(expected)
    precision = hits / max(1, len(blocks)) if hits else 0.0
    return (2 * precision * recall / (precision + recall)) if (precision + recall) else 0.0


def run_legacy(img_path: Path, lang: str) -> tuple[str, float]:
    import pytesseract

    t0 = time.perf_counter()
    with Image.open(img_path) as img:
        text = pytesseract.image_to_string(img, lang=lang)
    return text, time.perf_counter() - t0


def run_adaptive(img_path: Path, lang: str, engine: str = "auto") -> tuple[str, list[dict], dict, float]:
    try:
        import ocr_pipeline
    except ImportError:
        from backend.app.services import ocr_pipeline

    t0 = time.perf_counter()
    res = ocr_pipeline.run(img_path.read_bytes(), lang=lang, engine=engine)
    elapsed = time.perf_counter() - t0
    return ocr_pipeline.render(res, "lines"), ocr_pipeline.to_blocks(res), res.engines, elapsed


def evaluate(manifest_path: Path, out_path: Path) -> int:
    entries = json.loads(manifest_path.read_text(encoding="utf-8"))
    rows = []
    by_cat = defaultdict(list)
    by_split = defaultdict(list)

    for item in entries:
        img_path = REALWORLD / item["path"]
        if not img_path.exists():
            print(f"SKIP missing {img_path}")
            continue
        lang = item.get("lang", "eng")
        truth = item["ground_truth"]
        expected_blocks = item.get("expected_blocks", [])

        leg_text, leg_s = run_legacy(img_path, lang)
        adp_text, adp_blocks, adp_engines, adp_s = run_adaptive(img_path, lang, engine="auto")

        leg_cer, leg_wer = cer(leg_text, truth), wer(leg_text, truth)
        adp_cer, adp_wer = cer(adp_text, truth), wer(adp_text, truth)
        adp_rec, adp_hal = completeness_and_hallucination(adp_text, truth)
        leg_rec, _ = completeness_and_hallucination(leg_text, truth)
        adp_tau = reading_order_tau(adp_text, truth)
        adp_sf1 = structure_f1(adp_blocks, expected_blocks)

        row = {
            "id": item["id"],
            "category": item["category"],
            "split": item["split"],
            "leg_cer": leg_cer,
            "adp_cer": adp_cer,
            "leg_wer": leg_wer,
            "adp_wer": adp_wer,
            "leg_rec": leg_rec,
            "adp_rec": adp_rec,
            "adp_hal": adp_hal,
            "adp_tau": adp_tau,
            "adp_sf1": adp_sf1,
            "leg_s": leg_s,
            "adp_s": adp_s,
            "engines": adp_engines,
        }
        rows.append(row)
        by_cat[item["category"]].append(row)
        by_split[item["split"]].append(row)
        print(
            f"[{item['split']:6s}] {item['id']:32s} CER {leg_cer:.3f}->{adp_cer:.3f} "
            f"WER {leg_wer:.3f}->{adp_wer:.3f} structF1={adp_sf1:.2f} {adp_s:.2f}s {adp_engines}"
        )

    def avg(rs, key):
        return statistics.mean(r[key] for r in rs) if rs else 0.0

    def p95(vals):
        s = sorted(vals)
        return s[min(len(s) - 1, int(0.95 * len(s)))] if s else 0.0

    lines = [
        "# Adaptive OCR Evaluation Report",
        "",
        f"Evaluated **{len(rows)}** images across **{len(by_cat)}** categories "
        f"({len(by_split['dev'])} `dev`, {len(by_split['unseen'])} `unseen`).",
        "",
        "## Summary by Split (Legacy Tesseract vs Adaptive Pipeline)",
        "",
        "| Split | Images | Legacy CER | Adaptive CER | Legacy WER | Adaptive WER | Completeness | Hallucination | Reading Order (tau) | Structure F1 | Adaptive p50 (s) | Adaptive p95 (s) |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for split in ("dev", "unseen"):
        rs = by_split[split]
        if not rs:
            continue
        lines.append(
            f"| {split} | {len(rs)} | {avg(rs, 'leg_cer'):.3f} | {avg(rs, 'adp_cer'):.3f} | "
            f"{avg(rs, 'leg_wer'):.3f} | {avg(rs, 'adp_wer'):.3f} | {avg(rs, 'adp_rec'):.1%} | "
            f"{avg(rs, 'adp_hal'):.1%} | {avg(rs, 'adp_tau'):.2f} | {avg(rs, 'adp_sf1'):.2f} | "
            f"{statistics.median(r['adp_s'] for r in rs):.2f} | {p95([r['adp_s'] for r in rs]):.2f} |"
        )

    lines += [
        "",
        "## Breakdown by Category",
        "",
        "| Category | Images | Legacy CER | Adaptive CER | Legacy WER | Adaptive WER | Structure F1 | Reading Order | Fallback Used |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for cat, rs in sorted(by_cat.items()):
        fb = sum(1 for r in rs if any(e != "tesseract" for e in r["engines"]))
        lines.append(
            f"| {cat} | {len(rs)} | {avg(rs, 'leg_cer'):.3f} | {avg(rs, 'adp_cer'):.3f} | "
            f"{avg(rs, 'leg_wer'):.3f} | {avg(rs, 'adp_wer'):.3f} | {avg(rs, 'adp_sf1'):.2f} | "
            f"{avg(rs, 'adp_tau'):.2f} | {fb}/{len(rs)} |"
        )

    lines += [
        "",
        "## Per-Image Results",
        "",
        "| ID | Category | Split | Legacy CER | Adaptive CER | Legacy WER | Adaptive WER | Structure F1 | Engines | Time (s) |",
        "|---|---|---|---:|---:|---:|---:|---:|---|---:|",
    ]
    for r in rows:
        eng_str = ", ".join(f"{k}:{v}" for k, v in r["engines"].items()) or "-"
        lines.append(
            f"| {r['id']} | {r['category']} | {r['split']} | {r['leg_cer']:.3f} | {r['adp_cer']:.3f} | "
            f"{r['leg_wer']:.3f} | {r['adp_wer']:.3f} | {r['adp_sf1']:.2f} | {eng_str} | {r['adp_s']:.2f} |"
        )

    lines += [
        "",
        "## Supported Capabilities & Known Limitations",
        "",
        "- **Supported:** Printed documents, colored/highlighted headings, multi-column layouts, ruled tables, receipts/invoices, dark-mode screenshots, skewed/low-res/noisy/low-contrast images, and English/Arabic (`eng`, `ara`).",
        "- **Known limitations:** Heavy calligraphy/cursive script (such as decorative wedding invitations) and unconstrained handwriting still exhibit higher CER with Tesseract/RapidOCR; enabling Florence-2 (`transformers` + `torch`) improves stylized regions at ~2–6s/region on CPU.",
        "- **Tables:** Borderless tables without ruling lines are treated as text blocks rather than grid tables.",
    ]

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\nReport written to {out_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path, default=REALWORLD / "manifest.json")
    parser.add_argument("--out", type=Path, default=REPO / "docs" / "OCR_ACCURACY_ADAPTIVE.md")
    args = parser.parse_args()
    return evaluate(args.manifest, args.out)


if __name__ == "__main__":
    sys.exit(main())
