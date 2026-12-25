// Documents workspace (/documents): Obsidian & Cobalt design system alignment.
// List + detail (FR-009), upload (FR-008/077), collections (FR-012), rename/replace (FR-010),
// delete & bulk actions (FR-011), rejection UX (FR-068).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  CloudUpload,
  Eye,
  FileStack,
  MessageSquarePlus,
  PanelLeft,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import UploadPanel from '../components/UploadPanel';
import DocumentDrawer from '../components/DocumentDrawer';
import CollectionsBar, { type CollectionFilter } from '../components/CollectionsBar';
import {
  GlassEmptyState,
  GlassErrorBanner,
  GlassSearchInput,
  GlassToolbar,
} from '../components/glass';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../components/ui/alert-dialog';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import ContentSkeleton from '../components/al-edrisy/content-skeleton';
import FileTree, { type FileTreeItem } from '../components/al-edrisy/file-tree';
import { useToast } from '../components/Toast';
import { useSession } from '../hooks/useSession';
import {
  deleteDocument,
  isViewableDocument,
  listDocuments,
  retryDocument,
  uploadCheck,
} from '../services/documentService';
import { listCollections, moveDocument } from '../services/collectionService';
import { getErrorMessage } from '../services/api';
import { extensionOf, fileKind, formatBytes } from '../utils/format';
import { cn } from '@/lib/utils';
import type { Collection, Document, UploadCheckResponse } from '../types';
import ThemeToggle from '../components/ThemeToggle';
import NewChatButton from '../components/NewChatButton';

type Filter = 'all' | 'mine' | 'shared' | 'failed';
type KindFilter = 'all' | 'pdf' | 'docx' | 'txt' | 'img';
type SortBy = 'newest' | 'oldest' | 'name' | 'size' | 'status';

const STATUS_RANK: Record<Document['status'], number> = {
  failed: 0,
  rejected: 1,
  processing: 2,
  scanning: 3,
  queued: 4,
  pending: 5,
  indexed: 6,
};

