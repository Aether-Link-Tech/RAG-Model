# Handwriting OCR spike (AL-425 / FR-104)

Measured 26 Dec 2026 on the lead's laptop (Intel Core Ultra 5 225H, no GPU), in a throwaway Docker
container limited to 8 CPUs and 6 GB, ONNX Runtime with 4 threads. Code: [`docker/whisper/spike/`](../docker/whisper/spike/README.md).
Each engine ran in its own process; the first item of each run was a warm-up and is not timed.

**Decision (lead, 26 Dec):** PP-OCRv6 small replaces PP-OCRv4 as the second engine, and pages that
Tesseract cannot read with confidence (handwriting) go straight to PP-OCRv6 small on the whole page.
TrOCR is dropped. Implemented in AL-426 / FR-105.

## Test sets

| Set | What | Items | Licence |
|---|---|---|---|
| IAM lines | Single handwritten lines, scanned ([Teklia/IAM-line](https://huggingface.co/datasets/Teklia/IAM-line) test split, random 200, seed 0) | 200 | IAM: research use; used for measuring only, not committed |
| GNHK pages | Phone photos of handwritten pages from many countries ([GNHK](https://www.goodnotes.com/gnhk), page-level test split, random 60, seed 0) | 60 | CC-BY-4.0 |
| Printed | Our printed evaluation set (`backend/tests/fixtures/ocr/realworld`) | 18 | ours |

The team's own handwriting samples (story: 50–100 pages) are still to be collected.

## Results

CER = character error rate, WER = word error rate (lower is better). Recall = share of ground-truth
words found; hallucination = share of output words that are not in the ground truth. RAM = extra peak
memory of the engine process over a process that only holds the data.

### Handwritten pages (GNHK, 60 phone photos), the case that matters

| Engine | CER | WER | Recall | Hallucination | s/page p50 | p95 | RAM |
|---|---:|---:|---:|---:|---:|---:|---:|
| Tesseract | 0.770 | 0.970 | 0.12 | 0.80 | 1.94 | 2.91 | +35 MB |
| **Today's pipeline** (Tesseract + PP-OCRv4 fallback) | 0.816 | 1.011 | 0.10 | 0.83 | 6.64 | 14.02 | +1.8 GB |
| PP-OCRv4 mobile | 0.534 | 0.881 | 0.18 | 0.71 | 1.31 | 2.02 | +616 MB |
| PP-OCRv5 mobile | 0.480 | 0.744 | 0.38 | 0.56 | 1.17 | 1.83 | +579 MB |
| PP-OCRv5 server | 0.450 | 0.682 | 0.45 | 0.49 | 16.62 | 33.23 | +2.0 GB |
| **PP-OCRv6 small** | **0.406** | **0.619** | **0.55** | **0.45** | **1.24** | **1.82** | **+567 MB** |
| PP-OCRv6 medium | 0.403 | 0.572 | 0.58 | 0.37 | 10.43 | 18.37 | +1.2 GB |
| PP-OCRv5 detection + TrOCR-small | 0.964 | 1.274 | 0.29 | 0.80 | 2.88 | 4.67 | +1.3 GB |
| Pipeline, region gate, PP-OCRv5 fallback | 0.791 | 0.972 | 0.12 | 0.75 | 4.00 | 9.40 | +2.2 GB |
| Pipeline, region gate, PP-OCRv6 small fallback | 0.731 | 0.881 | 0.21 | 0.60 | 3.99 | 7.92 | +2.4 GB |

Two pipeline variants (region gate with PP-OCRv6 medium, and with TrOCR) were not run: the benchmark
was stopped because it was slowing the laptop, and the region-gate approach had already lost.

### Handwritten lines (IAM, 200 scanned lines)

| Engine | CER | WER | s/line p50 | RAM |
|---|---:|---:|---:|---:|
| Tesseract | 0.597 | 0.901 | 0.165 | +2 MB |
| PP-OCRv4 mobile | 0.392 | 0.815 | 0.028 | +42 MB |
| PP-OCRv5 mobile | 0.231 | 0.523 | 0.026 | +124 MB |
| PP-OCRv5 server | 0.235 | 0.479 | 0.917 | +314 MB |
| PP-OCRv5 English mobile | 0.196 | 0.365 | 0.029 | +114 MB |
| PP-OCRv6 tiny | 0.214 | 0.523 | 0.008 | +88 MB |
| PP-OCRv6 small | 0.147 | 0.340 | 0.032 | +122 MB |
| PP-OCRv6 medium | 0.181 | 0.326 | 0.460 | +228 MB |
| TrOCR-small-handwritten (int8 ONNX) | **0.091** | **0.183** | 0.187 | +197 MB |

### Printed pages (our 18-image set): nothing may get worse

| Engine | CER | WER | s/page p50 | p95 |
|---|---:|---:|---:|---:|
| Today's pipeline | 0.017 | 0.017 | 0.89 | 2.39 |
| Pipeline with PP-OCRv6 small as fallback (+ gate) | **0.013** | **0.013** | **0.38** | 1.32 |
| PP-OCRv6 small alone | 0.060 | 0.073 | 0.70 | 0.78 |

## Findings

1. **PP-OCRv6 small is the best fit.** On handwritten photos it halves today's character errors
   (0.41 vs 0.82), is about 5× faster (1.2 s vs 6.6 s per page) and uses a third of the memory. On
   printed pages, as the pipeline's fallback, it is as accurate as today and faster.
2. **Today's quality score does not recognise handwriting.** Tesseract's garbage on handwriting
   ("Sage nackove Ld (Z | che)") scored 0.73–0.90, above the 0.70 fallback threshold, so the fallback
   never ran on most handwritten regions.
3. **Tesseract's own word confidence does.** Mean word confidence on handwritten pages: median 33,
   never above 64 (40 pages). On printed pages: median 95. Only ruled tables scored low, and those are
   read cell by cell on their own path. This is the handwriting check used in AL-426.
4. **Handwritten pages must be read whole, not region by region.** Tesseract's layout regions on
   handwriting are wrong, so re-reading those regions with a better engine still lost (0.73 vs 0.41).
5. **TrOCR invents text on photos.** It was the best on clean scanned lines (CER 0.09), but on phone
   photos it wrote fluent, wrong English ("In U S study was on the Senate recently"): CER 0.96. Dropped.
6. **Accuracy on handwriting is still modest.** About 4 in 10 characters are wrong on phone photos of
   handwriting. Claim "2× more accurate and 5× faster than before", not "reads handwriting well".

## Limits of this measurement

- One laptop, one run per engine; no repeat runs, so small differences (for example 0.406 vs 0.403)
  are within noise.
- GNHK ground truth covers handwritten words only, so printed words on those pages count as
  hallucination for every engine.
- PP-OCRv6 small alone was measured on the original photo; in the pipeline it reads the preprocessed
  (greyscale, deskewed) image. To be confirmed on the team's own samples.
- English only. Arabic and Turkish handwriting were not measured.
