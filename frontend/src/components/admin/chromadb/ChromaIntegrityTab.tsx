import { ShieldCheck, Terminal } from 'lucide-react';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import { GlassEmptyState, GlassErrorBanner } from '@/components/glass';
import { formatDate } from '@/utils/format';
import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import type { ChromaIntegrityReport } from '@/types';

const INTEGRITY_CMD = 'docker compose --profile ops up -d integrity-check';

interface ChromaIntegrityTabProps {
  report: ChromaIntegrityReport | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
}

export function ChromaIntegrityTab({ report, loading, error, onRetry }: ChromaIntegrityTabProps) {
  if (loading && !report) {
    return <ContentSkeleton className="h-44 w-full rounded-2xl" />;
  }

  if (error) {
    return <GlassErrorBanner message={error} onRetry={onRetry} />;
  }

  if (!report || !report.available) {
    return (
      <GlassEmptyState
        icon={<Terminal className="size-5" aria-hidden="true" />}
        title="No integrity report available"
        description="Run the cross-layer integrity check job to verify consistency between PostgreSQL metadata, ChromaDB vectors, and files on disk."
        action={
          <div className="inline-flex items-center gap-2 rounded-full border border-black/10 bg-white/80 py-1.5 pr-2 pl-4 font-mono text-xs text-zinc-900 backdrop-blur-sm dark:border-white/10 dark:bg-white/5 dark:text-zinc-100">
            <code>{INTEGRITY_CMD}</code>
            <CopyButton value={INTEGRITY_CMD} label="integrity command" className="size-6 rounded-full" />
          </div>
        }
      />
    );
  }

  const issueCount = report.issues_count ?? report.issues.length;
  const hasCritical = (report.critical_count ?? 0) > 0;
  const summary = report.summary ?? {};
  const docsChecked = summary.documents_checked ?? '—';
  const colsChecked = summary.collections_checked ?? '—';
  const chunksChecked = summary.chunks_checked ?? '—';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-black/[0.08] bg-white/65 px-6 py-4 backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.03]">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              'size-2.5 rounded-full',
              hasCritical ? 'bg-red-500' : issueCount > 0 ? 'bg-amber-500' : 'bg-emerald-500'
            )}
            aria-hidden="true"
          />
          <div>
            <div className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
              {hasCritical
                ? 'Critical isolation issues detected'
                : issueCount > 0
                  ? `${issueCount} warning${issueCount === 1 ? '' : 's'} reported`
                  : 'All layers consistent'}
            </div>
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              {report.generated_at ? `Generated ${formatDate(report.generated_at)}` : 'Latest report'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-6 text-xs text-zinc-500 dark:text-zinc-400">
          <span>
            Docs <strong className="ml-1 font-mono text-zinc-950 tabular-nums dark:text-white">{String(docsChecked)}</strong>
          </span>
          <span>
            Collections <strong className="ml-1 font-mono text-zinc-950 tabular-nums dark:text-white">{String(colsChecked)}</strong>
          </span>
          <span>
            Chunks <strong className="ml-1 font-mono text-zinc-950 tabular-nums dark:text-white">{String(chunksChecked)}</strong>
          </span>
        </div>
      </div>

      {issueCount === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-black/[0.08] bg-white/55 px-6 py-12 text-center backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.02]">
          <ShieldCheck className="size-8 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <h3 className="mt-3 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
            No integrity issues found
          </h3>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            PostgreSQL document records, ChromaDB vectors, and storage files match.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-black/[0.07] border-y border-black/[0.07] dark:divide-white/[0.08] dark:border-white/[0.08]">
          {report.issues.map((issue, idx) => {
            const severity = String(issue.severity ?? 'info');
            const kind = String(issue.kind ?? 'unknown');
            const detail = String(issue.detail ?? '—');
            const location = String(issue.collection ?? issue.path ?? '—');
            return (
              <div
                key={`${kind}-${idx}`}
                className="flex flex-col gap-2 px-3 py-3.5 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium capitalize',
                      severity === 'critical'
                        ? 'bg-red-500/12 text-red-700 dark:text-red-400'
                        : severity === 'warning'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : 'bg-black/[0.06] text-zinc-600 dark:bg-white/10 dark:text-zinc-300'
                    )}
                  >
                    {severity}
                  </span>
                  <span className="font-mono font-medium text-zinc-950 dark:text-zinc-50">{kind}</span>
                  <span className="truncate text-zinc-500 dark:text-zinc-400">{detail}</span>
                </div>
                <span className="shrink-0 font-mono text-zinc-500 dark:text-zinc-400">{location}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
