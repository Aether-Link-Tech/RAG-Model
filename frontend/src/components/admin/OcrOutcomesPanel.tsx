// Per-file OCR processing outcomes & accuracy analysis panel for admins.
// Uses real Document fields from GET /api/v1/documents and renders honest
// unavailable states when backend OCR accuracy telemetry is not yet provided.
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileScan,
  FileText,
  Image as ImageIcon,
  Info,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import { LineChart } from '@/components/al-edrisy/line-chart';
import {
  GlassEmptyState,
  GlassErrorBanner,
  GlassFilterPills,
  GlassSearchInput,
  type GlassFilterOption,
} from '@/components/glass';
import { getErrorMessage } from '@/services/api';
import { listDocuments } from '@/services/documentService';
import { formatDate, relativeTime } from '@/utils/format';
import { cn } from '@/lib/utils';
import {
  summarizeOcrOutcomes,
  toFileOcrOutcomeRow,
  type DocumentWithOcr,
  type FileOcrOutcomeRow,
  type OcrOutcomeBucket,
} from '@/types/ocr';

type OutcomeFilter = 'all' | OcrOutcomeBucket;

const OUTCOME_BADGE: Record<OcrOutcomeBucket, { label: string; className: string }> = {
  indexed: {
    label: 'Indexed',
    className:
      'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
  },
  processing: {
    label: 'Processing',
    className:
      'bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  queued: {
    label: 'Queued',
    className:
      'bg-black/[0.06] text-zinc-600 dark:bg-white/10 dark:text-zinc-300',
  },
  failed: {
    label: 'Failed',
    className:
      'bg-red-500/12 text-red-700 dark:text-red-400',
  },
};

