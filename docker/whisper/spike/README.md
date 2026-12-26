# Handwriting OCR spike (AL-425 / FR-104)

Benchmark only. Nothing here is used by the running services.

## What it compares

| Engine | Where it runs |
|---|---|
| `tesseract` | Tesseract 5, LSTM (`--oem 1`), page `--psm 3`, line `--psm 7` |
| `current_pipeline` | `docker/whisper/ocr_pipeline` as deployed (Tesseract + quality-gated RapidOCR PP-OCRv4) |
| `ppv4` | `rapidocr_onnxruntime==1.4.4` (PP-OCRv4 mobile, today's fallback) |
| `ppv5_mobile`, `ppv5_server`, `ppv5_en` | `rapidocr==3.10.1`, PP-OCRv5 |
| `ppv6_tiny`, `ppv6_small`, `ppv6_medium` | `rapidocr==3.10.1`, PP-OCRv6 (released June 2026) |
| `trocr_small` | TrOCR-small-handwritten, int8 ONNX (Xenova export), `trocr_onnx.py` |
| `det_v5+trocr` | PP-OCRv5 detection finds the lines, TrOCR-small reads them |
| `router_v5`, `router_v5+trocr` | the current pipeline with PP-OCRv5 (and then TrOCR) as quality-gated fallbacks |

No PyTorch anywhere: every neural engine runs on ONNX Runtime 1.32.

## Data (not committed)

- `iam_test.parquet`: [Teklia/IAM-line](https://huggingface.co/datasets/Teklia/IAM-line) test split, single handwritten lines.
  The original IAM terms allow research use only, so the images are used for measurement and never committed.
- `gnhk_test.parquet`: [GNHK page-level](https://huggingface.co/datasets/radhakrishnadeshpande/gnhk-pagelevel) test split,
  phone photos of handwritten pages from GNHK (GoodNotes, CC-BY-4.0). Ground truth covers handwritten words only.
- `backend/tests/fixtures/ocr/realworld`: our printed evaluation set, to check that printed pages keep their accuracy and time.

## Run

```bash
docker build -t rag-ocr-spike:latest docker/whisper/spike
docker run --rm --cpus 8 -m 6g \
  -v <data dir>:/data:ro \
  -v <repo>/docker/whisper:/app/whisper:ro \
  -v <repo>/backend/tests/fixtures/ocr/realworld:/app/realworld:ro \
  -v <out dir>:/out \
  rag-ocr-spike:latest python -I /app/whisper/spike/bench_handwriting.py --set iam --n 200
```

`--set gnhk` and `--set realworld` run the page engines. Each engine runs in its own process; RAM is that
process's peak RSS minus a baseline process that only loads the data. The first item is a warm-up and is
not timed. Results: `<out>/<set>_summary.json` and per-item rows.

## Metrics

CER (case-sensitive and case-insensitive, whitespace collapsed), WER (lower-case words), word recall and
hallucination rate (predicted words that are not in the ground truth), p50 / p95 seconds per item, model
load time, extra RAM.
