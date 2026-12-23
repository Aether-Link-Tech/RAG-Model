// /admin/chromadb — Landing-page-inspired monochrome frosted-glass redesign
import { useCallback, useEffect, useRef, useState } from 'react';
import { Plug, RefreshCw } from 'lucide-react';
import OcrOutcomesPanel from '@/components/admin/OcrOutcomesPanel';
import {
  ChromaCollectionsTab,
  type KindFilter,
} from '@/components/admin/chromadb/ChromaCollectionsTab';
import { ChromaConfigTab } from '@/components/admin/chromadb/ChromaConfigTab';
import { ChromaIntegrityTab } from '@/components/admin/chromadb/ChromaIntegrityTab';
import { CollectionInspectorDrawer } from '@/components/admin/chromadb/CollectionInspectorDrawer';
import { DeleteCollectionDialog } from '@/components/admin/chromadb/DeleteCollectionDialog';
import { GlassErrorBanner, GlassToolbar } from '@/components/glass';
import { Toaster } from '@/components/ui/toaster';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import {
  deleteChromaCollection,
  getChromaCollectionDetail,
  getChromaCollections,
  getChromaIntegrity,
  getChromaStatus,
  reconnectChroma,
} from '@/services/adminService';
import { getErrorMessage } from '@/services/api';
import { relativeTime } from '@/utils/format';
import type {
  ChromaCollectionDetail,
  ChromaCollectionsResponse,
  ChromaCollectionSummary,
  ChromaConnectionStatus,
  ChromaIntegrityReport,
  ChromaStatus,
} from '@/types';

type TabKey = 'collections' | 'configuration' | 'integrity' | 'ocr';

const STATUS_DOT: Record<ChromaConnectionStatus, { label: string; dot: string; text: string }> = {
  connected: {
    label: 'Connected',
    dot: 'bg-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-400',
  },
  unhealthy: {
    label: 'Unhealthy',
    dot: 'bg-amber-500',
    text: 'text-amber-700 dark:text-amber-400',
  },
  not_reachable: {
    label: 'Unreachable',
    dot: 'bg-red-500',
    text: 'text-red-700 dark:text-red-400',
  },
};

