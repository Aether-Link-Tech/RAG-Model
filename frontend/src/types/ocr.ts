import type { Document, DocumentStatus, DocumentVisibility } from './document';

/**
 * Optional OCR accuracy/telemetry fields that a backend may attach once the
 * adaptive OCR pipeline exposes per-document metrics. Every field is optional
 * and nullable so the UI renders honest "unavailable" states when absent.
 */
export interface OcrAccuracyMetrics {
  /** Recognized engine identifier (e.g. "paddleocr", "tesseract", "native"). */
  ocr_engine?: string | null;
  /** Pipeline routing mode selected for this file (e.g. "native", "ocr", "hybrid"). */
  ocr_mode?: string | null;
  /** Total pages in the source document. */
  page_count?: number | null;
  /** Number of pages that actually went through OCR. */
  ocr_pages?: number | null;
  /** Mean OCR confidence score in [0, 1]. */
  ocr_confidence?: number | null;
  /** Character Error Rate in [0, 1], if ground-truth evaluation was run. */
  cer?: number | null;
  /** Word Error Rate in [0, 1], if ground-truth evaluation was run. */
  wer?: number | null;
  /** Total OCR / extraction latency in milliseconds. */
  processing_ms?: number | null;
  /** Count of embedded images skipped by OCR (if reported). */
  skipped_images?: number | null;
}

/**
 * A Document record optionally enriched with backend-reported OCR telemetry.
 * When telemetry is absent, only real Document fields (status, error_message,
 * mime_type, file_size, timestamps) are shown.
 */
export type DocumentWithOcr = Document & Partial<OcrAccuracyMetrics>;

export type OcrOutcomeBucket = 'indexed' | 'processing' | 'queued' | 'failed';

export interface FileOcrOutcomeRow {
  id: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  visibility: DocumentVisibility;
  status: DocumentStatus;
  outcome: OcrOutcomeBucket;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string | null;
  metricsAvailable: boolean;
  engine: string | null;
  mode: string | null;
  pageCount: number | null;
  ocrPages: number | null;
  confidence: number | null;
  cer: number | null;
  wer: number | null;
  processingMs: number | null;
  skippedImages: number | null;
}

export interface OcrOutcomesSummary {
  totalFiles: number;
  indexedCount: number;
  processingCount: number;
  queuedCount: number;
  failedCount: number;
  /** True only if at least one document includes a backend-reported OCR metric. */
  accuracyMetricsAvailable: boolean;
  /** Mean confidence across files with numeric ocr_confidence; null if none. */
  avgConfidence: number | null;
  /** Mean CER across files with numeric cer; null if none. */
  avgCer: number | null;
  /** Mean WER across files with numeric wer; null if none. */
  avgWer: number | null;
  /** Count of files that have at least one numeric OCR accuracy metric. */
  measuredFilesCount: number;
}

function toOutcomeBucket(status: DocumentStatus): OcrOutcomeBucket {
  if (status === 'indexed') return 'indexed';
  if (status === 'processing') return 'processing';
  if (status === 'failed') return 'failed';
  return 'queued';
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonEmptyStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function toFileOcrOutcomeRow(doc: DocumentWithOcr): FileOcrOutcomeRow {
  const engine = nonEmptyStringOrNull(doc.ocr_engine);
  const mode = nonEmptyStringOrNull(doc.ocr_mode);
  const pageCount = finiteOrNull(doc.page_count);
  const ocrPages = finiteOrNull(doc.ocr_pages);
  const confidence = finiteOrNull(doc.ocr_confidence);
  const cer = finiteOrNull(doc.cer);
  const wer = finiteOrNull(doc.wer);
  const processingMs = finiteOrNull(doc.processing_ms);
  const skippedImages = finiteOrNull(doc.skipped_images);

  const metricsAvailable =
    engine !== null ||
    mode !== null ||
    pageCount !== null ||
    ocrPages !== null ||
    confidence !== null ||
    cer !== null ||
    wer !== null ||
    processingMs !== null ||
    skippedImages !== null;

  return {
    id: doc.id,
    filename: doc.filename,
    mimeType: doc.mime_type,
    fileSize: doc.file_size,
    visibility: doc.visibility,
    status: doc.status,
    outcome: toOutcomeBucket(doc.status),
    errorMessage: doc.error_message,
    createdAt: doc.created_at,
    updatedAt: doc.updated_at,
    metricsAvailable,
    engine,
    mode,
    pageCount,
    ocrPages,
    confidence,
    cer,
    wer,
    processingMs,
    skippedImages,
  };
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function summarizeOcrOutcomes(rows: FileOcrOutcomeRow[]): OcrOutcomesSummary {
  let indexedCount = 0;
  let processingCount = 0;
  let queuedCount = 0;
  let failedCount = 0;
  let measuredFilesCount = 0;
  const confidences: number[] = [];
  const cers: number[] = [];
  const wers: number[] = [];

  for (const row of rows) {
    if (row.outcome === 'indexed') indexedCount += 1;
    else if (row.outcome === 'processing') processingCount += 1;
    else if (row.outcome === 'failed') failedCount += 1;
    else queuedCount += 1;

    if (row.confidence !== null) confidences.push(row.confidence);
    if (row.cer !== null) cers.push(row.cer);
    if (row.wer !== null) wers.push(row.wer);
    if (row.confidence !== null || row.cer !== null || row.wer !== null) {
      measuredFilesCount += 1;
    }
  }

  return {
    totalFiles: rows.length,
    indexedCount,
    processingCount,
    queuedCount,
    failedCount,
    accuracyMetricsAvailable: measuredFilesCount > 0,
    avgConfidence: average(confidences),
    avgCer: average(cers),
    avgWer: average(wers),
    measuredFilesCount,
  };
}
