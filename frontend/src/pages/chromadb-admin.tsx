// /admin/chromadb — admin ChromaDB explorer with Public/Private tabs, date filters, full chunk viewer & bulk CRUD.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  Database,
  Download,
  Eye,
  FileText,
  Lock,
  PanelLeft,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { GlassToolbar } from '../components/glass';
import ConfirmActionDialog from '../components/ConfirmActionDialog';
import Modal from '../components/Modal';
import OcrOutcomesPanel from '@/components/admin/OcrOutcomesPanel';
import { useToast } from '../components/Toast';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/al-edrisy/table';
import {
  bulkDeleteChromaDocuments,
  bulkDownloadChromaDocuments,
  getChromaDocumentDetail,
  getChromaDocuments,
  getChromaIntegrity,
  getChromaStatus,
  reconnectChroma,
} from '../services/adminService';
import { getErrorMessage } from '../services/api';
import { formatDate, relativeTime } from '../utils/format';
import type {
  ChromaDocumentDetail,
  ChromaDocumentItem,
  ChromaDocumentTarget,
  ChromaIntegrityReport,
  ChromaStatus,
} from '../types';
import ThemeToggle from '../components/ThemeToggle';
import NewChatButton from '../components/NewChatButton';

type TabKey = 'public' | 'private' | 'config' | 'integrity' | 'ocr';
type DateFilterMode = 'range' | 'before' | 'after';

function targetKey(item: { collection_name: string; document_id: string }): string {
  return `${item.collection_name}::${item.document_id}`;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function statusPill(status: ChromaStatus['status'] | undefined, latencyMs: number | null | undefined) {
  if (status === 'connected') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--success-border)] bg-[var(--success-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--success)] tabular-nums">
        <span className="size-1.5 rounded-full bg-[var(--success)]" aria-hidden="true" />
        Connected{latencyMs !== null && latencyMs !== undefined ? ` · ${latencyMs} ms` : ''}
      </span>
    );
  }
  if (status === 'unhealthy') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--warn)]">
        <span className="size-1.5 rounded-full bg-[var(--warn)]" aria-hidden="true" />
        Unhealthy
      </span>
    );
  }
  if (status === 'not_reachable') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2.5 py-0.5 text-xs font-medium text-[var(--danger)]">
        <span className="size-1.5 rounded-full bg-[var(--danger)]" aria-hidden="true" />
        Not reachable
      </span>
    );
  }
  return null;
}

