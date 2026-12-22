# OCR Accuracy Report (FR-062 — Historical Baseline)

> [!NOTE]
> This report records the original FR-062 baseline (in-process Florence-2 + RapidOCR). The current production OCR architecture extracts images in `parser-sandbox` only and runs the adaptive OCR pipeline (Tesseract + RapidOCR, no Florence-2) in the `rag_whisper` container. See `docs/OCR_ACCURACY_ADAPTIVE.md` for current evaluation results.

Originally generated on the 20-document test set in `backend/tests/fixtures/ocr/` (10 PDF + 10 DOCX, synthetic text, no personal data).

Character accuracy = 1 − edit distance / ground-truth length, case-insensitive with whitespace collapsed. "Low" images are degraded on purpose: smaller grey text, ±2.5° rotation, blur, salt noise and JPEG quality 25.

## Summary

| Image quality | Images | Mean character accuracy | Target | Result |
|---|---|---|---|---|
| clean | 14 | 99.6% | ≥ 90% | met |
| low | 16 | 99.9% | ≥ 70% | met |

OCR engine(s) used: florence-2-base. CPU only. Total OCR time 80 s for 30 images (4.0 s per document; budget 30 s per document).

## Per document

| Document | Quality | Images | Accuracy | OCR time (s) |
|---|---|---|---|---|
| ocr_pdf_01_clean.pdf | clean | 1 | 100.0% | 14.7 |
| ocr_pdf_02_clean.pdf | clean | 2 | 100.0% | 4.5 |
| ocr_pdf_03_clean.pdf | clean | 1 | 100.0% | 2.3 |
| ocr_pdf_04_clean.pdf | clean | 2 | 100.0% | 4.3 |
| ocr_pdf_05_clean.pdf | clean | 1 | 100.0% | 2.3 |
| ocr_pdf_06_low.pdf | low | 2 | 100.0% | 4.1 |
| ocr_pdf_07_low.pdf | low | 1 | 100.0% | 2.3 |
| ocr_pdf_08_low.pdf | low | 2 | 98.8% | 4.4 |
| ocr_pdf_09_low.pdf | low | 1 | 100.0% | 2.3 |
| ocr_pdf_10_low.pdf | low | 2 | 100.0% | 4.2 |
| ocr_docx_01_clean.docx | clean | 1 | 100.0% | 2.3 |
| ocr_docx_02_clean.docx | clean | 2 | 100.0% | 4.6 |
| ocr_docx_03_clean.docx | clean | 1 | 100.0% | 2.4 |
| ocr_docx_04_clean.docx | clean | 2 | 97.0% | 4.1 |
| ocr_docx_05_clean.docx | clean | 1 | 100.0% | 2.3 |
| ocr_docx_06_low.docx | low | 2 | 100.0% | 4.2 |
| ocr_docx_07_low.docx | low | 1 | 100.0% | 2.2 |
| ocr_docx_08_low.docx | low | 2 | 100.0% | 4.1 |
| ocr_docx_09_low.docx | low | 1 | 100.0% | 2.3 |
| ocr_docx_10_low.docx | low | 2 | 100.0% | 4.0 |

## Limitations

- The test images are single printed lines in a standard font. Real scans (handwriting, multi-column pages, tables, stamps, heavy skew or low resolution) will score lower; add such samples to the test set when real, non-confidential documents are available.
- The degradations used for "low" images did not reduce Florence-2's accuracy much, so the low-quality set is easier than real poor scans and should be made harder.
- The first document includes model loading time; later documents show the steady-state speed.

## Per image