function formatPercent(value: number | null): string {
  if (value === null) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

function formatDurationMs(value: number | null): string {
  if (value === null) return '—';
  if (value < 1000) return `${Math.round(value)} ms`;
  return `${(value / 1000).toFixed(2)} s`;
}

function OutcomeIcon({ outcome }: { outcome: OcrOutcomeBucket }) {
  if (outcome === 'indexed') return <CheckCircle2 className="size-3.5" aria-hidden="true" />;
  if (outcome === 'processing') return <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />;
  if (outcome === 'failed') return <XCircle className="size-3.5" aria-hidden="true" />;
  return <Clock className="size-3.5" aria-hidden="true" />;
}

function FileTypeIcon({ mimeType }: { mimeType: string }) {
  if (mimeType.startsWith('image/')) return <ImageIcon className="size-4" aria-hidden="true" />;
  return <FileText className="size-4" aria-hidden="true" />;
}

export default function OcrOutcomesPanel() {
  const [rows, setRows] = useState<FileOcrOutcomeRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<OutcomeFilter>('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const docs = (await listDocuments()) as DocumentWithOcr[];
      setRows(docs.map(toFileOcrOutcomeRow));
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load document processing outcomes.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const summary = useMemo(() => summarizeOcrOutcomes(rows ?? []), [rows]);

  const filteredRows = useMemo(() => {
    if (!rows) return [];
    const term = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (filter !== 'all' && row.outcome !== filter) return false;
      if (!term) return true;
      return (
        row.filename.toLowerCase().includes(term) ||
        row.mimeType.toLowerCase().includes(term) ||
        (row.engine ?? '').toLowerCase().includes(term) ||
        (row.errorMessage ?? '').toLowerCase().includes(term)
      );
    });
  }, [rows, filter, search]);

  const indexedPct =
    summary.totalFiles > 0 ? Math.round((summary.indexedCount / summary.totalFiles) * 100) : 0;

  const hasTelemetry =
    summary.avgConfidence !== null || summary.avgCer !== null || summary.avgWer !== null;

  const filterOptions: GlassFilterOption<OutcomeFilter>[] = useMemo(
    () => [
      { id: 'all', label: 'All', count: summary.totalFiles },
      { id: 'indexed', label: 'Indexed', count: summary.indexedCount },
      { id: 'processing', label: 'Processing', count: summary.processingCount },
      { id: 'queued', label: 'Queued', count: summary.queuedCount },
      { id: 'failed', label: 'Failed', count: summary.failedCount },
    ],
    [summary]
  );

  // Only plot confidence trend when the backend actually supplies >= 2 numeric points.
  const confidenceSeries = useMemo(() => {
    if (!rows) return [];
    return rows
      .filter((r) => r.confidence !== null)
      .slice(0, 20)
      .map((r) => ({
        file: r.filename.length > 18 ? `${r.filename.slice(0, 16)}…` : r.filename,
        confidence: Number(((r.confidence ?? 0) * 100).toFixed(1)),
      }));
  }, [rows]);

  return (
    <div className="space-y-6 pb-8">
      {/* Header row */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            OCR Processing Outcomes
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Per-file ingestion results from{' '}
            <code className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
              GET /api/v1/documents
            </code>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex h-8 min-h-10 w-fit items-center gap-1.5 rounded-full border border-black/10 bg-white/75 px-3.5 text-xs font-medium text-zinc-900 backdrop-blur-sm transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-white active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8 motion-reduce:transition-none dark:border-white/12 dark:bg-white/5 dark:text-zinc-100 dark:hover:bg-white/10"
        >
          <RefreshCw
            className={cn('size-3.5 motion-reduce:animate-none', loading && 'animate-spin')}
            aria-hidden="true"
          />
          Refresh outcomes
        </button>
      </div>

      {/* Quiet monochrome telemetry-unavailable pill (no heavy blue box) */}
      {!loading && !error && !hasTelemetry && (
        <div
          data-testid="ocr-metrics-unavailable"
          role="note"
          className="flex items-start gap-2.5 rounded-2xl border border-black/[0.08] bg-white/50 px-4 py-3 text-xs leading-relaxed text-zinc-600 backdrop-blur-md dark:border-white/[0.08] dark:bg-white/[0.03] dark:text-zinc-400"
        >
          <Info className="mt-0.5 size-3.5 shrink-0 text-zinc-400 dark:text-zinc-500" aria-hidden="true" />
          <span>
            <strong className="font-medium text-zinc-900 dark:text-zinc-200">
              OCR accuracy metrics are not yet available.
            </strong>{' '}
            The backend does not currently return confidence, CER, WER, or engine telemetry on{' '}
            <code className="font-mono text-[11px]">GET /api/v1/documents</code>. Showing verified
            per-file ingestion outcomes only.
          </span>
        </div>
      )}

      {/* Single unified open-canvas summary strip (no 6-card KPI row, no blue progress bar) */}
      <section
        aria-label="OCR outcomes summary"
        className="rounded-2xl border border-black/[0.08] bg-white/60 px-6 py-5 backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.03]"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-baseline gap-6">
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Total files
              </div>
              <div data-testid="ocr-total-files" className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-zinc-950 dark:text-white">
                {summary.totalFiles}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Indexed
              </div>
              <div data-testid="ocr-indexed-count" className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                {summary.indexedCount}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Failed
              </div>
              <div
                data-testid="ocr-failed-count"
                className={cn(
                  'mt-0.5 font-mono text-2xl font-bold tabular-nums',
                  summary.failedCount > 0
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-zinc-950 dark:text-white'
                )}
              >
                {summary.failedCount}
              </div>
            </div>

            {hasTelemetry && (
              <>
                <div className="hidden h-8 w-px bg-black/10 sm:block dark:bg-white/10" aria-hidden="true" />
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Avg confidence
                  </div>
                  <div data-testid="ocr-avg-confidence" className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-zinc-950 dark:text-white">
                    {formatPercent(summary.avgConfidence)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Avg CER
                  </div>
                  <div data-testid="ocr-avg-cer" className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-zinc-950 dark:text-white">
                    {formatPercent(summary.avgCer)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Avg WER
                  </div>
                  <div data-testid="ocr-avg-wer" className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-zinc-950 dark:text-white">
                    {formatPercent(summary.avgWer)}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="text-right text-xs text-zinc-500 dark:text-zinc-400">
            <span className="font-mono font-semibold tabular-nums text-zinc-950 dark:text-white">
              {summary.indexedCount}/{summary.totalFiles}
            </span>{' '}
            indexed ({indexedPct}%)
          </div>
        </div>

        {/* Hairline monochrome progress bar */}
        <div
          className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10"
          role="progressbar"
          aria-label="Indexing completion"
          aria-valuenow={indexedPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full bg-zinc-950 transition-[width] duration-300 ease-[var(--ease-out)] motion-reduce:transition-none dark:bg-white"
            style={{ width: `${indexedPct}%` }}
          />
        </div>
      </section>

      {/* Optional real-data confidence trend chart */}
      {confidenceSeries.length >= 2 && (
        <div className="rounded-2xl border border-black/[0.08] bg-white/65 p-5 backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.03]">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Confidence Trend (%)
          </h3>
          <LineChart
            data={confidenceSeries}
            index="file"
            label="Confidence (%)"
            config={{ confidence: { label: 'Confidence %' } }}
            valueFormat={(v) => `${v}%`}
          />
        </div>
      )}

      {/* Search + filter pills */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <GlassSearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search file name, MIME, or error…"
          ariaLabel="Search OCR outcomes"
        />
        <GlassFilterPills
          options={filterOptions}
          value={filter}
          onChange={setFilter}
          ariaLabel="Filter OCR outcomes by status"
        />
      </div>

      {/* Loading */}
      {loading && !rows && (
        <div className="space-y-3">
          <ContentSkeleton className="h-16 w-full rounded-2xl" />
          <ContentSkeleton className="h-16 w-full rounded-2xl" />
          <ContentSkeleton className="h-16 w-full rounded-2xl" />
        </div>
      )}

      {/* Error */}
      {!loading && error && <GlassErrorBanner message={error} onRetry={() => void load()} />}

      {/* Empty */}
      {!loading && !error && filteredRows.length === 0 && (
        <GlassEmptyState
          icon={<FileScan className="size-5" aria-hidden="true" />}
          title={rows && rows.length > 0 ? 'No matching files' : 'No documents uploaded yet'}
          description={
            rows && rows.length > 0
              ? 'Try clearing your search term or switching the status filter pill.'
              : 'Upload documents to track per-file ingestion and OCR outcomes here.'
          }
        />
      )}

      {/* Clean borderless glass file rows (full-width error notes below failed rows) */}
      {!error && filteredRows.length > 0 && (
        <div className="divide-y divide-black/[0.07] border-y border-black/[0.07] dark:divide-white/[0.08] dark:border-white/[0.08]">
          {filteredRows.map((row) => {
            const badge = OUTCOME_BADGE[row.outcome];
            const showRowTelemetry =
              row.engine !== null ||
              row.confidence !== null ||
              row.cer !== null ||
              row.wer !== null ||
              row.processingMs !== null;

            return (
              <div
                key={row.id}
                data-testid="ocr-outcome-row"
                className="px-2 py-4 transition-colors hover:bg-white/55 sm:rounded-xl sm:px-4 dark:hover:bg-white/[0.04]"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  {/* Left: icon, filename, mime/visibility */}
                  <div className="flex min-w-0 items-center gap-3.5">
                    <span
                      className={cn(
                        'flex size-9 shrink-0 items-center justify-center rounded-full border backdrop-blur-sm',
                        row.outcome === 'failed'
                          ? 'border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-400'
                          : row.outcome === 'indexed'
                            ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                            : 'border-black/10 bg-black/[0.04] text-zinc-600 dark:border-white/10 dark:bg-white/10 dark:text-zinc-300'
                      )}
                    >
                      <FileTypeIcon mimeType={row.mimeType} />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-zinc-950 dark:text-zinc-50">
                        {row.filename}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                        <span className="font-mono text-[11px]">{row.mimeType}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{row.visibility}</span>
                        {row.updatedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span title={formatDate(row.updatedAt)}>
                              {relativeTime(row.updatedAt)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: optional real telemetry + outcome pill */}
                  <div className="flex flex-wrap items-center gap-4 sm:shrink-0">
                    {showRowTelemetry && (
                      <div className="flex items-center gap-4 font-mono text-[11px] tabular-nums text-zinc-600 dark:text-zinc-400">
                        {(row.engine || row.mode) && (
                          <span>
                            {[row.engine, row.mode].filter(Boolean).join(' / ')}
                          </span>
                        )}
                        {row.confidence !== null && (
                          <span>Conf {formatPercent(row.confidence)}</span>
                        )}
                        {(row.cer !== null || row.wer !== null) && (
                          <span>
                            CER {formatPercent(row.cer)} / WER {formatPercent(row.wer)}
                          </span>
                        )}
                        {row.processingMs !== null && (
                          <span>{formatDurationMs(row.processingMs)}</span>
                        )}
                      </div>
                    )}

                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium',
                        badge.className
                      )}
                    >
                      <OutcomeIcon outcome={row.outcome} />
                      {badge.label}
                    </span>
                  </div>
                </div>

                {/* Full-width readable error callout (never crushed in a narrow column) */}
                {row.errorMessage && (
                  <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-red-700 sm:ml-12 dark:text-red-300">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>{row.errorMessage}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
