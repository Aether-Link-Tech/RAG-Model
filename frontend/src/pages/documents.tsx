// Documents workspace (/documents): Obsidian & Cobalt design system alignment.
// List + detail (FR-009), upload (FR-008/077), collections (FR-012), rename/replace (FR-010),
// delete & bulk actions (FR-011), rejection UX (FR-068).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  FileStack,
  LayoutGrid,
  List,
  PanelLeft,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import UploadPanel from '../components/UploadPanel';
import DocumentCard from '../components/DocumentCard';
import DocumentDrawer, { type DrawerAction } from '../components/DocumentDrawer';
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
import { useToast } from '../components/Toast';
import { useRefresh } from '../hooks/useRefresh';
import { useSession } from '../hooks/useSession';
import {
  deleteDocument,
  downloadDocument,
  listDocuments,
  retryDocument,
} from '../services/documentService';
import { listCollections, moveDocument } from '../services/collectionService';
import { getErrorMessage } from '../services/api';
import { fileKind } from '../utils/format';
import { cn } from '@/lib/utils';
import type { Collection, Document } from '../types';
import ThemeToggle from '../components/ThemeToggle';

type Filter = 'all' | 'mine' | 'shared' | 'failed';
type KindFilter = 'all' | 'pdf' | 'docx' | 'txt' | 'img';
type SortBy = 'newest' | 'oldest' | 'name' | 'size' | 'status';

type View = 'grid' | 'list';

const VIEW_KEY = 'aether.docsView';