export default function ChromaDbAdminPage() {
  const { toast } = useToast();
  const [tab, setTab] = useState<TabKey>('collections');

  // Status
  const [status, setStatus] = useState<ChromaStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [reconnecting, setReconnecting] = useState(false);

  // Collections
  const [kindFilter, setKindFilter] = useState<KindFilter>('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [collections, setCollections] = useState<ChromaCollectionsResponse | null>(null);
  const [collectionsLoading, setCollectionsLoading] = useState(true);
  const [collectionsError, setCollectionsError] = useState('');

  // Slide-over Drawer Inspector
  const [inspectTarget, setInspectTarget] = useState<ChromaCollectionSummary | null>(null);
  const [inspectDetail, setInspectDetail] = useState<ChromaCollectionDetail | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState('');

  // AlertDialog Delete
  const [deleteTarget, setDeleteTarget] = useState<ChromaCollectionSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Integrity
  const [integrity, setIntegrity] = useState<ChromaIntegrityReport | null>(null);
  const [integrityLoading, setIntegrityLoading] = useState(false);
  const [integrityError, setIntegrityError] = useState('');
  const integrityLoadedRef = useRef(false);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError('');
    try {
      setStatus(await getChromaStatus());
    } catch (err) {
      setStatusError(getErrorMessage(err, 'Could not load ChromaDB status.'));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadCollections = useCallback(async () => {
    setCollectionsLoading(true);
    setCollectionsError('');
    try {
      setCollections(await getChromaCollections({ kind: kindFilter, q: debouncedQuery }));
    } catch (err) {
      setCollectionsError(getErrorMessage(err, 'Could not load ChromaDB collections.'));
    } finally {
      setCollectionsLoading(false);
    }
  }, [kindFilter, debouncedQuery]);

  const loadIntegrity = useCallback(async () => {
    setIntegrityLoading(true);
    setIntegrityError('');
    try {
      setIntegrity(await getChromaIntegrity());
      integrityLoadedRef.current = true;
    } catch (err) {
      setIntegrityError(getErrorMessage(err, 'Could not load integrity report.'));
    } finally {
      setIntegrityLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (name: string) => {
    setInspectLoading(true);
    setInspectError('');
    setInspectDetail(null);
    try {
      setInspectDetail(await getChromaCollectionDetail(name));
    } catch (err) {
      setInspectError(getErrorMessage(err, 'Could not load collection details.'));
    } finally {
      setInspectLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections]);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(searchInput), 250);
    return () => clearTimeout(id);
  }, [searchInput]);

  useEffect(() => {
    if (tab === 'integrity' && !integrityLoadedRef.current) {
      void loadIntegrity();
    }
  }, [tab, loadIntegrity]);

  async function handleRefreshAll() {
    const tasks: Promise<unknown>[] = [loadStatus(), loadCollections()];
    if (tab === 'integrity' || integrityLoadedRef.current) tasks.push(loadIntegrity());
    await Promise.all(tasks);
  }

  async function handleReconnect() {
    setReconnecting(true);
    setStatusError('');
    try {
      const next = await reconnectChroma();
      setStatus(next);
      toast({
        title: 'Reconnected to ChromaDB',
        description: `Status: ${next.status}${next.latency_ms != null ? ` (${next.latency_ms} ms)` : ''}`,
      });
      void loadCollections();
    } catch (err) {
      const msg = getErrorMessage(err, 'Could not reconnect to ChromaDB.');
      setStatusError(msg);
      toast({ title: 'Reconnect failed', description: msg, variant: 'destructive' });
    } finally {
      setReconnecting(false);
    }
  }

  function openInspector(item: ChromaCollectionSummary) {
    setInspectTarget(item);
    void loadDetail(item.name);
  }

  function closeInspector() {
    setInspectTarget(null);
    setInspectDetail(null);
    setInspectError('');
  }

  function openDelete(item: ChromaCollectionSummary) {
    setDeleteError('');
    setDeleteTarget(item);
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const res = await deleteChromaCollection(deleteTarget.name);
      toast({
        title: 'Collection deleted',
        description: res.message || `Removed ${deleteTarget.name}.`,
      });
      setDeleteTarget(null);
      await Promise.all([loadStatus(), loadCollections()]);
    } catch (err) {
      const msg = getErrorMessage(err, `Could not delete collection ${deleteTarget.name}.`);
      setDeleteError(msg);
      toast({ title: 'Delete failed', description: msg, variant: 'destructive' });
    } finally {
      setDeleting(false);
    }
  }

  const busy = statusLoading || collectionsLoading || reconnecting;
  const connMeta = status ? STATUS_DOT[status.status] : null;
  const statusUnavailable = !status && (statusLoading || Boolean(statusError));
  const totalVectors = status?.total_vectors ?? 0;
  const publicVectors = status?.public_vectors ?? 0;
  const privateVectors = status?.private_vectors ?? 0;
  const collectionCount = status?.collection_count ?? collections?.total ?? 0;
  const unknownCount = status?.unknown_collections ?? 0;
  const publicPct = totalVectors > 0 ? Math.round((publicVectors / totalVectors) * 100) : 0;
  const privatePct = totalVectors > 0 ? 100 - publicPct : 0;

  const tabs: { id: TabKey; label: string; count?: number }[] = [
    { id: 'collections', label: 'Collections', count: collectionCount },
    { id: 'configuration', label: 'Configuration' },
    { id: 'integrity', label: 'Integrity' },
    { id: 'ocr', label: 'OCR Outcomes' },
  ];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-8 pb-12">
      {/* Floating frosted glass pill toolbar (shared GlassToolbar) */}
      <GlassToolbar
        left={
          <>
            <span className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-white">
              ChromaDB
            </span>
            {connMeta && (
              <span
                data-testid="chroma-status-badge"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border border-black/[0.07] bg-black/[0.03] px-2.5 py-0.5 text-[11px] font-medium dark:border-white/10 dark:bg-white/5',
                  connMeta.text
                )}
              >
                <span className={cn('size-1.5 rounded-full', connMeta.dot)} aria-hidden="true" />
                {connMeta.label}
              </span>
            )}
            {status?.latency_ms != null && (
              <span className="hidden font-mono text-[11px] tabular-nums text-zinc-500 sm:inline dark:text-zinc-400">
                {status.latency_ms} ms
              </span>
            )}
          </>
        }
        center={
          <nav role="tablist" aria-label="ChromaDB sections" className="flex items-center gap-0.5">
            {tabs.map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                    active
                      ? 'bg-zinc-950 text-white shadow-xs dark:bg-white dark:text-zinc-950'
                      : 'text-zinc-600 hover:bg-black/5 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-white'
                  )}
                >
                  <span>{item.label}</span>
                  {typeof item.count === 'number' && (
                    <span
                      className={cn(
                        'font-mono text-[10px] tabular-nums',
                        active
                          ? 'text-white/75 dark:text-zinc-950/65'
                          : 'text-zinc-400 dark:text-zinc-500'
                      )}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        }
        right={
          <>
            <button
              type="button"
              disabled={busy}
              aria-label="Refresh ChromaDB status and collections"
              onClick={() => void handleRefreshAll()}
              className="inline-flex h-8 min-h-10 min-w-10 items-center justify-center gap-1.5 rounded-full border border-black/10 bg-white/75 px-3 text-xs font-medium text-zinc-900 backdrop-blur-sm transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-white active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8 sm:min-w-0 motion-reduce:transition-none dark:border-white/12 dark:bg-white/5 dark:text-zinc-100 dark:hover:bg-white/10"
            >
              <RefreshCw
                className={cn('size-3.5 motion-reduce:animate-none', busy && 'animate-spin')}
                aria-hidden="true"
              />
              <span className="hidden md:inline">Refresh</span>
            </button>
            <button
              type="button"
              disabled={reconnecting}
              onClick={() => void handleReconnect()}
              className="inline-flex h-8 min-h-10 items-center gap-1.5 rounded-full bg-zinc-950 px-3.5 text-xs font-medium text-white transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-zinc-800 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8 motion-reduce:transition-none dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200"
            >
              <Plug className="size-3.5" aria-hidden="true" />
              <span>{reconnecting ? 'Connecting…' : 'Reconnect'}</span>
            </button>
          </>
        }
      />

      {/* Connection error */}
      {statusError && <GlassErrorBanner message={statusError} />}

        {/* Quiet open-canvas hero telemetry (no boxy 4-card KPI row) */}
        <section aria-label="Vector inventory summary" className="space-y-4 px-1">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.14em] text-zinc-500 dark:text-zinc-400">
                Vector Inventory
              </p>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h1 className="text-4xl font-bold tracking-[-0.04em] tabular-nums text-zinc-950 sm:text-5xl dark:text-white">
                  {statusUnavailable ? (statusLoading ? '…' : '—') : totalVectors.toLocaleString()}
                </h1>
                <span className="text-sm text-zinc-500 dark:text-zinc-400">
                  indexed vectors across {statusUnavailable ? (statusLoading ? '…' : '—') : collectionCount}{' '}
                  collection{!statusUnavailable && collectionCount === 1 ? '' : 's'}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-4 text-xs text-zinc-500 dark:text-zinc-400">
              {unknownCount > 0 && (
                <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                  {unknownCount} unknown
                </span>
              )}
              {status?.checked_at && (
                <span>Checked {relativeTime(status.checked_at)}</span>
              )}
            </div>
          </div>

          {/* Hairline proportional split bar */}
          <div className="space-y-2">
            <div
              className="flex h-1.5 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10"
              role="img"
              aria-label={`Vector split: ${publicPct}% public, ${privatePct}% private`}
            >
              {publicPct > 0 && (
                <div
                  className="h-full bg-emerald-500 transition-[width] duration-300 ease-[var(--ease-out)] motion-reduce:transition-none"
                  style={{ width: `${publicPct}%` }}
                />
              )}
              {privatePct > 0 && (
                <div
                  className="h-full bg-zinc-950 transition-[width] duration-300 ease-[var(--ease-out)] motion-reduce:transition-none dark:bg-white"
                  style={{ width: `${privatePct}%` }}
                />
              )}
            </div>
            <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
              <span className="inline-flex items-center gap-2">
                <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                <strong className="font-mono font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                  {publicVectors.toLocaleString()}
                </strong>
                public ({publicPct}%)
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="size-1.5 rounded-full bg-zinc-950 dark:bg-white" aria-hidden="true" />
                <strong className="font-mono font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                  {privateVectors.toLocaleString()}
                </strong>
                private ({privatePct}%)
              </span>
            </div>
          </div>
        </section>

        {/* Tab content */}
        <main role="tabpanel">
          {tab === 'collections' && (
            <ChromaCollectionsTab
              items={collections?.items ?? []}
              loading={collectionsLoading}
              error={collectionsError}
              kindFilter={kindFilter}
              searchQuery={searchInput}
              totalVectors={totalVectors}
              onKindFilterChange={setKindFilter}
              onSearchChange={setSearchInput}
              onInspect={openInspector}
              onDelete={openDelete}
              onRetry={() => void loadCollections()}
            />
          )}
          {tab === 'configuration' && (
            <ChromaConfigTab status={status} loading={statusLoading} />
          )}
          {tab === 'integrity' && (
            <ChromaIntegrityTab
              report={integrity}
              loading={integrityLoading}
              error={integrityError}
              onRetry={() => void loadIntegrity()}
            />
          )}
          {tab === 'ocr' && <OcrOutcomesPanel />}
        </main>

      {/* Slide-over Drawer Inspector */}
      <CollectionInspectorDrawer
        target={inspectTarget}
        detail={inspectDetail}
        loading={inspectLoading}
        error={inspectError}
        onClose={closeInspector}
        onRetry={(name) => void loadDetail(name)}
      />

      {/* AlertDialog Deletion */}
      <DeleteCollectionDialog
        target={deleteTarget}
        deleting={deleting}
        error={deleteError}
        onCancel={() => !deleting && setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />

      <Toaster />
    </div>
  );
}