| Document | Image | Expected | OCR output | Confidence | Accuracy |
|---|---|---|---|---|---|
| ocr_pdf_01_clean.pdf | 1 | Quarterly revenue grew twelve percent | Quarterly revenue grew twelve percent | 0.99 | 100.0% |
| ocr_pdf_02_clean.pdf | 1 | Submit expense reports by Friday | Submit expense reports by Friday | 0.98 | 100.0% |
| ocr_pdf_02_clean.pdf | 2 | The server room door must stay locked | The server room door must stay locked | 0.99 | 100.0% |
| ocr_pdf_03_clean.pdf | 1 | Annual safety training starts in March | Annual safety training starts in March | 0.99 | 100.0% |
| ocr_pdf_04_clean.pdf | 1 | Backup jobs run every night at two | Backup jobs run every night at two | 0.98 | 100.0% |
| ocr_pdf_04_clean.pdf | 2 | Visitors must sign in at reception | Visitors must sign in at reception | 0.99 | 100.0% |
| ocr_pdf_05_clean.pdf | 1 | The new policy applies to all teams | The new policy applies to all teams | 1.00 | 100.0% |
| ocr_pdf_06_low.pdf | 1 | Project deadline moved to next Monday | Project deadline moved to next Monday | 0.99 | 100.0% |
| ocr_pdf_06_low.pdf | 2 | Customer support hours are nine to five | Customer support hours are nine to five | 0.96 | 100.0% |
| ocr_pdf_07_low.pdf | 1 | Recycle paper in the blue containers | Recycle paper in the blue containers | 0.98 | 100.0% |
| ocr_pdf_08_low.pdf | 1 | Meeting notes are shared after each call | Meeting notes are shared after each call | 0.98 | 100.0% |
| ocr_pdf_08_low.pdf | 2 | Invoices above five thousand need approval | Invoces above five thousand need approval | 0.89 | 97.6% |
| ocr_pdf_09_low.pdf | 1 | Update your password every ninety days | Update your password every ninety days | 0.99 | 100.0% |
| ocr_pdf_10_low.pdf | 1 | The library closes early on holidays | The library closes early on holidays | 0.99 | 100.0% |
| ocr_pdf_10_low.pdf | 2 | Lab results are reviewed within two days | Lab results are reviewed within two days | 0.98 | 100.0% |
| ocr_docx_01_clean.docx | 1 | Parking permits renew in September | Parking permits renew in September | 0.98 | 100.0% |
| ocr_docx_02_clean.docx | 1 | All laptops must use disk encryption | All laptops must use disk encryption | 0.99 | 100.0% |
| ocr_docx_02_clean.docx | 2 | Board meeting is held on the first Tuesday | Board meeting is held on the first Tuesday | 0.99 | 100.0% |
| ocr_docx_03_clean.docx | 1 | Report broken equipment to facilities | Report broken equipment to facilities | 0.99 | 100.0% |
| ocr_docx_04_clean.docx | 1 | Travel requests need manager approval | Travel requests need manager approval | 0.96 | 100.0% |
| ocr_docx_04_clean.docx | 2 | Cafeteria menu changes every week | Cateria menu changes every week | 0.96 | 93.9% |
| ocr_docx_05_clean.docx | 1 | Emergency exits are marked in green | Emergency exits are marked in green | 0.99 | 100.0% |
| ocr_docx_06_low.docx | 1 | Printer toner is stored in room four | Printer toner is stored in room four | 0.95 | 100.0% |
| ocr_docx_06_low.docx | 2 | The audit covers the last fiscal year | The audit covers the last fiscal year | 0.99 | 100.0% |
| ocr_docx_07_low.docx | 1 | Sales targets are reviewed each quarter | Sales targets are reviewed each quarter | 0.97 | 100.0% |
| ocr_docx_08_low.docx | 1 | New staff receive badges on day one | New staff receive badges on day one | 0.99 | 100.0% |
| ocr_docx_08_low.docx | 2 | Archive old files after five years | Archive old files after five years | 0.96 | 100.0% |
| ocr_docx_09_low.docx | 1 | Network maintenance is planned for Sunday | Network maintenance is planned for Sunday | 0.98 | 100.0% |
| ocr_docx_10_low.docx | 1 | Fire drills happen twice a year | Fire drills happen twice a year | 0.98 | 100.0% |
| ocr_docx_10_low.docx | 2 | Feedback forms close at the end of May | Feedback forms close at the end of May | 0.98 | 100.0% |

## Fallback engine: RapidOCR (AL-283)

When Florence-2 cannot load, fails on an image, reads nothing, or is less confident than
`OCR_FALLBACK_MIN_CONFIDENCE` (0.5), the image is read by RapidOCR (PaddleOCR detection and
recognition models in ONNX, Apache-2.0). Its models ship inside the Python wheel (~15 MB), so it
needs no download at run time and works offline. It loads in ~0.5 s (Florence-2: ~14 s). The
better of the two results is kept, and everything stays within the 30 s per-document budget.

Same 30 images and metric, measured with `python backend/tests/fixtures/ocr/evaluate_fallback.py`:

| Image quality | Images | Florence-2 (primary) | RapidOCR (fallback) | Target |
| --- | --- | --- | --- | --- |
| clean | 14 | 99.6% | 97.9% | ≥ 90% |
| low | 16 | 99.9% | 96.7% | ≥ 70% |

RapidOCR: 3.4 s per image on CPU (measured while the machine was also building an image).
Detected text boxes are put in reading order (top to bottom, left to right within a line).
Florence-2 stays the primary engine because it is more accurate.