function savedView(): View {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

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
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const { user } = useSession();

  const [docs, setDocs] = useState<Document[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [collectionsError, setCollectionsError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [sortBy, setSortBy] = useState<SortBy>('newest');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collection, setCollection] = useState<CollectionFilter>('all');
  const [drawerAction, setDrawerAction] = useState<DrawerAction | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Document | null>(null);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [bulkMoving, setBulkMoving] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [view, setView] = useState<View>(savedView);

  const loadCollections = useCallback(async () => {
    try {
      setCollections(await listCollections());
      setCollectionsError('');
    } catch {
      setCollectionsError('Could not load collections.');
    }
  }, []);

  const load = useCallback(async () => {
    try {
      setDocs(await listDocuments());
      setLoadError('');
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Could not load your documents.'));
    }
  }, []);

  const refreshAll = useCallback(() => Promise.all([load(), loadCollections()]), [load, loadCollections]);
  const [refreshing, refresh] = useRefresh(refreshAll);

  useEffect(() => {
    const col = searchParams.get('collection');
    if (col === 'uncategorized') setCollection('none');
    else if (col) setCollection(col);
    else setCollection('all');
  }, [searchParams]);

  // A link to one document (/documents?doc=...), for example from the upload list, opens its details.
  const linkedDoc = searchParams.get('doc');
  useEffect(() => {
    if (linkedDoc) setSelectedId(linkedDoc);
  }, [linkedDoc]);

  useEffect(() => {
    void load();
    void loadCollections();
  }, [load, loadCollections]);

  // Keep polling while anything is still being processed.
  const busyCount =
    docs?.filter((d) => ['pending', 'queued', 'scanning', 'processing'].includes(d.status)).length ?? 0;
  useEffect(() => {
    if (!busyCount) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [busyCount, load]);

  const stats = useMemo(() => {
    const list = docs ?? [];
    const privateCount = list.filter((d) => d.visibility === 'private').length;
    const publicCount = list.filter((d) => d.visibility === 'public').length;
    const failed = list.filter((d) => d.status === 'failed' || d.status === 'rejected').length;
    return {
      total: list.length,
      privateCount,
      publicCount,
      failed,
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
  const activeFilterCount = Number(filter !== 'all') + Number(kindFilter !== 'all');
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
      await load();
      toast.success('Retry queued', `${doc.filename} is being processed again.`);
    } catch (error) {
      toast.error('Could not retry document', getErrorMessage(error, 'Please try again.'));
    } finally {
      setRetryingId(null);
    }
  }

  async function download(doc: Document) {
    try {
      await downloadDocument(doc);
    } catch (error) {
      toast.error('Download failed', getErrorMessage(error));
    }
  }

  async function moveOne(doc: Document, collectionId: string | null) {
    if ((doc.collection_id ?? null) === collectionId) return;
    try {
      const updated = await moveDocument(doc.id, collectionId);
      setDocs((list) => (list ?? []).map((d) => (d.id === updated.id ? updated : d)));
      toast.success('Moved', `${doc.filename} → ${collections.find((c) => c.id === collectionId)?.name ?? 'Uncategorized'}`);
      void loadCollections();
      void outlet?.refreshSidebar();
    } catch (error) {
      toast.error('Could not move document', getErrorMessage(error));
    }
  }

  function changeView(next: View) {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Storage can be blocked; the choice then lasts for this visit.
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
                data-sidebar-toggle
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
                variant="outline"
                size="sm"
                onClick={refresh}
                disabled={refreshing}
                className="rounded-lg"
              >
                <RefreshCw
                  className={cn('size-3.5', refreshing && 'animate-spin')}
                  aria-hidden="true"
                />
                <span className="max-sm:sr-only">{refreshing ? 'Refreshing…' : 'Refresh'}</span>
              </Button>
            <ThemeToggle />
            </>
          }
        />

      <div data-snow-soft className="mx-auto w-full max-w-6xl space-y-5 px-4 py-5 pb-12 sm:px-6 lg:px-8">

        <section className="docs-bar" aria-label="Find documents">
          <CollectionsBar
            collections={collections}
            active={collection}
            totalCount={docs?.length}
            uncategorizedCount={(docs ?? []).filter((d) => d.is_owner && !d.collection_id).length}
            onSelect={setCollection}
            onChanged={() => {
              void loadCollections();
              void load();
              void outlet?.refreshSidebar();
            }}
          />
          <div className="docs-bar__tools">
            <GlassSearchInput
              value={query}
              onChange={setQuery}
              placeholder="Search files"
              ariaLabel="Search documents"
              className="docs-bar__search"
            />
            <button
              type="button"
              className={`docs-icon-btn${showFilters || activeFilterCount ? ' is-on' : ''}`}
              aria-expanded={showFilters}
              aria-label="Filters"
              title="Filters"
              onClick={() => setShowFilters((v) => !v)}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
              {activeFilterCount > 0 && <span className="docs-icon-btn__count">{activeFilterCount}</span>}
            </button>
            <div className="docs-view" role="group" aria-label="View">
              {(['grid', 'list'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`docs-icon-btn${view === mode ? ' is-on' : ''}`}
                  aria-pressed={view === mode}
                  aria-label={mode === 'grid' ? 'Cards' : 'List'}
                  title={mode === 'grid' ? 'Cards' : 'List'}
                  onClick={() => changeView(mode)}
                >
                  {mode === 'grid' ? (
                    <LayoutGrid size={16} aria-hidden="true" />
                  ) : (
                    <List size={16} aria-hidden="true" />
                  )}
                </button>
              ))}
            </div>
          </div>
        </section>

        <div className={`docs-filters${showFilters ? ' is-open' : ''}`} inert={!showFilters}>
          <div>
            <div className="docs-filters__row">
              <div className="docs-filters__group" role="group" aria-label="Document filter">
                {(
                  [
                    ['all', 'All'],
                    ['mine', 'My files'],
                    ['shared', 'Public'],
                    ['failed', 'Needs attention'],
                  ] as [Filter, string][]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`docs-filters__chip${filter === id ? ' is-on' : ''}`}
                    aria-pressed={filter === id}
                    onClick={() => setFilter(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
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
        </div>

        {/* The numbers and messages take the full width, so the cards and the upload box start on one line. */}
        <div className="flex flex-col gap-4">
          {collectionsError && (
            <GlassErrorBanner
              message={collectionsError}
              onRetry={() => void loadCollections()}
              retryLabel="Retry collections"
            />
          )}

          <div className="docs-summary" aria-live="polite">
            {docs ? (
              <>
                <span>
                  <b data-testid="stat-Documents">{stats.total}</b> {stats.total === 1 ? 'document' : 'documents'}
                </span>
                <span>
                  <b data-testid="stat-Private">{stats.privateCount}</b> private
                </span>
                <span>
                  <b data-testid="stat-Public">{stats.publicCount}</b> public
                </span>
                {stats.failed > 0 && (
                  <button type="button" onClick={() => setFilter(filter === 'failed' ? 'all' : 'failed')}>
                    <b data-testid="stat-Needs attention">{stats.failed}</b> to check
                  </button>
                )}
                {hasActiveFilters && (
                  <span className="docs-summary__end">
                    Showing {visible.length}
                    <button type="button" onClick={resetAllFilters}>
                      Clear filters
                    </button>
                  </span>
                )}
              </>
            ) : (
              <span>Loading documents…</span>
            )}
          </div>

          {checkedDocs.length > 0 && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-border bg-brand-subtle px-4 py-2.5 text-xs"
              role="region"
              aria-label="Bulk actions"
            >
              <label className="inline-flex cursor-pointer items-center gap-2.5 font-semibold tabular-nums text-foreground">
                <Checkbox
                  checked={allVisibleSelected ? true : someVisibleSelected ? 'indeterminate' : false}
                  onCheckedChange={(val) => toggleSelectAll(val === true)}
                  aria-label="Select all visible documents"
                />
                {checkedDocs.length} document{checkedDocs.length === 1 ? '' : 's'} selected
              </label>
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
            <GlassErrorBanner message={loadError} onRetry={refresh} retryLabel="Try again" />
          )}
        </div>

        <div className="docs-layout">
          <section className="min-w-0" aria-label="Document library">
            <h2 className="sr-only">Document library</h2>

            {(refreshing || (!docs && !loadError)) && (
              <ul className={`docs-grid docs-grid--${view}`} aria-busy="true" aria-label="Loading documents">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <li key={i} className="doc-card doc-card--loading">
                    <ContentSkeleton className="size-11 shrink-0 rounded-xl" />
                    <ContentSkeleton className="h-4 w-3/5" />
                    <ContentSkeleton className="h-3 w-2/5" />
                  </li>
                ))}
              </ul>
            )}

            {!refreshing && docs && visible.length === 0 && (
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

            {!refreshing && docs && visible.length > 0 && (
              <ul className={`docs-grid docs-grid--${view}`} aria-label="Documents">
                {visible.map((doc) => (
                  <DocumentCard
                    key={doc.id}
                    doc={doc}
                    collections={collections}
                    canDelete={canDelete(doc)}
                    checked={checkedIds.has(doc.id)}
                    selecting={checkedDocs.length > 0}
                    retrying={retryingId === doc.id}
                    onCheck={(checked) => toggleRowCheck(doc.id, checked)}
                    onOpen={(action) => {
                      setDrawerAction(action ?? null);
                      setSelectedId(doc.id);
                    }}
                    onView={() => navigate(`/documents/${doc.id}/view`, { state: { returnTo: '/documents' } })}
                    onAsk={() => navigate('/chat', { state: { askDoc: doc.filename } })}
                    onDownload={() => void download(doc)}
                    onMove={(collectionId) => void moveOne(doc, collectionId)}
                    onRetry={() => void retry(doc)}
                    onDelete={() => setDeleteTarget(doc)}
                  />
                ))}
              </ul>
            )}
          </section>

          <div className="docs-upload">
            <UploadPanel
              collections={collections}
              defaultCollectionId={collection !== 'all' && collection !== 'none' ? collection : null}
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
          action={drawerAction}
          onClose={() => {
            setSelectedId(null);
            setDrawerAction(null);
            if (linkedDoc) {
              setSearchParams(
                (params) => {
                  params.delete('doc');
                  return params;
                },
                { replace: true },
              );
            }
          }}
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