export default function DocumentsPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const toast = useToast();
  const { user } = useSession();

  const uploadSectionRef = useRef<HTMLDivElement>(null);
  const [docs, setDocs] = useState<Document[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [collectionsError, setCollectionsError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [refreshing, setRefreshing] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collection, setCollection] = useState<CollectionFilter>('all');
  const [localQuota, setLocalQuota] = useState<UploadCheckResponse | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Document | null>(null);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [bulkMoving, setBulkMoving] = useState(false);
  const [showFilters, setShowFilters] = useState(true);

  const loadCollections = useCallback(async () => {
    try {
      setCollections(await listCollections());
      setCollectionsError('');
    } catch {
      setCollectionsError('Could not load collections.');
    }
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setRefreshing(true);
    try {
      setDocs(await listDocuments());
      setLoadError('');
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Could not load your documents.'));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const col = searchParams.get('collection');
    if (col === 'uncategorized') setCollection('none');
    else if (col) setCollection(col);
    else setCollection('all');
  }, [searchParams]);

  useEffect(() => {
    void load();
    void loadCollections();
    if (!outlet?.quota && typeof uploadCheck === 'function') {
      void uploadCheck([]).then(setLocalQuota).catch(() => {});
    }
  }, [load, loadCollections, outlet?.quota]);

  const activeQuota = outlet?.quota ?? localQuota;

  // Keep polling while anything is still being processed.
  const busyCount =
    docs?.filter((d) => ['pending', 'queued', 'scanning', 'processing'].includes(d.status)).length ?? 0;
  useEffect(() => {
    if (!busyCount) return;
    const timer = setInterval(() => void load(true), 3000);
    return () => clearInterval(timer);
  }, [busyCount, load]);

  const stats = useMemo(() => {
    const list = docs ?? [];
    const privateCount = list.filter((d) => d.visibility === 'private').length;
    const publicCount = list.filter((d) => d.visibility === 'public').length;
    const mineCount = list.filter((d) => d.is_owner).length;
    const failed = list.filter((d) => d.status === 'failed' || d.status === 'rejected').length;
    const totalBytes = list.reduce((sum, d) => sum + d.file_size, 0);
    const visibilityTotal = privateCount + publicCount;
    return {
      total: list.length,
      mineCount,
      privateCount,
      publicCount,
      privatePct: visibilityTotal > 0 ? Math.round((privateCount / visibilityTotal) * 100) : 0,
      publicPct: visibilityTotal > 0 ? Math.round((publicCount / visibilityTotal) * 100) : 0,
      failed,
      totalBytes,
    };
  }, [docs]);

  // Keep sidebar notification bell in sync with live document health.
  const setDocHealth = outlet?.setDocHealth;
  useEffect(() => {
    setDocHealth?.({ busy: busyCount, failed: stats.failed });
  }, [busyCount, stats.failed, setDocHealth]);

  // Clear stale checked IDs whenever docs change.
  useEffect(() => {
    if (!docs) return;
    const valid = new Set(docs.map((d) => d.id));
    setCheckedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [docs]);

  const collectionById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of collections) map.set(c.id, c.name);
    return map;
  }, [collections]);

  const selectedTreeId = selectedId
    ? `doc:${selectedId}`
    : filter === 'shared'
      ? 'col:shared'
      : collection === 'none'
        ? 'col:none'
        : collection !== 'all'
          ? `col:${collection}`
          : undefined;

  function handleTreeSelect(id: string) {
    if (id.startsWith('doc:')) {
      setSelectedId(id.slice(4));
    }
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = (docs ?? []).filter((d) => {
      if (q && !d.filename.toLowerCase().includes(q)) return false;
      // Collections only contain your own documents (FR-012).
      if (collection === 'none' && (!d.is_owner || d.collection_id)) return false;
      if (collection !== 'all' && collection !== 'none' && d.collection_id !== collection) return false;
      if (filter === 'mine') {
        if (!d.is_owner) return false;
      } else if (filter === 'shared') {
        if (d.visibility !== 'public') return false;
      } else if (filter === 'failed') {
        if (d.status !== 'failed' && d.status !== 'rejected') return false;
      }
      if (kindFilter !== 'all' && fileKind(d.filename) !== kindFilter) return false;
      return true;
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sortBy) {
        case 'oldest':
          return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        case 'name':
          return a.filename.localeCompare(b.filename, undefined, { sensitivity: 'base' });
        case 'size':
          return b.file_size - a.file_size;
        case 'status':
          return (STATUS_RANK[a.status] ?? 99) - (STATUS_RANK[b.status] ?? 99);
        case 'newest':
        default:
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
    });
    return sorted;
  }, [docs, query, filter, collection, kindFilter, sortBy]);

  const hasActiveFilters =
    query.trim() !== '' || filter !== 'all' || collection !== 'all' || kindFilter !== 'all';
  const collectionSharedConflict = collection !== 'all' && filter === 'shared';
  const selected = docs?.find((d) => d.id === selectedId) ?? null;
  const canDelete = useCallback(
    (d: Document) => d.is_owner || (d.visibility === 'public' && user?.role === 'admin'),
    [user?.role],
  );

  const selectableVisible = useMemo(() => visible.filter(canDelete), [visible, canDelete]);
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((d) => checkedIds.has(d.id));
  const someVisibleSelected =
    !allVisibleSelected && selectableVisible.some((d) => checkedIds.has(d.id));
  const checkedDocs = useMemo(
    () => (docs ?? []).filter((d) => checkedIds.has(d.id) && canDelete(d)),
    [docs, checkedIds, canDelete],
  );
  const canBulkMove = checkedDocs.length > 0 && checkedDocs.every((d) => d.is_owner);

  function toggleRowCheck(id: string, checked: boolean) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleSelectAll(checked: boolean) {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      for (const d of selectableVisible) {
        if (checked) next.add(d.id);
        else next.delete(d.id);
      }
      return next;
    });
  }

  function upsert(doc: Document) {
    setDocs((list) => {
      const rest = (list ?? []).filter((d) => d.id !== doc.id);
      return [doc, ...rest];
    });
  }

  async function confirmRowDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteDocument(deleteTarget.id);
      if (selectedId === deleteTarget.id) setSelectedId(null);
      setDocs((list) => (list ?? []).filter((d) => d.id !== deleteTarget.id));
      toast.success('Deleted', `${deleteTarget.filename} and its search index were removed.`);
      setDeleteTarget(null);
      void loadCollections();
      void outlet?.refreshSidebar();
    } catch (error) {
      toast.error('Delete failed', getErrorMessage(error));
    } finally {
      setDeleting(false);
    }
  }

  async function confirmBulkDelete() {
    if (!checkedDocs.length) return;
    setDeleting(true);
    const targets = [...checkedDocs];
    const results = await Promise.allSettled(targets.map((d) => deleteDocument(d.id)));
    const deletedIds = new Set<string>();
    let failedCount = 0;
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled') deletedIds.add(targets[idx].id);
      else failedCount += 1;
    });

    if (deletedIds.size > 0) {
      setDocs((list) => (list ?? []).filter((d) => !deletedIds.has(d.id)));
      if (selectedId && deletedIds.has(selectedId)) setSelectedId(null);
      setCheckedIds((prev) => {
        const next = new Set(prev);
        deletedIds.forEach((id) => next.delete(id));
        return next;
      });
    }

    if (failedCount === 0) {
      toast.success(
        'Deleted',
        `${deletedIds.size} document${deletedIds.size === 1 ? '' : 's'} removed.`,
      );
      setBulkDeleteConfirm(false);
    } else {
      toast.error(
        'Partial delete',
        `Deleted ${deletedIds.size}; ${failedCount} could not be removed.`,
      );
      setBulkDeleteConfirm(false);
    }
    setDeleting(false);
    void loadCollections();
    void outlet?.refreshSidebar();
  }

  async function handleBulkMove(collectionId: string | null) {
    if (!canBulkMove) return;
    setBulkMoving(true);
    const targets = [...checkedDocs];
    const results = await Promise.allSettled(
      targets.map((d) => moveDocument(d.id, collectionId)),
    );
    const updatedMap = new Map<string, Document>();
    let failedCount = 0;
    results.forEach((res) => {
      if (res.status === 'fulfilled') updatedMap.set(res.value.id, res.value);
      else failedCount += 1;
    });
    if (updatedMap.size > 0) {
      setDocs((list) => (list ?? []).map((d) => updatedMap.get(d.id) ?? d));
      const targetName =
        collections.find((c) => c.id === collectionId)?.name ?? 'Uncategorized';
      toast.success(
        'Moved',
        `${updatedMap.size} document${updatedMap.size === 1 ? '' : 's'} → ${targetName}`,
      );
      setCheckedIds(new Set());
    }
    if (failedCount > 0) {
      toast.error(
        'Move incomplete',
        `${failedCount} document${failedCount === 1 ? '' : 's'} could not be moved.`,
      );
    }
    setBulkMoving(false);
    void loadCollections();
    void outlet?.refreshSidebar();
  }

  async function retry(doc: Document) {
    setRetryingId(doc.id);
    try {
      const updated = await retryDocument(doc.id);
      upsert(updated);
      await load(true);
      toast.success('Retry queued', `${doc.filename} is being processed again.`);
    } catch (error) {
      toast.error('Could not retry document', getErrorMessage(error, 'Please try again.'));
    } finally {
      setRetryingId(null);
    }
  }

  function resetAllFilters() {
    setQuery('');
    setFilter('all');
    setCollection('all');
    setKindFilter('all');
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <GlassToolbar
        className="top-0 rounded-none border-x-0 border-t-0 bg-card/95 px-4 shadow-none sm:px-6 lg:px-8"
        left={
            <>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-8 rounded-lg"
                aria-label="Toggle sidebar"
                onClick={() => outlet?.toggleSidebar()}
              >
                <PanelLeft className="size-4" aria-hidden="true" />
              </Button>
              <div className="flex min-w-0 items-center gap-2.5">
                <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
                  Documents
                </h1>
                {busyCount > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-border bg-brand-subtle px-2.5 py-0.5 text-[11px] font-semibold tabular-nums text-info">
                    <span className="size-1.5 animate-pulse rounded-full bg-brand" aria-hidden="true" />
                    Indexing {busyCount}
                  </span>
                )}
              </div>
            </>
          }
          right={
            <>
              <Button
                type="button"
                variant="brand-subtle"
                size="sm"
                className="rounded-lg xl:hidden"
                onClick={() =>
                  uploadSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }
              >
                <CloudUpload className="size-3.5" aria-hidden="true" />
                <span>Upload</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void load()}
                disabled={refreshing}
                className="rounded-lg"
              >
                <RefreshCw
                  className={cn('size-3.5', refreshing && 'animate-spin')}
                  aria-hidden="true"
                />
                <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
              </Button>
              <NewChatButton />
            <ThemeToggle />
            </>
          }
        />

      <div data-snow-soft className="mx-auto w-full max-w-6xl space-y-6 px-4 py-5 pb-12 sm:px-6 lg:px-8">

        {/* Workspace overview strip */}
        <section className="space-y-3" aria-label="Document summary">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <button
              type="button"
              onClick={() => setFilter('all')}
              aria-pressed={filter === 'all'}
              className={cn(
                'rounded-xl border px-4 py-3.5 text-left transition-[transform,border-color,background-color] duration-150 ease-[var(--ease-out)] active:scale-[0.98]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                filter === 'all'
                  ? 'border-brand bg-brand-subtle/60'
                  : 'border-border/60 bg-transparent hover:border-border-strong hover:bg-accent/40',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">Indexed library</span>
                {docs && (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {formatBytes(stats.totalBytes)}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <strong
                  className="text-2xl font-bold tracking-tight tabular-nums text-foreground"
                  data-testid="stat-Documents"
                >
                  {docs ? stats.total : '–'}
                </strong>
                <span className="text-xs text-muted-foreground">
                  {stats.total === 1 ? 'document' : 'documents'}
                </span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFilter((cur) => (cur === 'mine' ? 'all' : 'mine'))}
              aria-pressed={filter === 'mine'}
              className={cn(
                'rounded-xl border px-4 py-3.5 text-left transition-[transform,border-color,background-color] duration-150 ease-[var(--ease-out)] active:scale-[0.98]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                filter === 'mine'
                  ? 'border-brand bg-brand-subtle/60'
                  : 'border-border/60 bg-transparent hover:border-border-strong hover:bg-accent/40',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
                  Private
                </span>
                {docs && stats.total > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {stats.privatePct}%
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <strong
                  className="text-2xl font-bold tracking-tight tabular-nums text-foreground"
                  data-testid="stat-Private"
                >
                  {docs ? stats.privateCount : '–'}
                </strong>
                <span className="text-xs text-muted-foreground">visible only to you</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFilter((cur) => (cur === 'shared' ? 'all' : 'shared'))}
              aria-pressed={filter === 'shared'}
              className={cn(
                'rounded-xl border px-4 py-3.5 text-left transition-[transform,border-color,background-color] duration-150 ease-[var(--ease-out)] active:scale-[0.98]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                filter === 'shared'
                  ? 'border-brand bg-brand-subtle/60'
                  : 'border-border/60 bg-transparent hover:border-border-strong hover:bg-accent/40',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <span className="size-2 rounded-full bg-[var(--success)]" aria-hidden="true" />
                  Public
                </span>
                {docs && stats.total > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {stats.publicPct}%
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <strong
                  className="text-2xl font-bold tracking-tight tabular-nums text-foreground"
                  data-testid="stat-Public"
                >
                  {docs ? stats.publicCount : '–'}
                </strong>
                <span className="text-xs text-muted-foreground">shared knowledge</span>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFilter((cur) => (cur === 'failed' ? 'all' : stats.failed > 0 ? 'failed' : 'all'))}
              aria-pressed={filter === 'failed'}
              className={cn(
                'rounded-xl border px-4 py-3.5 text-left transition-[transform,border-color,background-color] duration-150 ease-[var(--ease-out)] active:scale-[0.98]',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                stats.failed > 0
                  ? 'border-[var(--danger-border)] bg-[var(--danger-bg)]/70 hover:brightness-95'
                  : filter === 'failed'
                    ? 'border-brand bg-brand-subtle/60'
                    : 'border-border/60 bg-transparent hover:border-border-strong hover:bg-accent/40',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 text-xs font-medium',
                    stats.failed > 0 ? 'text-[var(--danger)]' : 'text-muted-foreground',
                  )}
                >
                  <span
                    className={cn(
                      'size-2 rounded-full',
                      stats.failed > 0 ? 'bg-destructive' : 'bg-muted-foreground/50',
                    )}
                    aria-hidden="true"
                  />
                  Needs attention
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-2">
                <strong
                  className={cn(
                    'text-2xl font-bold tracking-tight tabular-nums',
                    stats.failed > 0 ? 'text-[var(--danger)]' : 'text-foreground',
                  )}
                  data-testid="stat-Needs attention"
                >
                  {docs ? stats.failed : '–'}
                </strong>
                <span className="text-xs text-muted-foreground">
                  {stats.failed > 0 ? 'click to review' : 'all files healthy'}
                </span>
              </div>
            </button>
          </div>

          {/* Subtle Cobalt / Success visibility ratio meter */}
          {docs && stats.total > 0 && (
            <div
              className="flex h-1 w-full overflow-hidden rounded-full bg-muted"
              role="img"
              aria-label={`${stats.privateCount} private and ${stats.publicCount} public documents`}
            >
              {stats.privateCount > 0 && (
                <div
                  className="h-full bg-brand transition-[width] duration-300 ease-[var(--ease-out)]"
                  style={{ width: `${stats.privatePct}%` }}
                />
              )}
              {stats.publicCount > 0 && (
                <div
                  className="h-full bg-[var(--success)] transition-[width] duration-300 ease-[var(--ease-out)]"
                  style={{ width: `${stats.publicPct}%` }}
                />
              )}
            </div>
          )}
        </section>

        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
          <section className="flex min-w-0 flex-col gap-4" aria-label="Document library">
            <h2 className="sr-only">Document library</h2>

            {collectionsError && (
              <GlassErrorBanner
                message={collectionsError}
                onRetry={() => void loadCollections()}
                retryLabel="Retry collections"
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-muted-foreground" aria-live="polite">
                {selectableVisible.length > 0 && (
                  <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground">
                    <Checkbox
                      checked={allVisibleSelected ? true : someVisibleSelected ? 'indeterminate' : false}
                      onCheckedChange={(val) => toggleSelectAll(val === true)}
                      aria-label="Select all visible documents"
                    />
                  </label>
                )}
                <span className="tabular-nums">
                  {docs
                    ? `Showing ${visible.length} of ${docs.length} document${docs.length === 1 ? '' : 's'}`
                    : 'Loading documents…'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                {hasActiveFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={resetAllFilters}
                    className="h-8 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    Clear filters
                  </Button>
                )}
                <Button
                  type="button"
                  variant={showFilters ? 'brand-subtle' : 'outline'}
                  size="sm"
                  aria-expanded={showFilters}
                  onClick={() => setShowFilters((v) => !v)}
                  className="h-8 gap-1.5 rounded-lg px-3 text-xs"
                >
                  <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                  <span>{showFilters ? 'Hide filters' : 'Filters'}</span>
                </Button>
              </div>
            </div>

            {showFilters && (
              <div className="space-y-3 rounded-xl border border-border/60 bg-transparent p-3.5">
                <CollectionsBar
                  collections={collections}
                  active={collection}
                  totalCount={docs?.length}
                  uncategorizedCount={(docs ?? []).filter((d) => d.is_owner && !d.collection_id).length}
                  onSelect={setCollection}
                  onChanged={() => {
                    void loadCollections();
                    void load(true);
                    void outlet?.refreshSidebar();
                  }}
                />

                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                  <GlassSearchInput
                    value={query}
                    onChange={setQuery}
                    placeholder="Search by file name"
                    ariaLabel="Search documents"
                    className="min-w-0 flex-1"
                  />

                  <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0 sm:items-center">
                    <label className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
                      <span className="sr-only">Filter by file type</span>
                      <select
                        aria-label="Filter by file type"
                        value={kindFilter}
                        onChange={(e) => setKindFilter(e.target.value as KindFilter)}
                        className="h-9 w-full min-w-0 rounded-lg border border-border bg-background px-3 py-0 pr-7 text-xs font-medium leading-none text-foreground transition-colors hover:border-border-strong focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 sm:w-auto"
                      >
                        <option value="all">All types</option>
                        <option value="pdf">PDF</option>
                        <option value="docx">DOCX</option>
                        <option value="txt">TXT</option>
                        <option value="img">Images (OCR)</option>
                      </select>
                    </label>

                    <label className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
                      <ArrowUpDown className="hidden size-3.5 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />
                      <span className="sr-only">Sort documents</span>
                      <select
                        aria-label="Sort documents"
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as SortBy)}
                        className="h-9 w-full min-w-0 rounded-lg border border-border bg-background px-3 py-0 pr-7 text-xs font-medium leading-none text-foreground transition-colors hover:border-border-strong focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 sm:w-auto"
                      >
                        <option value="newest">Newest first</option>
                        <option value="oldest">Oldest first</option>
                        <option value="name">Name (A–Z)</option>
                        <option value="size">Largest first</option>
                        <option value="status">Needs attention first</option>
                      </select>
                    </label>
                  </div>
                </div>
              </div>
            )}

            {/* Contextual bulk selection bar */}
            {checkedDocs.length > 0 && (
              <div
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-border bg-brand-subtle px-4 py-2.5 text-xs"
                role="region"
                aria-label="Bulk actions"
              >
                <span className="font-semibold tabular-nums text-foreground">
                  {checkedDocs.length} document{checkedDocs.length === 1 ? '' : 's'} selected
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {canBulkMove && collections.length > 0 && (
                    <select
                      aria-label="Move selected documents to collection"
                      defaultValue=""
                      disabled={bulkMoving || deleting}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) return;
                        void handleBulkMove(val === '__none__' ? null : val);
                        e.target.value = '';
                      }}
                      className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25"
                    >
                      <option value="" disabled>
                        {bulkMoving ? 'Moving…' : 'Move to collection…'}
                      </option>
                      <option value="__none__">Uncategorized</option>
                      {collections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={deleting || bulkMoving}
                    onClick={() => setBulkDeleteConfirm(true)}
                    className="h-8 rounded-lg"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    Delete selected
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={deleting || bulkMoving}
                    onClick={() => setCheckedIds(new Set())}
                    className="h-8 rounded-lg"
                  >
                    Clear
                  </Button>
                </div>
              </div>
            )}

            {loadError && (
              <GlassErrorBanner
                message={loadError}
                onRetry={() => void load()}
                retryLabel="Try again"
              />
            )}

            {!docs && !loadError && (
              <ul
                className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
                aria-busy="true"
                aria-label="Loading documents"
              >
                {[0, 1, 2, 3].map((i) => (
                  <li key={i} className="flex items-center gap-3 px-4 py-3.5">
                    <ContentSkeleton className="size-9 shrink-0 rounded-lg" />
                    <div className="flex-1 space-y-2">
                      <ContentSkeleton className="h-4 w-2/5" />
                      <ContentSkeleton className="h-3 w-1/4" />
                    </div>
                    <ContentSkeleton className="h-6 w-20 rounded-md" />
                  </li>
                ))}
              </ul>
            )}

            {docs && visible.length === 0 && (
              <GlassEmptyState
                icon={<FileStack className="size-5" aria-hidden="true" />}
                title={
                  docs.length === 0
                    ? 'No documents yet'
                    : collectionSharedConflict
                      ? 'Collections only hold your private documents'
                      : 'No documents match'
                }
                description={
                  docs.length === 0
                    ? 'Upload a PDF, DOCX, TXT, PNG, or JPG file using the upload panel to index it for search.'
                    : collectionSharedConflict
                      ? 'Shared documents from other users do not belong to personal collections. Switch back to All documents to browse them.'
                      : 'Try adjusting your search query, file type, or visibility filter.'
                }
                action={
                  docs.length > 0 && hasActiveFilters ? (
                    <Button type="button" variant="outline" size="sm" onClick={resetAllFilters}>
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            )}

            {docs && visible.length > 0 && (
              <FileTree
                items={(() => {
                  const byCollection = new Map<string, Document[]>();
                  const uncategorized: Document[] = [];
                  const shared: Document[] = [];

                  for (const d of visible) {
                    if (!d.is_owner) {
                      shared.push(d);
                    } else if (d.collection_id && collectionById.has(d.collection_id)) {
                      const list = byCollection.get(d.collection_id) ?? [];
                      list.push(d);
                      byCollection.set(d.collection_id, list);
                    } else {
                      uncategorized.push(d);
                    }
                  }

                  const toFileNode = (doc: Document): FileTreeItem => {
                    const ext = extensionOf(doc.filename).slice(1).toUpperCase() || 'FILE';
                    const isChecked = checkedIds.has(doc.id);
                    const canViewRow = doc.is_owner && isViewableDocument(doc);
                    const deletable = canDelete(doc);

                    return {
                      id: `doc:${doc.id}`,
                      name: doc.filename,
                      testId: 'doc-row',
                      type: 'file',
                      leading: deletable ? (
                        <Checkbox
                          checked={isChecked}
                          onCheckedChange={(val) => toggleRowCheck(doc.id, val === true)}
                          aria-label={`Select ${doc.filename}`}
                        />
                      ) : undefined,
                      badge: (
                        <span className="flex items-center gap-1.5 text-[11px] tabular-nums">
                          <span>{ext}</span>
                          <span>·</span>
                          <span>{formatBytes(doc.file_size)}</span>
                        </span>
                      ),
                      actions: (
                        <div className="flex items-center gap-0.5">
                          {doc.status === 'failed' && doc.is_owner && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-label={`Retry processing ${doc.filename}`}
                              disabled={retryingId !== null}
                              onClick={() => void retry(doc)}
                              className="h-6 rounded-md px-2 text-[11px]"
                            >
                              <RefreshCw
                                className={cn('size-3', retryingId === doc.id && 'animate-spin')}
                                aria-hidden="true"
                              />
                              {retryingId === doc.id ? 'Retrying' : 'Retry'}
                            </Button>
                          )}
                          {canViewRow && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`View ${doc.filename}`}
                              title="View document"
                              onClick={() =>
                                navigate(`/documents/${doc.id}/view`, {
                                  state: { returnTo: '/documents' },
                                })
                              }
                              className="size-7 rounded-full text-muted-foreground hover:text-foreground"
                            >
                              <Eye className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                          {doc.status === 'indexed' && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Ask about ${doc.filename} in chat`}
                              title="Ask in chat"
                              onClick={() =>
                                navigate('/chat', { state: { askDoc: doc.filename } })
                              }
                              className="size-7 rounded-full text-muted-foreground hover:text-info"
                            >
                              <MessageSquarePlus className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                          {deletable && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              aria-label={`Delete ${doc.filename}`}
                              title={`Delete ${doc.filename}`}
                              onClick={() => setDeleteTarget(doc)}
                              className="size-7 rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      ),
                    };
                  };

                  const nodes: FileTreeItem[] = [];
                  for (const c of collections) {
                    const items = byCollection.get(c.id) ?? [];
                    if (items.length === 0 && collection !== c.id) continue;
                    nodes.push({
                      id: `col:${c.id}`,
                      name: c.name,
                      type: 'folder',
                      badge: String(items.length),
                      children: items.map(toFileNode),
                    });
                  }
                  if (uncategorized.length > 0) {
                    nodes.push({
                      id: 'col:none',
                      name: 'Uncategorized',
                      type: 'folder',
                      badge: String(uncategorized.length),
                      children: uncategorized.map(toFileNode),
                    });
                  }
                  if (shared.length > 0) {
                    nodes.push({
                      id: 'col:shared',
                      name: 'Shared with everyone',
                      type: 'folder',
                      badge: String(shared.length),
                      children: shared.map(toFileNode),
                    });
                  }
                  return nodes;
                })()}
                defaultExpanded={[
                  'col:none',
                  'col:shared',
                  ...collections.map((c) => `col:${c.id}`),
                ]}
                selected={selectedTreeId}
                onSelectedChange={handleTreeSelect}
                showLines
              />
            )}
          </section>

          <div ref={uploadSectionRef} className="xl:sticky xl:top-20">
            <UploadPanel
              collections={collections}
              defaultCollectionId={
                collection !== 'all' && collection !== 'none' ? collection : null
              }
              quota={activeQuota}
              onUploaded={(doc) => {
                upsert(doc);
                setFilter('all');
                void loadCollections();
                void outlet?.refreshSidebar();
              }}
              onUpdated={upsert}
            />
          </div>
        </div>

        <DocumentDrawer
          doc={selected}
          canDelete={selected ? canDelete(selected) : false}
          collections={collections}
          onClose={() => setSelectedId(null)}
          onMoved={(doc) => {
            upsert(doc);
            void loadCollections();
            void outlet?.refreshSidebar();
          }}
          onChanged={(doc) => {
            upsert(doc);
            if (doc.status === 'queued' || doc.status === 'processing') {
              toast.info('Re-indexing', 'The document will be searchable again shortly.');
            }
          }}
          onPublished={(oldId, doc) => {
            setDocs((list) => [
              doc,
              ...(list ?? []).filter((d) => d.id !== oldId && d.id !== doc.id),
            ]);
            setSelectedId(doc.id);
            void loadCollections();
            void outlet?.refreshSidebar();
          }}
          onDeleted={(id) => {
            setSelectedId(null);
            setDocs((list) => (list ?? []).filter((d) => d.id !== id));
            void loadCollections();
            void outlet?.refreshSidebar();
          }}
        />

        {/* Single-document delete confirmation */}
        <AlertDialog
          open={Boolean(deleteTarget)}
          onOpenChange={(nextOpen) => !nextOpen && !deleting && setDeleteTarget(null)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2 text-base font-semibold [overflow-wrap:anywhere]">
                <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
                <span>{deleteTarget ? `Delete ${deleteTarget.filename}?` : 'Delete document?'}</span>
              </AlertDialogTitle>
              <AlertDialogDescription>
                This cannot be undone. The file, its search index, and all related data will be removed.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting} onClick={() => setDeleteTarget(null)}>
                Cancel
              </AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={confirmRowDelete}
                className="gap-1.5"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {deleting ? 'Deleting…' : 'Delete permanently'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Bulk delete confirmation */}
        <AlertDialog
          open={bulkDeleteConfirm}
          onOpenChange={(nextOpen) => !nextOpen && !deleting && setBulkDeleteConfirm(false)}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2 text-base font-semibold">
                <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
                <span>
                  Delete {checkedDocs.length} selected document{checkedDocs.length === 1 ? '' : 's'}?
                </span>
              </AlertDialogTitle>
              <AlertDialogDescription>
                This cannot be undone. Selected files, their search indexes, and all related data will be removed permanently.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting} onClick={() => setBulkDeleteConfirm(false)}>
                Cancel
              </AlertDialogCancel>
              <Button
                type="button"
                variant="destructive"
                disabled={deleting}
                onClick={confirmBulkDelete}
                className="gap-1.5"
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {deleting ? 'Deleting…' : `Delete ${checkedDocs.length} permanently`}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
}
