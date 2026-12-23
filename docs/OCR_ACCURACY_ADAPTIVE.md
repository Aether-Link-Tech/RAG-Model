# Adaptive OCR Evaluation Report

Evaluated **18** images across **7** categories (10 `dev`, 8 `unseen`).

## Summary by Split (Legacy Tesseract vs Adaptive Pipeline)

| Split | Images | Legacy CER | Adaptive CER | Legacy WER | Adaptive WER | Completeness | Hallucination | Reading Order (tau) | Structure F1 | Adaptive p50 (s) | Adaptive p95 (s) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| dev | 10 | 0.162 | 0.035 | 0.195 | 0.022 | 98.8% | 0.9% | 0.90 | 0.41 | 0.42 | 1.29 |
| unseen | 8 | 0.160 | 0.038 | 0.195 | 0.025 | 97.5% | 2.5% | 0.88 | 0.36 | 0.27 | 0.71 |

## Breakdown by Category

| Category | Images | Legacy CER | Adaptive CER | Legacy WER | Adaptive WER | Structure F1 | Reading Order | Fallback Used |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| decorative | 2 | 0.034 | 0.056 | 0.118 | 0.074 | 0.42 | 1.00 | 0/2 |
| degraded | 5 | 0.051 | 0.000 | 0.056 | 0.000 | 0.27 | 1.00 | 0/5 |
| multi_column | 2 | 0.535 | 0.000 | 0.674 | 0.000 | 0.00 | 1.00 | 0/2 |
| printed | 3 | 0.077 | 0.000 | 0.082 | 0.000 | 0.47 | 0.99 | 0/3 |
| receipt | 2 | 0.000 | 0.034 | 0.000 | 0.034 | 0.23 | 1.00 | 0/2 |
| screenshot | 2 | 0.000 | 0.000 | 0.000 | 0.000 | 0.45 | 1.00 | 0/2 |
| table | 2 | 0.634 | 0.235 | 0.700 | 0.100 | 1.00 | 0.00 | 0/2 |

## Per-Image Results

| ID | Category | Split | Legacy CER | Adaptive CER | Legacy WER | Adaptive WER | Structure F1 | Engines | Time (s) |
|---|---|---|---:|---:|---:|---:|---:|---|---:|
| regression_university_assignment | printed | dev | 0.075 | 0.001 | 0.107 | 0.000 | 0.71 | tesseract:11 | 1.18 |
| regression_wedding_invitation | decorative | dev | 0.069 | 0.111 | 0.235 | 0.147 | 0.50 | tesseract:6 | 0.54 |
| printed_clean_dev | printed | dev | 0.000 | 0.000 | 0.000 | 0.000 | 0.44 | tesseract:6 | 0.27 |
| printed_highlighted_unseen | printed | unseen | 0.157 | 0.000 | 0.138 | 0.000 | 0.25 | tesseract:6 | 0.28 |
| table_ruled_dev | table | dev | 0.677 | 0.167 | 0.667 | 0.000 | 1.00 | tesseract:1 | 0.76 |
| table_invoice_unseen | table | unseen | 0.591 | 0.303 | 0.733 | 0.200 | 1.00 | tesseract:1 | 0.71 |
| multicolumn_dev | multi_column | dev | 0.544 | 0.000 | 0.658 | 0.000 | 0.00 | tesseract:8 | 0.26 |
| multicolumn_unseen | multi_column | unseen | 0.526 | 0.000 | 0.690 | 0.000 | 0.00 | tesseract:8 | 0.25 |
| receipt_dev | receipt | dev | 0.000 | 0.069 | 0.000 | 0.069 | 0.18 | tesseract:10 | 0.62 |
| receipt_unseen | receipt | unseen | 0.000 | 0.000 | 0.000 | 0.000 | 0.29 | tesseract:6 | 0.15 |
| screenshot_dark_dev | screenshot | dev | 0.000 | 0.000 | 0.000 | 0.000 | 0.40 | tesseract:4 | 0.16 |
| screenshot_dark_unseen | screenshot | unseen | 0.000 | 0.000 | 0.000 | 0.000 | 0.50 | tesseract:3 | 0.18 |
| decorative_poster_unseen | decorative | unseen | 0.000 | 0.000 | 0.000 | 0.000 | 0.33 | tesseract:5 | 0.50 |
| degraded_skew_dev | degraded | dev | 0.252 | 0.000 | 0.281 | 0.000 | 0.29 | tesseract:5 | 0.31 |
| degraded_blur_dev | degraded | dev | 0.000 | 0.000 | 0.000 | 0.000 | 0.29 | tesseract:5 | 0.25 |
| degraded_noise_dev | degraded | dev | 0.000 | 0.000 | 0.000 | 0.000 | 0.25 | tesseract:6 | 1.29 |
| degraded_low_res_unseen | degraded | unseen | 0.005 | 0.000 | 0.000 | 0.000 | 0.29 | tesseract:5 | 0.18 |
| degraded_low_contrast_unseen | degraded | unseen | 0.000 | 0.000 | 0.000 | 0.000 | 0.25 | tesseract:6 | 0.28 |

## Supported Capabilities & Known Limitations

- **Architecture:** In production, `parser-sandbox` extracts document layout and embedded/standalone images only, and `rag_whisper` runs the adaptive OCR pipeline (Tesseract + RapidOCR, no Florence-2) over HTTP (`POST /ocr`).
- **Supported:** Printed documents, colored/highlighted headings, multi-column layouts, ruled tables, receipts/invoices, dark-mode screenshots, skewed/low-res/noisy/low-contrast images, and English/Arabic (`eng`, `ara`).
- **Known limitations:** Heavy calligraphy/cursive script (such as decorative wedding invitations) and unconstrained handwriting still exhibit higher CER with Tesseract/RapidOCR.
- **Tables:** Borderless tables without ruling lines are treated as text blocks rather than grid tables.
