import { useMemo } from 'react';
import { Database, Eye, Globe, Lock, Trash2 } from 'lucide-react';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import {
  GlassEmptyState,
  GlassErrorBanner,
  GlassFilterPills,
  GlassSearchInput,
} from '@/components/glass';
import { CopyButton } from './CopyButton';
import { cn } from '@/lib/utils';
import type { ChromaCollectionKind, ChromaCollectionSummary } from '@/types';

export type KindFilter = '' | ChromaCollectionKind;

const KIND_FILTERS: { id: KindFilter; label: string }[] = [
  { id: '', label: 'All' },
  { id: 'public', label: 'Public' },
  { id: 'private', label: 'Private' },
  { id: 'unknown', label: 'Unknown' },
];

interface ChromaCollectionsTabProps {
  items: ChromaCollectionSummary[];
  loading: boolean;
  error: string;
  kindFilter: KindFilter;
  searchQuery: string;
  totalVectors: number;
  onKindFilterChange: (next: KindFilter) => void;
  onSearchChange: (next: string) => void;
  onInspect: (item: ChromaCollectionSummary) => void;
  onDelete: (item: ChromaCollectionSummary) => void;
  onRetry: () => void;
}

export function ChromaCollectionsTab({
  items,
  loading,
  error,
  kindFilter,
  searchQuery,
  totalVectors,
  onKindFilterChange,
  onSearchChange,
  onInspect,
  onDelete,
  onRetry,
}: ChromaCollectionsTabProps) {
  const maxVectors = useMemo(
    () => Math.max(totalVectors, ...items.map((i) => i.vector_count), 1),
    [items, totalVectors]
  );

  return (
    <div className="space-y-6">
      {/* Minimal search & monochrome pill filter strip */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <GlassSearchInput
          value={searchQuery}
          onChange={onSearchChange}
          placeholder="Filter collections or owner…"
          ariaLabel="Search collections or owner ID"
        />
        <GlassFilterPills
          options={KIND_FILTERS}
          value={kindFilter}
          onChange={onKindFilterChange}
          ariaLabel="Filter collections by kind"
        />
      </div>

      {/* Loading */}
      {loading && items.length === 0 && (
        <div className="space-y-3 py-4">
          <ContentSkeleton className="h-14 w-full rounded-2xl" />
          <ContentSkeleton className="h-14 w-full rounded-2xl" />
          <ContentSkeleton className="h-14 w-full rounded-2xl" />
        </div>
      )}

      {/* Error */}
      {!loading && error && <GlassErrorBanner message={error} onRetry={onRetry} />}

      {/* Empty */}
      {!loading && !error && items.length === 0 && (
        <GlassEmptyState
          icon={<Database className="size-5" aria-hidden="true" />}
          title={kindFilter || searchQuery ? 'No matching collections' : 'No collections found'}
          description={
            kindFilter || searchQuery
              ? 'Try clearing your search or switching the filter pill.'
              : 'ChromaDB returned no collections for this environment.'
          }
        />
      )}

      {/* Clean borderless glass rows with hairline dividers */}
      {!error && items.length > 0 && (
        <div className="divide-y divide-black/[0.07] border-y border-black/[0.07] dark:divide-white/[0.08] dark:border-white/[0.08]">
          {items.map((item) => {
            const sharePct = Math.round((item.vector_count / maxVectors) * 100);
            const isPublic = item.kind === 'public';
            const isPrivate = item.kind === 'private';

            return (
              <div
                key={item.name}
                className="group flex flex-col gap-3 px-2 py-4 transition-colors hover:bg-white/55 sm:flex-row sm:items-center sm:justify-between sm:rounded-xl sm:px-4 dark:hover:bg-white/[0.04]"
              >
                {/* Left: icon, name, owner */}
                <div className="flex min-w-0 items-center gap-3.5">
                  <span
                    className={cn(
                      'flex size-9 shrink-0 items-center justify-center rounded-full border backdrop-blur-sm',
                      isPublic
                        ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : isPrivate
                          ? 'border-black/10 bg-zinc-900/5 text-zinc-700 dark:border-white/10 dark:bg-white/10 dark:text-zinc-200'
                          : 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-400'
                    )}
                    aria-hidden="true"
                  >
                    {isPublic ? (
                      <Globe className="size-4" />
                    ) : isPrivate ? (
                      <Lock className="size-4" />
                    ) : (
                      <Database className="size-4" />
                    )}
                  </span>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-mono text-sm font-medium text-zinc-950 dark:text-zinc-50">
                        {item.name}
                      </span>
                      <span
                        className={cn(
                          'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium capitalize',
                          isPublic
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                            : isPrivate
                              ? 'bg-black/[0.06] text-zinc-700 dark:bg-white/10 dark:text-zinc-300'
                              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        )}
                      >
                        {item.kind}
                      </span>
                      {!item.is_expected && (
                        <span className="inline-flex items-center rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                          Unexpected
                        </span>
                      )}
                    </div>

                    <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="truncate font-mono">
                        {item.owner_user_id ? `owner: ${item.owner_user_id}` : 'Shared workspace collection'}
                      </span>
                      {item.owner_user_id && (
                        <CopyButton value={item.owner_user_id} label="owner ID" className="size-5" />
                      )}
                    </div>
                  </div>
                </div>

                {/* Right: vector count + mini share line + hover-reveal monochrome pills */}
                <div className="flex items-center justify-between gap-6 sm:justify-end">
                  <div className="flex items-center gap-3">
                    <div className="hidden h-1 w-20 overflow-hidden rounded-full bg-black/[0.07] md:block dark:bg-white/10">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-300',
                          isPublic
                            ? 'bg-emerald-500'
                            : 'bg-zinc-900 dark:bg-white'
                        )}
                        style={{ width: `${Math.max(sharePct, 4)}%` }}
                      />
                    </div>
                    <div className="w-20 text-right">
                      <div className="font-mono text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                        {item.vector_count.toLocaleString()}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">vectors</div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 sm:opacity-75 sm:transition-opacity sm:group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => onInspect(item)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full border border-black/10 bg-white/80 px-3 text-xs font-medium text-zinc-900 backdrop-blur-sm transition hover:bg-zinc-950 hover:text-white dark:border-white/12 dark:bg-white/5 dark:text-zinc-100 dark:hover:bg-white dark:hover:text-zinc-950"
                    >
                      <Eye className="size-3.5" aria-hidden="true" />
                      Inspect
                    </button>
                    <button
                      type="button"
                      disabled={isPublic}
                      onClick={() => onDelete(item)}
                      aria-label={`Delete ${item.name}`}
                      title={isPublic ? 'Public collection cannot be deleted' : `Delete ${item.name}`}
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition',
                        isPublic
                          ? 'cursor-not-allowed border-black/5 bg-transparent text-zinc-400 dark:border-white/5 dark:text-zinc-600'
                          : 'border-black/10 bg-transparent text-zinc-600 hover:border-red-500/30 hover:bg-red-500/10 hover:text-red-600 dark:border-white/10 dark:text-zinc-400 dark:hover:border-red-500/40 dark:hover:text-red-400'
                      )}
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      <span className="hidden sm:inline">Delete</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