export default function ChromaDbAdminPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const toast = useToast();

  const [tab, setTab] = useState<TabKey>('public');
  const [status, setStatus] = useState<ChromaStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [statusLoading, setStatusLoading] = useState(true);
  const [reconnecting, setReconnecting] = useState(false);

  // Documents list state
  const [documents, setDocuments] = useState<ChromaDocumentItem[]>([]);
  const [publicTotal, setPublicTotal] = useState(0);
  const [privateTotal, setPrivateTotal] = useState(0);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docsError, setDocsError] = useState('');

  // Filters
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [dateMode, setDateMode] = useState<DateFilterMode>('range');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dateSingle, setDateSingle] = useState('');

  // Selection for bulk actions
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);

  // Delete dialog state
  const [deleteTargets, setDeleteTargets] = useState<ChromaDocumentTarget[] | null>(null);
  const [deleteLabel, setDeleteLabel] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // Full document detail viewer
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detail, setDetail] = useState<ChromaDocumentDetail | null>(null);

  // Integrity report
  const [integrity, setIntegrity] = useState<ChromaIntegrityReport | null>(null);
  const [integrityLoading, setIntegrityLoading] = useState(false);
  const [integrityError, setIntegrityError] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  // Clear row selections when switching tabs or filters
  useEffect(() => {
    setSelectedKeys(new Set());
  }, [tab, debouncedSearch, dateMode, dateFrom, dateTo, dateSingle]);

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError('');
    try {
      setStatus(await getChromaStatus());
    } catch (err) {
      setStatusError(getErrorMessage(err, 'Could not reach ChromaDB status endpoint.'));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const loadDocuments = useCallback(async () => {
    if (tab !== 'public' && tab !== 'private') return;
    setDocsLoading(true);
    setDocsError('');
    try {
      const res = await getChromaDocuments({
        kind: tab,
        q: debouncedSearch || undefined,
        since: dateMode === 'range' ? dateFrom || undefined : undefined,
        until: dateMode === 'range' ? dateTo || undefined : undefined,
        before: dateMode === 'before' ? dateSingle || undefined : undefined,
        after: dateMode === 'after' ? dateSingle || undefined : undefined,
      });
      setDocuments(res.items);
      setPublicTotal(res.public_total);
      setPrivateTotal(res.private_total);
    } catch (err) {
      setDocsError(getErrorMessage(err, 'Could not load ChromaDB documents.'));
    } finally {
      setDocsLoading(false);
    }
  }, [tab, debouncedSearch, dateMode, dateFrom, dateTo, dateSingle]);

  const loadIntegrity = useCallback(async () => {
    setIntegrityLoading(true);
    setIntegrityError('');
    try {
      setIntegrity(await getChromaIntegrity());
    } catch (err) {
      setIntegrityError(getErrorMessage(err, 'Could not load integrity report.'));
    } finally {
      setIntegrityLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (tab === 'public' || tab === 'private') {
      void loadDocuments();
    } else if (tab === 'integrity' && !integrity && !integrityLoading) {
      void loadIntegrity();
    }
  }, [tab, loadDocuments, loadIntegrity, integrity, integrityLoading]);

  async function handleRefresh() {
    await Promise.all([
      loadStatus(),
      tab === 'public' || tab === 'private'
        ? loadDocuments()
        : tab === 'integrity'
          ? loadIntegrity()
          : Promise.resolve(),
    ]);
  }

  async function handleReconnect() {
    setReconnecting(true);
    setStatusError('');
    try {
      const next = await reconnectChroma();
      setStatus(next);
      if (next.status === 'connected') {
        toast.success('Reconnected', `ChromaDB responded in ${next.latency_ms ?? 0} ms.`);
        if (tab === 'public' || tab === 'private') void loadDocuments();
      } else {
        toast.error('Reconnect failed', next.error ?? 'ChromaDB is not reachable.');
      }
    } catch (err) {
      const msg = getErrorMessage(err, 'Could not reconnect to ChromaDB.');
      setStatusError(msg);
      toast.error('Reconnect failed', msg);
    } finally {
      setReconnecting(false);
    }
  }

  async function openDocumentDetail(item: { collection_name: string; document_id: string }) {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError('');
    setDetail(null);
    try {
      setDetail(await getChromaDocumentDetail(item.collection_name, item.document_id));
    } catch (err) {
      setDetailError(getErrorMessage(err, 'Could not load document chunks.'));
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleDownload(targets: ChromaDocumentTarget[], filenameHint?: string) {
    if (!targets.length) return;
    setDownloading(true);
    try {
      const blob = await bulkDownloadChromaDocuments(targets, 'json');
      const fallback =
        targets.length === 1 && filenameHint
          ? `${filenameHint.replace(/[^a-z0-9._-]+/gi, '_')}.chromadb.json`
          : `chromadb-${tab}-export.json`;
      triggerBlobDownload(blob, fallback);
      toast.success('Download ready', `Exported ${targets.length} document${targets.length === 1 ? '' : 's'}.`);
    } catch (err) {
      toast.error('Download failed', getErrorMessage(err, 'Could not export selected documents.'));
    } finally {
      setDownloading(false);
    }
  }

  function requestDelete(targets: ChromaDocumentTarget[], label: string, confirmText?: string) {
    setDeleteError('');
    setDeleteTargets(targets);
    setDeleteLabel(label);
    setDeleteConfirmText(confirmText);
  }

  async function confirmDelete() {
    if (!deleteTargets || deleteTargets.length === 0) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const res = await bulkDeleteChromaDocuments(deleteTargets);
      toast.success('Vectors deleted', res.message);
      setDeleteTargets(null);
      setSelectedKeys(new Set());
      if (detailOpen && detail && deleteTargets.some((t) => targetKey(t) === targetKey(detail))) {
        setDetailOpen(false);
        setDetail(null);
      }
      await Promise.all([loadStatus(), loadDocuments()]);
    } catch (err) {
      setDeleteError(getErrorMessage(err, 'Could not delete ChromaDB vectors.'));
    } finally {
      setDeleting(false);
    }
  }

  function clearFilters() {
    setSearch('');
    setDebouncedSearch('');
    setDateFrom('');
    setDateTo('');
    setDateSingle('');
  }

  const hasFilters = Boolean(search || dateFrom || dateTo || dateSingle);

  const selectedItems = useMemo(
    () => documents.filter((d) => selectedKeys.has(targetKey(d))),
    [documents, selectedKeys],
  );
  const allVisibleSelected = documents.length > 0 && selectedItems.length === documents.length;

  function toggleSelectAll(checked: boolean) {
    if (checked) {
      setSelectedKeys(new Set(documents.map(targetKey)));
    } else {
      setSelectedKeys(new Set());
    }
  }

  function toggleRow(item: ChromaDocumentItem, checked: boolean) {
    const key = targetKey(item);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  const tabs: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: 'public', label: 'Public', count: publicTotal },
    { key: 'private', label: 'Private', count: privateTotal },
    { key: 'config', label: 'Configuration' },
    { key: 'integrity', label: 'Integrity' },
    { key: 'ocr', label: 'OCR Outcomes' },
  ];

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
                ChromaDB
              </h1>
              {statusPill(status?.status, status?.latency_ms)}
            </div>
          </>
        }
        right={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg"
              onClick={() => void handleRefresh()}
              disabled={statusLoading || docsLoading}
            >
              <RefreshCw className={statusLoading || docsLoading ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button
              type="button"
              size="sm"
              className="rounded-lg"
              onClick={() => void handleReconnect()}
              disabled={reconnecting}
            >
              <Plug className={reconnecting ? 'size-3.5 animate-pulse' : 'size-3.5'} aria-hidden="true" />
              <span>{reconnecting ? 'Reconnecting…' : 'Reconnect'}</span>
            </Button>
            <NewChatButton />
            <ThemeToggle />
          </>
        }
      />

      <div data-snow-soft className="mx-auto w-full max-w-6xl space-y-5 px-5 py-5 sm:px-8">
        <p className="text-sm text-muted-foreground fade-up">
          Browse, inspect, filter, export, and manage public and private vector documents.
        </p>

        {(statusError || status?.error) && (
          <div
            className="flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
            role="alert"
          >
            <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
            <span>{statusError || status?.error}</span>
          </div>
        )}

        {/* KPI summary strip */}
        <section className="rounded-xl border border-border bg-card" aria-label="Vector summary">
          <div className="grid grid-cols-2 divide-y divide-border md:grid-cols-4 md:divide-x md:divide-y-0">
            <div className="flex flex-col justify-center gap-1 px-5 py-3.5">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Total vectors
              </span>
              <strong className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                {status ? status.total_vectors.toLocaleString() : '–'}
              </strong>
            </div>
            <div className="flex flex-col justify-center gap-1 border-l border-border px-5 py-3.5 md:border-l-0">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Public vectors
              </span>
              <strong className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                {status ? status.public_vectors.toLocaleString() : '–'}
              </strong>
            </div>
            <div className="flex flex-col justify-center gap-1 px-5 py-3.5">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Private vectors
              </span>
              <strong className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                {status ? status.private_vectors.toLocaleString() : '–'}
              </strong>
            </div>
            <div className="flex flex-col justify-center gap-1 border-l border-border px-5 py-3.5 md:border-l-0">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Collections
              </span>
              <strong className="text-xl font-semibold tracking-tight text-foreground tabular-nums">
                {status ? status.collection_count.toLocaleString() : '–'}
              </strong>
            </div>
          </div>
        </section>

        {/* Tabs */}
        <nav className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2" aria-label="ChromaDB sections">
          {tabs.map((t) => {
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.key)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {t.key === 'public' && <Database size={14} aria-hidden="true" />}
                {t.key === 'private' && <Lock size={14} aria-hidden="true" />}
                <span>{t.label}</span>
                {typeof t.count === 'number' && (
                  <span
                    className={`rounded-full px-1.5 py-px text-[11px] font-medium tabular-nums ${
                      active ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Public / Private Documents Explorer */}
        {(tab === 'public' || tab === 'private') && (
          <section
            className="panel card-in space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5"
            aria-label={tab === 'public' ? 'Public documents' : 'Private documents'}
          >
            {/* Filter toolbar */}
            <div className="flex flex-wrap items-center gap-2.5 border-b border-border pb-3.5">
              <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  placeholder="Search filename, ID, or owner"
                  aria-label="Search ChromaDB documents"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 pl-9"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2.5 sm:ml-auto">
                <div className="relative inline-flex items-center">
                  <select
                    aria-label="Date filter mode"
                    value={dateMode}
                    onChange={(e) => setDateMode(e.target.value as DateFilterMode)}
                    className="h-9 appearance-none rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                  >
                    <option value="range" className="bg-card text-foreground">
                      Date range
                    </option>
                    <option value="before" className="bg-card text-foreground">
                      Before date
                    </option>
                    <option value="after" className="bg-card text-foreground">
                      After date
                    </option>
                  </select>
                  <ChevronDown
                    size={14}
                    className="pointer-events-none absolute right-2.5 text-muted-foreground"
                    aria-hidden="true"
                  />
                </div>

                {dateMode === 'range' ? (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <span>From</span>
                      <Input
                        type="date"
                        aria-label="From date"
                        value={dateFrom}
                        onChange={(e) => setDateFrom(e.target.value)}
                        className="h-9 w-[142px] tabular-nums dark:[color-scheme:dark]"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <span>To</span>
                      <Input
                        type="date"
                        aria-label="To date"
                        value={dateTo}
                        onChange={(e) => setDateTo(e.target.value)}
                        className="h-9 w-[142px] tabular-nums dark:[color-scheme:dark]"
                      />
                    </label>
                  </>
                ) : (
                  <Input
                    type="date"
                    aria-label={dateMode === 'before' ? 'Before date' : 'After date'}
                    value={dateSingle}
                    onChange={(e) => setDateSingle(e.target.value)}
                    className="h-9 w-[148px] tabular-nums dark:[color-scheme:dark]"
                  />
                )}

                {hasFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={clearFilters}
                    className="h-9 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <X size={14} aria-hidden="true" />
                    <span>Clear</span>
                  </Button>
                )}
              </div>
            </div>

            {/* Bulk actions bar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {selectedItems.length > 0 ? (
                  <>
                    <span className="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-text)] tabular-nums">
                      {selectedItems.length} selected
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      disabled={downloading}
                      onClick={() =>
                        void handleDownload(
                          selectedItems.map((d) => ({
                            collection_name: d.collection_name,
                            document_id: d.document_id,
                          })),
                        )
                      }
                    >
                      <Download size={13} aria-hidden="true" />
                      Download selected
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 border-[var(--danger-border)] bg-transparent text-xs text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                      onClick={() =>
                        requestDelete(
                          selectedItems.map((d) => ({
                            collection_name: d.collection_name,
                            document_id: d.document_id,
                          })),
                          `${selectedItems.length} selected ${tab} document${selectedItems.length === 1 ? '' : 's'}`,
                        )
                      }
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      Delete selected
                    </Button>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    Showing {documents.length} {tab} {documents.length === 1 ? 'document' : 'documents'}
                  </span>
                )}
              </div>

              {documents.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 border-[var(--danger-border)] bg-transparent text-xs text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                  onClick={() =>
                    requestDelete(
                      documents.map((d) => ({
                        collection_name: d.collection_name,
                        document_id: d.document_id,
                      })),
                      `all ${documents.length} visible ${tab} document${documents.length === 1 ? '' : 's'}`,
                      'DELETE ALL',
                    )
                  }
                >
                  <Trash2 size={13} aria-hidden="true" />
                  Delete all
                </Button>
              )}
            </div>

            {docsError && (
              <div
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
                role="alert"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
                  <span>{docsError}</span>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => void loadDocuments()}>
                  Retry
                </Button>
              </div>
            )}

            {docsLoading ? (
              <div className="space-y-2.5" aria-busy="true">
                {Array.from({ length: 5 }, (_, i) => (
                  <ContentSkeleton key={i} className="h-12 w-full rounded-md" />
                ))}
              </div>
            ) : documents.length === 0 ? (
              <div className="empty-state">
                <span className="empty-state__icon">
                  <FileText size={28} aria-hidden="true" />
                </span>
                <h3>No {tab} documents found</h3>
                <p>
                  {hasFilters
                    ? 'Try clearing your search or date filters.'
                    : `No indexed ${tab} vectors exist in ChromaDB right now.`}
                </p>
              </div>
            ) : (
              <div className="-mx-1 overflow-x-auto px-1">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col" className="w-[40px]">
                        <Checkbox
                          checked={allVisibleSelected}
                          onCheckedChange={(checked) => toggleSelectAll(Boolean(checked))}
                          aria-label="Select all documents"
                        />
                      </TableHead>
                      <TableHead scope="col" className="min-w-[220px]">
                        Document
                      </TableHead>
                      <TableHead scope="col" className="min-w-[200px]">
                        Owner / Uploader
                      </TableHead>
                      <TableHead scope="col" numeric className="w-[90px]">
                        Chunks
                      </TableHead>
                      <TableHead scope="col" className="w-[155px]">
                        Uploaded
                      </TableHead>
                      <TableHead scope="col" className="w-[1%] whitespace-nowrap text-end">
                        Actions
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {documents.map((doc) => {
                      const key = targetKey(doc);
                      const checked = selectedKeys.has(key);
                      return (
                        <TableRow key={key} data-testid="chroma-doc-row">
                          <TableCell>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(val) => toggleRow(doc, Boolean(val))}
                              aria-label={`Select ${doc.filename ?? doc.document_id}`}
                            />
                          </TableCell>
                          <TableCell className="max-w-[280px]">
                            <button
                              type="button"
                              onClick={() => void openDocumentDetail(doc)}
                              className="group block max-w-full text-left"
                            >
                              <div className="truncate text-sm font-medium text-foreground group-hover:text-[var(--accent-text)]">
                                {doc.filename ?? 'Untitled document'}
                              </div>
                              <code className="text-[11px] text-muted-foreground tabular-nums">
                                {doc.document_id.slice(0, 12)}
                              </code>
                            </button>
                          </TableCell>
                          <TableCell className="max-w-[240px]">
                            {doc.owner_email ? (
                              <div className="min-w-0">
                                <div className="truncate text-xs font-medium text-foreground" title={doc.owner_email}>
                                  {doc.owner_email}
                                </div>
                                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                  <span className="truncate">{doc.owner_name ?? 'No name'}</span>
                                  {doc.owner_role === 'admin' && (
                                    <span className="inline-flex shrink-0 items-center rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-medium text-[var(--accent-text)]">
                                      Admin
                                    </span>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {doc.owner_user_id ? doc.owner_user_id.slice(0, 12) : 'Unknown'}
                              </span>
                            )}
                          </TableCell>
                          <TableCell numeric className="whitespace-nowrap tabular-nums text-foreground">
                            {doc.chunk_count.toLocaleString()}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            {doc.created_at ? (
                              <span title={formatDate(doc.created_at)}>
                                <span className="block text-xs font-medium text-foreground tabular-nums">
                                  {relativeTime(doc.created_at)}
                                </span>
                                <small className="text-[11px] text-muted-foreground tabular-nums">
                                  {formatDate(doc.created_at)}
                                </small>
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5 text-xs"
                                onClick={() => void openDocumentDetail(doc)}
                              >
                                <Eye size={13} aria-hidden="true" />
                                View
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="size-8"
                                aria-label={`Download ${doc.filename ?? doc.document_id}`}
                                disabled={downloading}
                                onClick={() =>
                                  void handleDownload(
                                    [{ collection_name: doc.collection_name, document_id: doc.document_id }],
                                    doc.filename ?? doc.document_id,
                                  )
                                }
                              >
                                <Download size={13} aria-hidden="true" />
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="size-8 border-[var(--danger-border)] bg-transparent text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                                aria-label={`Delete ${doc.filename ?? doc.document_id}`}
                                onClick={() =>
                                  requestDelete(
                                    [{ collection_name: doc.collection_name, document_id: doc.document_id }],
                                    doc.filename ?? doc.document_id,
                                  )
                                }
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        )}

        {/* Configuration tab */}
        {tab === 'config' && (
          <section className="rounded-xl border border-border bg-card p-5" aria-label="ChromaDB configuration">
            <h2 className="text-base font-semibold text-foreground">Connection &amp; Embedding Configuration</h2>
            <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[
                ['Host', status?.host ?? '–'],
                ['Port', status?.port ?? '–'],
                ['Version', status?.version ?? '–'],
                ['Public collection', status?.public_collection ?? '–'],
                ['Private template', status?.private_collection_template ?? '–'],
                ['Embedding model', status?.embedding_model ?? '–'],
                ['Model version', status?.embedding_model_version ?? '–'],
                ['Dimensions', status?.embedding_dim ?? '–'],
                ['Batch size', status?.embedding_batch_size ?? '–'],
              ].map(([label, val]) => (
                <div key={String(label)} className="rounded-lg border border-border bg-background/40 px-3.5 py-2.5">
                  <dt className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{label}</dt>
                  <dd className="mt-1 truncate font-mono text-xs text-foreground tabular-nums" title={String(val)}>
                    {String(val)}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        {/* Integrity tab */}
        {tab === 'integrity' && (
          <section className="space-y-4 rounded-xl border border-border bg-card p-5" aria-label="Integrity report">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-foreground">Cross-layer integrity report</h2>
              <Button type="button" variant="outline" size="sm" onClick={() => void loadIntegrity()} disabled={integrityLoading}>
                <RefreshCw className={integrityLoading ? 'animate-spin' : undefined} aria-hidden="true" />
                Reload
              </Button>
            </div>
            {integrityError && (
              <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]" role="alert">
                {integrityError}
              </div>
            )}
            {integrityLoading ? (
              <ContentSkeleton className="h-24 w-full rounded-md" />
            ) : !integrity || !integrity.available ? (
              <div className="empty-state">
                <span className="empty-state__icon">
                  <ShieldCheck size={28} aria-hidden="true" />
                </span>
                <h3>No integrity report yet</h3>
                <p>Expected report file: {integrity?.source ?? 'INTEGRITY_REPORT_PATH'}.</p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap gap-3 text-xs text-muted-foreground tabular-nums">
                  <span>Generated: {integrity.generated_at ? formatDate(integrity.generated_at) : '—'}</span>
                  <span>Issues: {integrity.issues_count}</span>
                  <span>Critical: {integrity.critical_count}</span>
                </div>
                <pre className="max-h-[420px] overflow-auto rounded-lg border border-border bg-background/50 p-3 font-mono text-xs text-foreground">
                  {JSON.stringify(integrity, null, 2)}
                </pre>
              </div>
            )}
          </section>
        )}

        {/* OCR Outcomes tab (preserved) */}
        {tab === 'ocr' && <OcrOutcomesPanel />}

        {/* Full Document & Chunk Viewer Modal */}
        <Modal
          open={detailOpen}
          title={detail?.filename ?? 'Document chunks'}
          size="lg"
          onClose={() => setDetailOpen(false)}
          footer={
            detail ? (
              <div className="flex w-full items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="border-[var(--danger-border)] bg-transparent text-[var(--danger)] hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                  onClick={() =>
                    requestDelete(
                      [{ collection_name: detail.collection_name, document_id: detail.document_id }],
                      detail.filename ?? detail.document_id,
                    )
                  }
                >
                  <Trash2 size={14} aria-hidden="true" />
                  Delete vectors
                </Button>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={downloading}
                    onClick={() =>
                      void handleDownload(
                        [{ collection_name: detail.collection_name, document_id: detail.document_id }],
                        detail.filename ?? detail.document_id,
                      )
                    }
                  >
                    <Download size={14} aria-hidden="true" />
                    Download JSON
                  </Button>
                  <Button type="button" size="sm" onClick={() => setDetailOpen(false)}>
                    Close
                  </Button>
                </div>
              </div>
            ) : undefined
          }
        >
          {detailLoading ? (
            <div className="space-y-2.5" aria-busy="true">
              <ContentSkeleton className="h-16 w-full rounded-md" />
              <ContentSkeleton className="h-32 w-full rounded-md" />
            </div>
          ) : detailError ? (
            <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]" role="alert">
              {detailError}
            </div>
          ) : detail ? (
            <div className="space-y-4">
              <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Owner / Uploader</dt>
                  <dd className="mt-0.5 font-medium text-foreground">
                    {detail.owner_email ?? detail.owner_user_id ?? 'Unknown'}
                    {detail.owner_name ? ` (${detail.owner_name})` : ''}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Collection</dt>
                  <dd className="mt-0.5 font-mono text-foreground">{detail.collection_name}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Document ID</dt>
                  <dd className="mt-0.5 break-all font-mono text-foreground">{detail.document_id}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Chunks / Uploaded</dt>
                  <dd className="mt-0.5 text-foreground tabular-nums">
                    {detail.chunk_count} chunk{detail.chunk_count === 1 ? '' : 's'}
                    {detail.created_at ? ` · ${formatDate(detail.created_at)}` : ''}
                  </dd>
                </div>
              </dl>

              <details className="rounded-lg border border-border bg-background/40 px-3 py-2">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                  Full document metadata (JSON)
                </summary>
                <pre className="mt-2 max-h-48 overflow-auto font-mono text-[11px] text-foreground">
                  {JSON.stringify(detail.metadata, null, 2)}
                </pre>
              </details>

              <div className="space-y-3">
                <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  Chunks ({detail.chunks.length})
                </h3>
                {detail.chunks.map((chunk, i) => (
                  <article key={chunk.chunk_id} className="space-y-2 rounded-lg border border-border bg-background/40 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2 text-[11px] text-muted-foreground">
                      <span className="font-semibold text-foreground tabular-nums">
                        Chunk #{chunk.chunk_index !== null ? chunk.chunk_index : i}
                      </span>
                      <code className="truncate">{chunk.chunk_id}</code>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">
                      {chunk.content ?? chunk.preview ?? '—'}
                    </p>
                    {chunk.metadata && Object.keys(chunk.metadata).length > 0 && (
                      <details>
                        <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">
                          Chunk metadata
                        </summary>
                        <pre className="mt-1.5 max-h-36 overflow-auto rounded bg-muted/40 p-2 font-mono text-[11px] text-foreground">
                          {JSON.stringify(chunk.metadata, null, 2)}
                        </pre>
                      </details>
                    )}
                  </article>
                ))}
              </div>
            </div>
          ) : null}
        </Modal>

        {/* Delete Confirmation Dialog */}
        <ConfirmActionDialog
          open={deleteTargets !== null}
          tone="danger"
          icon={<Trash2 size={20} />}
          title={`Delete vectors for ${deleteLabel}?`}
          confirmLabel="Delete vectors"
          busyLabel="Deleting"
          confirmText={deleteConfirmText}
          busy={deleting}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onCancel={() => {
            if (!deleting) setDeleteTargets(null);
          }}
        >
          <p>
            This permanently removes the selected vector chunks from ChromaDB. Postgres document records are not
            deleted. This cannot be undone.
          </p>
        </ConfirmActionDialog>
      </div>
    </div>
  );
}
