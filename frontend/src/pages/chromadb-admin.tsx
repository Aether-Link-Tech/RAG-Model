// /admin/chromadb — admin ChromaDB explorer with Public/Private tabs, in-page chunks explorer, scoped chunk search & bulk CRUD.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  Database,
  Eye,
  FileText,
  Lock,
  PanelLeft,
  Plug,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { GlassToolbar } from '../components/glass';
import ConfirmActionDialog from '../components/ConfirmActionDialog';
import ChromaChunksTable, { type ChromaChunkRow } from '@/components/admin/ChromaChunksTable';
import ChromaDownloadMenu, {
  getChromaExportExtension,
  getChromaExportFormatOption,
} from '@/components/admin/ChromaDownloadMenu';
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
  getSearchSettings,
  reconnectChroma,
} from '../services/adminService';
import { queryRetrieval } from '../services/searchService';
import { session } from '../services/session';
import { getErrorMessage } from '../services/api';
import { formatDate, relativeTime } from '../utils/format';
import type {
  ChromaDocumentDetail,
  ChromaDocumentItem,
  ChromaDocumentTarget,
  ChromaExportFormat,
  ChromaIntegrityReport,
  ChromaStatus,
  RetrievalQueryResponse,
  RetrievalSearchMode,
} from '../types';

type TabKey = 'public' | 'private' | 'config' | 'integrity' | 'ocr';
type ExplorerMode = 'documents' | 'search';
type DateFilterMode = 'range' | 'before' | 'after';

const MAX_EXPORT_DOCUMENTS = 500;
const TOP_K_OPTIONS = [10, 20, 50] as const;

function buildFallbackFilename(
  targets: ChromaDocumentTarget[],
  format: ChromaExportFormat,
  tab: TabKey,
  filenameHint?: string,
): string {
  const isBulk = targets.length > 1;
  if (format === 'original' && !isBulk && filenameHint) {
    return filenameHint.replace(/[^a-z0-9._-]+/gi, '_');
  }
  const ext = getChromaExportExtension(format, isBulk);
  if (!isBulk && filenameHint) {
    const safeBase = filenameHint.replace(/[^a-z0-9._-]+/gi, '_');
    return `${safeBase}.chromadb${ext}`;
  }
  return `chromadb-${tab}-export${ext}`;
}

function targetKey(item: { collection_name: string; document_id: string }): string {
  return `${item.collection_name}::${item.document_id}`;
}

function groupChunkRowsIntoTargets(rows: ChromaChunkRow[]): ChromaDocumentTarget[] {
  const map = new Map<string, ChromaDocumentTarget>();
  for (const row of rows) {
    if (!row.collection_name || !row.document_id) continue;
    const key = `${row.collection_name}::${row.document_id}`;
    const existing = map.get(key);
    if (existing) {
      existing.chunk_ids = [...(existing.chunk_ids ?? []), row.chunk_id];
    } else {
      map.set(key, {
        collection_name: row.collection_name,
        document_id: row.document_id,
        chunk_ids: [row.chunk_id],
      });
    }
  }
  return Array.from(map.values());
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
  const [explorerMode, setExplorerMode] = useState<ExplorerMode>('documents');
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

  // Document list filters
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [dateMode, setDateMode] = useState<DateFilterMode>('range');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dateSingle, setDateSingle] = useState('');

  // Selection for bulk document actions
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);

  // Delete dialog state (supports both document-level and chunk-level targets)
  const [deleteTargets, setDeleteTargets] = useState<ChromaDocumentTarget[] | null>(null);
  const [deleteLabel, setDeleteLabel] = useState('');
  const [deleteConfirmText, setDeleteConfirmText] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  // In-page document drill-down state
  const [activeDocument, setActiveDocument] = useState<{
    collection_name: string;
    document_id: string;
    filename?: string | null;
  } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detail, setDetail] = useState<ChromaDocumentDetail | null>(null);
  const [chunkFilter, setChunkFilter] = useState('');

  // Shared chunk selection & copy state (used in both drill-down and chunk search)
  const [selectedChunkIds, setSelectedChunkIds] = useState<Set<string>>(new Set());
  const [copiedChunkId, setCopiedChunkId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Scoped chunk search state
  const [chunkSearchQuery, setChunkSearchQuery] = useState('');
  const [chunkSearchMode, setChunkSearchMode] = useState<RetrievalSearchMode>('hybrid');
  const [chunkSearchTopK, setChunkSearchTopK] = useState<number>(20);
  const [chunkSearchLoading, setChunkSearchLoading] = useState(false);
  const [chunkSearchError, setChunkSearchError] = useState('');
  const [chunkSearchResponse, setChunkSearchResponse] = useState<RetrievalQueryResponse | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  // Integrity report
  const [integrity, setIntegrity] = useState<ChromaIntegrityReport | null>(null);
  const [integrityLoading, setIntegrityLoading] = useState(false);
  const [integrityError, setIntegrityError] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      searchAbortRef.current?.abort();
    };
  }, []);

  // Clear document selections when switching tabs or filters
  useEffect(() => {
    setSelectedKeys(new Set());
  }, [tab, debouncedSearch, dateMode, dateFrom, dateTo, dateSingle]);

  // Reset drill-down, chunk selections, and scoped search when switching tabs
  useEffect(() => {
    searchAbortRef.current?.abort();
    setActiveDocument(null);
    setDetail(null);
    setDetailError('');
    setDetailLoading(false);
    setChunkFilter('');
    setSelectedChunkIds(new Set());
    setChunkSearchResponse(null);
    setChunkSearchError('');
    setChunkSearchLoading(false);
  }, [tab]);

  // Clear chunk selections when switching explorer mode
  useEffect(() => {
    setSelectedChunkIds(new Set());
  }, [explorerMode]);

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

  // Best-effort: initialize chunk search mode from system search settings
  useEffect(() => {
    let active = true;
    if (typeof getSearchSettings !== 'function') return;
    Promise.resolve(getSearchSettings())
      .then((settings) => {
        if (active && settings?.search_mode) {
          setChunkSearchMode(settings.search_mode);
        }
      })
      .catch(() => {
        // Non-blocking: fall back to default 'hybrid'
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (tab === 'public' || tab === 'private') {
      void loadDocuments();
    } else if (tab === 'integrity' && !integrity && !integrityLoading) {
      void loadIntegrity();
    }
  }, [tab, loadDocuments, loadIntegrity, integrity, integrityLoading]);

  const openDocumentDetail = useCallback(
    async (item: { collection_name: string; document_id: string; filename?: string | null }) => {
      setActiveDocument(item);
      setDetailLoading(true);
      setDetailError('');
      setDetail(null);
      setChunkFilter('');
      setSelectedChunkIds(new Set());
      try {
        setDetail(await getChromaDocumentDetail(item.collection_name, item.document_id));
      } catch (err) {
        setDetailError(getErrorMessage(err, 'Could not load document chunks.'));
      } finally {
        setDetailLoading(false);
      }
    },
    [],
  );

  function closeDocumentDetail() {
    setActiveDocument(null);
    setDetail(null);
    setDetailError('');
    setDetailLoading(false);
    setChunkFilter('');
    setSelectedChunkIds(new Set());
  }

  async function handleRefresh() {
    const tasks: Array<Promise<unknown>> = [loadStatus()];
    if (tab === 'public' || tab === 'private') {
      tasks.push(loadDocuments());
      if (activeDocument) {
        tasks.push(openDocumentDetail(activeDocument));
      }
    } else if (tab === 'integrity') {
      tasks.push(loadIntegrity());
    }
    await Promise.all(tasks);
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

  async function handleDownload(
    targets: ChromaDocumentTarget[],
    format: ChromaExportFormat,
    filenameHint?: string,
  ) {
    if (!targets.length) return;
    if (targets.length > MAX_EXPORT_DOCUMENTS) {
      toast.error(
        'Export limit exceeded',
        `Select at most ${MAX_EXPORT_DOCUMENTS} documents per export.`,
      );
      return;
    }
    setDownloading(true);
    try {
      const result = await bulkDownloadChromaDocuments(targets, format);
      const filename =
        result.filename || buildFallbackFilename(targets, result.format, tab, filenameHint);
      triggerBlobDownload(result.blob, filename);

      const formatOption = getChromaExportFormatOption(result.format);
      const formatLabel =
        targets.length > 1 && formatOption.bulkLabel ? formatOption.bulkLabel : formatOption.label;
      const docPart = `${result.documentCount} document${result.documentCount === 1 ? '' : 's'}`;
      const chunkPart =
        result.format !== 'original' && result.chunkCount > 0
          ? ` (${result.chunkCount.toLocaleString()} chunk${result.chunkCount === 1 ? '' : 's'})`
          : '';
      const skippedPart = result.skippedCount > 0 ? ` · ${result.skippedCount} skipped` : '';
      toast.success('Download ready', `Exported ${docPart}${chunkPart} as ${formatLabel}${skippedPart}.`);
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
    const targetsSnapshot = deleteTargets;
    setDeleting(true);
    setDeleteError('');
    try {
      const res = await bulkDeleteChromaDocuments(targetsSnapshot);
      toast.success('Vectors deleted', res.message);
      setDeleteTargets(null);
      setSelectedKeys(new Set());
      setSelectedChunkIds(new Set());

      // Remove deleted chunks from active chunk search results if any
      const deletedChunkIdSet = new Set<string>();
      const deletedWholeDocKeys = new Set<string>();
      for (const t of targetsSnapshot) {
        if (t.chunk_ids && t.chunk_ids.length > 0) {
          for (const cid of t.chunk_ids) deletedChunkIdSet.add(cid);
        } else {
          deletedWholeDocKeys.add(targetKey(t));
        }
      }
      if (chunkSearchResponse) {
        setChunkSearchResponse((prev) =>
          prev
            ? {
                ...prev,
                results: prev.results.filter((hit) => {
                  if (deletedChunkIdSet.has(hit.chroma_id)) return false;
                  if (
                    hit.document_id &&
                    targetsSnapshot.some(
                      (t) =>
                        (!t.chunk_ids || t.chunk_ids.length === 0) &&
                        t.document_id === hit.document_id,
                    )
                  ) {
                    return false;
                  }
                  return true;
                }),
              }
            : null,
        );
      }

      if (activeDocument) {
        const activeKey = targetKey(activeDocument);
        const wholeActiveDeleted = deletedWholeDocKeys.has(activeKey);
        const chunksDeletedInActive = targetsSnapshot.some(
          (t) => targetKey(t) === activeKey && t.chunk_ids && t.chunk_ids.length > 0,
        );

        if (wholeActiveDeleted) {
          closeDocumentDetail();
          await Promise.all([loadStatus(), loadDocuments()]);
        } else if (chunksDeletedInActive) {
          try {
            const refreshed = await getChromaDocumentDetail(
              activeDocument.collection_name,
              activeDocument.document_id,
            );
            if (!refreshed.chunks.length) {
              closeDocumentDetail();
              await Promise.all([loadStatus(), loadDocuments()]);
            } else {
              setDetail(refreshed);
              await Promise.all([loadStatus(), loadDocuments()]);
            }
          } catch {
            // Document no longer has any vectors in ChromaDB
            closeDocumentDetail();
            await Promise.all([loadStatus(), loadDocuments()]);
          }
        } else {
          await Promise.all([loadStatus(), loadDocuments()]);
        }
      } else {
        await Promise.all([loadStatus(), loadDocuments()]);
      }
    } catch (err) {
      setDeleteError(getErrorMessage(err, 'Could not delete ChromaDB vectors.'));
    } finally {
      setDeleting(false);
    }
  }

  async function handleCopyChunk(row: ChromaChunkRow) {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API is not available in this browser.');
      }
      await navigator.clipboard.writeText(row.content);
      setCopiedChunkId(row.chunk_id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedChunkId(null), 1800);
      toast.success('Copied', 'Chunk text copied to clipboard.');
    } catch (err) {
      toast.error('Copy failed', getErrorMessage(err, 'Could not copy chunk text.'));
    }
  }

  function handleExportSingleChunk(row: ChromaChunkRow, format: ChromaExportFormat) {
    if (!row.collection_name || !row.document_id) return;
    const hint = row.filename
      ? `${row.filename}-chunk-${row.chunk_index ?? row.chunk_id.slice(0, 8)}`
      : `chunk-${row.chunk_id.slice(0, 12)}`;
    void handleDownload(
      [
        {
          collection_name: row.collection_name,
          document_id: row.document_id,
          chunk_ids: [row.chunk_id],
        },
      ],
      format,
      hint,
    );
  }

  function handleDeleteSingleChunk(row: ChromaChunkRow) {
    if (!row.collection_name || !row.document_id) return;
    const label =
      row.chunk_index !== null && row.chunk_index !== undefined
        ? `chunk #${row.chunk_index} (${row.filename ?? row.document_id})`
        : `chunk ${row.chunk_id}`;
    requestDelete(
      [
        {
          collection_name: row.collection_name,
          document_id: row.document_id,
          chunk_ids: [row.chunk_id],
        },
      ],
      label,
    );
  }

  async function handleChunkSearchSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = chunkSearchQuery.trim();
    if (!trimmed || (tab !== 'public' && tab !== 'private')) return;

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setChunkSearchLoading(true);
    setChunkSearchError('');
    setSelectedChunkIds(new Set());
    try {
      const res = await queryRetrieval(
        {
          query: trimmed,
          top_k: chunkSearchTopK,
          mode: chunkSearchMode,
          include_public: tab === 'public',
          include_private: tab === 'private',
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setChunkSearchResponse(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      setChunkSearchError(getErrorMessage(err, 'Could not search ChromaDB chunks.'));
    } finally {
      if (!controller.signal.aborted) {
        setChunkSearchLoading(false);
      }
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
  const overExportLimit = selectedItems.length > MAX_EXPORT_DOCUMENTS;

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

  // Drill-down chunk rows & local filter
  const detailChunkRows = useMemo<ChromaChunkRow[]>(() => {
    if (!detail) return [];
    return detail.chunks.map((chunk) => {
      const meta = chunk.metadata ?? {};
      const page = typeof meta.page === 'number' ? meta.page : null;
      const section = typeof meta.section === 'string' && meta.section ? meta.section : null;
      return {
        chunk_id: chunk.chunk_id,
        document_id: detail.document_id,
        collection_name: detail.collection_name,
        filename: detail.filename,
        chunk_index: chunk.chunk_index,
        content: chunk.content ?? chunk.preview ?? '',
        metadata: meta,
        page,
        section,
      };
    });
  }, [detail]);

  const filteredDetailChunkRows = useMemo(() => {
    const needle = chunkFilter.trim().toLowerCase();
    if (!needle) return detailChunkRows;
    return detailChunkRows.filter((row) => {
      if (row.content.toLowerCase().includes(needle)) return true;
      if (row.chunk_id.toLowerCase().includes(needle)) return true;
      if (row.chunk_index !== null && `#${row.chunk_index}`.includes(needle)) return true;
      if (row.chunk_index !== null && String(row.chunk_index).includes(needle)) return true;
      if (row.section && row.section.toLowerCase().includes(needle)) return true;
      return false;
    });
  }, [detailChunkRows, chunkFilter]);

  // Scoped search chunk rows with resolved collection_name
  const documentCollectionById = useMemo(() => {
    const map = new Map<string, string>();
    for (const doc of documents) {
      map.set(doc.document_id, doc.collection_name);
    }
    return map;
  }, [documents]);

  const searchChunkRows = useMemo<ChromaChunkRow[]>(() => {
    if (!chunkSearchResponse) return [];
    const currentUserId = session.user?.id ?? null;
    return chunkSearchResponse.results.map((hit) => {
      let collectionName: string | null = null;
      if (hit.visibility === 'public') {
        collectionName = status?.public_collection ?? null;
      } else if (hit.visibility === 'private') {
        if (hit.document_id && documentCollectionById.has(hit.document_id)) {
          collectionName = documentCollectionById.get(hit.document_id) ?? null;
        } else if (status?.private_collection_template) {
          const metaUserId =
            typeof hit.metadata?.user_id === 'string' && hit.metadata.user_id
              ? hit.metadata.user_id
              : currentUserId;
          if (metaUserId) {
            collectionName = status.private_collection_template.replace('{user_id}', metaUserId);
          }
        }
      }
      return {
        chunk_id: hit.chroma_id,
        document_id: hit.document_id ?? '',
        collection_name: collectionName,
        filename: hit.filename,
        chunk_index: hit.chunk_index,
        content: hit.document,
        metadata: hit.metadata ?? {},
        relevance: hit.relevance,
        matched_terms: hit.matched_terms,
        page: hit.page,
        section: hit.section,
      };
    });
  }, [chunkSearchResponse, documentCollectionById, status]);

  const activeChunkRows = activeDocument ? filteredDetailChunkRows : searchChunkRows;
  const selectedChunkRows = useMemo(
    () => activeChunkRows.filter((row) => selectedChunkIds.has(row.chunk_id)),
    [activeChunkRows, selectedChunkIds],
  );

  function toggleSelectAllChunks(checked: boolean) {
    if (checked) {
      setSelectedChunkIds(
        new Set(activeChunkRows.filter((r) => Boolean(r.collection_name)).map((r) => r.chunk_id)),
      );
    } else {
      setSelectedChunkIds(new Set());
    }
  }

  function toggleChunkRow(chunkId: string, checked: boolean) {
    setSelectedChunkIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(chunkId);
      else next.delete(chunkId);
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

  const tabLabel = tab === 'private' ? 'Private' : 'Public';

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
              <RefreshCw
                className={statusLoading || docsLoading ? 'size-3.5 animate-spin' : 'size-3.5'}
                aria-hidden="true"
              />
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
          </>
        }
      />

      <div className="mx-auto w-full max-w-6xl space-y-5 px-5 py-5 sm:px-8">
        <p className="text-sm text-muted-foreground fade-up">
          Browse, inspect, search, export, and manage public and private vector documents and chunks.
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

        {/* Public / Private Explorer */}
        {(tab === 'public' || tab === 'private') && (
          <section
            className="panel card-in space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5"
            aria-label={tab === 'public' ? 'Public documents' : 'Private documents'}
          >
            {/* Mode switcher when not drilled into a specific document */}
            {!activeDocument && (
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border pb-3">
                <div
                  className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5"
                  role="group"
                  aria-label="Explorer mode"
                >
                  <button
                    type="button"
                    aria-pressed={explorerMode === 'documents'}
                    onClick={() => setExplorerMode('documents')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      explorerMode === 'documents'
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <FileText size={13} aria-hidden="true" />
                    <span>Documents</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={explorerMode === 'search'}
                    onClick={() => setExplorerMode('search')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      explorerMode === 'search'
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>Search chunks</span>
                  </button>
                </div>

                {explorerMode === 'search' && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs text-muted-foreground">
                    {tab === 'public' ? (
                      <>
                        <Database size={12} aria-hidden="true" />
                        <span>Searching public chunks</span>
                      </>
                    ) : (
                      <>
                        <Lock size={12} aria-hidden="true" />
                        <span>Searching your private chunks (RLS)</span>
                      </>
                    )}
                  </span>
                )}
              </div>
            )}

            {/* 1. In-page Document Drill-Down View */}
            {activeDocument ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={closeDocumentDetail}
                    >
                      <ArrowLeft size={13} aria-hidden="true" />
                      <span>Back to {tabLabel} documents</span>
                    </Button>
                    <h2 className="truncate text-sm font-semibold text-foreground">
                      {detail?.filename ?? activeDocument.filename ?? activeDocument.document_id}
                    </h2>
                  </div>

                  {detail && (
                    <div className="flex flex-wrap items-center gap-2">
                      <ChromaDownloadMenu
                        variant="button"
                        label="Download"
                        ariaLabel={`Download ${detail.filename ?? detail.document_id}`}
                        disabled={downloading}
                        originalAvailable={detail.original_available}
                        originalUnavailableReason={detail.original_unavailable_reason}
                        onSelectFormat={(format) =>
                          void handleDownload(
                            [{ collection_name: detail.collection_name, document_id: detail.document_id }],
                            format,
                            detail.filename ?? detail.document_id,
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 border-[var(--danger-border)] bg-transparent text-xs text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                        onClick={() =>
                          requestDelete(
                            [{ collection_name: detail.collection_name, document_id: detail.document_id }],
                            detail.filename ?? detail.document_id,
                          )
                        }
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        Delete vectors
                      </Button>
                    </div>
                  )}
                </div>

                {detailLoading ? (
                  <div className="space-y-2.5" aria-busy="true">
                    <ContentSkeleton className="h-16 w-full rounded-md" />
                    <ContentSkeleton className="h-32 w-full rounded-md" />
                  </div>
                ) : detailError ? (
                  <div
                    className="flex items-center justify-between gap-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
                    role="alert"
                  >
                    <div className="flex items-center gap-2">
                      <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
                      <span>{detailError}</span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void openDocumentDetail(activeDocument)}
                    >
                      Retry
                    </Button>
                  </div>
                ) : detail ? (
                  <div className="space-y-4">
                    <dl className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                      <div>
                        <dt className="text-muted-foreground">Owner / Uploader</dt>
                        <dd className="mt-0.5 truncate font-medium text-foreground">
                          {detail.owner_email ?? detail.owner_user_id ?? 'Unknown'}
                          {detail.owner_name ? ` (${detail.owner_name})` : ''}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Collection</dt>
                        <dd className="mt-0.5 truncate font-mono text-foreground" title={detail.collection_name}>
                          {detail.collection_name}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Document ID</dt>
                        <dd className="mt-0.5 truncate font-mono text-foreground" title={detail.document_id}>
                          {detail.document_id}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Chunks / Uploaded</dt>
                        <dd className="mt-0.5 text-foreground tabular-nums">
                          {detail.chunks.length} chunk{detail.chunks.length === 1 ? '' : 's'}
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

                    {/* Local chunk filter & bulk chunk actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="relative min-w-[240px] flex-1 sm:max-w-sm">
                        <Search
                          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <Input
                          type="search"
                          placeholder="Filter chunks by text, index, or ID…"
                          aria-label="Filter chunks"
                          value={chunkFilter}
                          onChange={(e) => setChunkFilter(e.target.value)}
                          className="h-9 pl-9"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {selectedChunkRows.length > 0 ? (
                          <>
                            <span className="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-text)] tabular-nums">
                              {selectedChunkRows.length} chunk{selectedChunkRows.length === 1 ? '' : 's'} selected
                            </span>
                            <ChromaDownloadMenu
                              variant="bulk"
                              isBulk
                              includeOriginal={false}
                              align="end"
                              label="Export selected"
                              ariaLabel="Export selected chunks"
                              disabled={downloading}
                              onSelectFormat={(format) =>
                                void handleDownload(
                                  groupChunkRowsIntoTargets(selectedChunkRows),
                                  format,
                                  detail.filename ?? detail.document_id,
                                )
                              }
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 border-[var(--danger-border)] bg-transparent text-xs text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                              onClick={() =>
                                requestDelete(
                                  groupChunkRowsIntoTargets(selectedChunkRows),
                                  `${selectedChunkRows.length} selected chunk${selectedChunkRows.length === 1 ? '' : 's'}`,
                                )
                              }
                            >
                              <Trash2 size={13} aria-hidden="true" />
                              Delete selected chunks
                            </Button>
                          </>
                        ) : (
                          <span className="text-xs text-muted-foreground tabular-nums">
                            Showing {filteredDetailChunkRows.length} of {detailChunkRows.length}{' '}
                            {detailChunkRows.length === 1 ? 'chunk' : 'chunks'}
                          </span>
                        )}
                      </div>
                    </div>

                    {filteredDetailChunkRows.length === 0 ? (
                      <div className="empty-state">
                        <span className="empty-state__icon">
                          <FileText size={28} aria-hidden="true" />
                        </span>
                        <h3>No matching chunks</h3>
                        <p>
                          {chunkFilter.trim()
                            ? 'Try clearing your chunk filter.'
                            : 'This document has no stored chunks.'}
                        </p>
                      </div>
                    ) : (
                      <ChromaChunksTable
                        rows={filteredDetailChunkRows}
                        showDocumentColumn={false}
                        selectedChunkIds={selectedChunkIds}
                        onToggleSelectAll={toggleSelectAllChunks}
                        onToggleRow={toggleChunkRow}
                        onCopyChunk={(row) => void handleCopyChunk(row)}
                        copiedChunkId={copiedChunkId}
                        onExportChunk={handleExportSingleChunk}
                        onDeleteChunk={handleDeleteSingleChunk}
                        downloading={downloading}
                      />
                    )}
                  </div>
                ) : null}
              </div>
            ) : explorerMode === 'search' ? (
              /* 2. Scoped Chunk Search View */
              <div className="space-y-4">
                <form
                  onSubmit={(e) => void handleChunkSearchSubmit(e)}
                  className="flex flex-wrap items-center gap-2.5"
                >
                  <div className="relative min-w-[240px] flex-1">
                    <Search
                      className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <Input
                      type="search"
                      placeholder={`Search ${tab} chunk text or concepts…`}
                      aria-label="Search chunks query"
                      value={chunkSearchQuery}
                      onChange={(e) => setChunkSearchQuery(e.target.value)}
                      className="h-9 pl-9"
                    />
                  </div>

                  <div className="relative inline-flex items-center">
                    <select
                      aria-label="Search mode"
                      value={chunkSearchMode}
                      onChange={(e) => setChunkSearchMode(e.target.value as RetrievalSearchMode)}
                      className="h-9 appearance-none bg-none [-moz-appearance:none] [-webkit-appearance:none] rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                    >
                      <option value="hybrid" className="bg-card text-foreground">
                        Hybrid
                      </option>
                      <option value="semantic" className="bg-card text-foreground">
                        Semantic
                      </option>
                      <option value="keyword" className="bg-card text-foreground">
                        Keyword
                      </option>
                    </select>
                    <ChevronDown
                      size={14}
                      className="pointer-events-none absolute right-2.5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </div>

                  <div className="relative inline-flex items-center">
                    <select
                      aria-label="Top K results"
                      value={chunkSearchTopK}
                      onChange={(e) => setChunkSearchTopK(Number(e.target.value))}
                      className="h-9 appearance-none bg-none [-moz-appearance:none] [-webkit-appearance:none] rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 tabular-nums dark:bg-input/30"
                    >
                      {TOP_K_OPTIONS.map((k) => (
                        <option key={k} value={k} className="bg-card text-foreground">
                          Top {k}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={14}
                      className="pointer-events-none absolute right-2.5 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </div>

                  <Button
                    type="submit"
                    size="sm"
                    className="h-9 px-4"
                    disabled={chunkSearchLoading || !chunkSearchQuery.trim()}
                  >
                    <Search size={14} aria-hidden="true" />
                    <span>{chunkSearchLoading ? 'Searching…' : 'Search'}</span>
                  </Button>
                </form>

                {chunkSearchError && (
                  <div
                    className="flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
                    role="alert"
                  >
                    <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
                    <span>{chunkSearchError}</span>
                  </div>
                )}

                {chunkSearchLoading ? (
                  <div className="space-y-2.5" aria-busy="true">
                    {Array.from({ length: 4 }, (_, i) => (
                      <ContentSkeleton key={i} className="h-14 w-full rounded-md" />
                    ))}
                  </div>
                ) : chunkSearchResponse ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <span className="text-xs text-muted-foreground tabular-nums">
                        Found {searchChunkRows.length} {searchChunkRows.length === 1 ? 'chunk' : 'chunks'} in{' '}
                        {Math.round(chunkSearchResponse.took_ms)} ms
                        {chunkSearchResponse.message ? ` · ${chunkSearchResponse.message}` : ''}
                      </span>

                      {selectedChunkRows.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-text)] tabular-nums">
                            {selectedChunkRows.length} chunk{selectedChunkRows.length === 1 ? '' : 's'} selected
                          </span>
                          <ChromaDownloadMenu
                            variant="bulk"
                            isBulk
                            includeOriginal={false}
                            align="end"
                            label="Export selected"
                            ariaLabel="Export selected chunks"
                            disabled={downloading}
                            onSelectFormat={(format) =>
                              void handleDownload(
                                groupChunkRowsIntoTargets(selectedChunkRows),
                                format,
                              )
                            }
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-8 border-[var(--danger-border)] bg-transparent text-xs text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                            onClick={() =>
                              requestDelete(
                                groupChunkRowsIntoTargets(selectedChunkRows),
                                `${selectedChunkRows.length} selected chunk${selectedChunkRows.length === 1 ? '' : 's'}`,
                              )
                            }
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            Delete selected chunks
                          </Button>
                        </div>
                      )}
                    </div>

                    {searchChunkRows.length === 0 ? (
                      <div className="empty-state">
                        <span className="empty-state__icon">
                          <Search size={28} aria-hidden="true" />
                        </span>
                        <h3>No matching {tab} chunks</h3>
                        <p>
                          {chunkSearchResponse.message ??
                            'Try a different query or switch between Hybrid, Semantic, and Keyword modes.'}
                        </p>
                      </div>
                    ) : (
                      <ChromaChunksTable
                        rows={searchChunkRows}
                        showDocumentColumn={true}
                        selectedChunkIds={selectedChunkIds}
                        onToggleSelectAll={toggleSelectAllChunks}
                        onToggleRow={toggleChunkRow}
                        onCopyChunk={(row) => void handleCopyChunk(row)}
                        copiedChunkId={copiedChunkId}
                        onExportChunk={handleExportSingleChunk}
                        onDeleteChunk={handleDeleteSingleChunk}
                        onOpenDocument={(row) => {
                          if (row.collection_name && row.document_id) {
                            void openDocumentDetail({
                              collection_name: row.collection_name,
                              document_id: row.document_id,
                              filename: row.filename,
                            });
                          }
                        }}
                        downloading={downloading}
                      />
                    )}
                  </div>
                ) : (
                  <div className="empty-state">
                    <span className="empty-state__icon">
                      <Sparkles size={28} aria-hidden="true" />
                    </span>
                    <h3>Search {tab} chunks directly</h3>
                    <p>
                      Run hybrid, semantic, or keyword retrieval across{' '}
                      {tab === 'public' ? 'the public collection' : 'your private collection (RLS)'}.
                    </p>
                  </div>
                )}
              </div>
            ) : (
              /* 3. Documents List View */
              <>
                {/* Filter toolbar */}
                <div className="flex flex-wrap items-center gap-2.5 border-b border-border pb-3.5">
                  <div className="relative min-w-[260px] flex-1 lg:max-w-sm">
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
                        className="h-9 appearance-none bg-none [-moz-appearance:none] [-webkit-appearance:none] rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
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
                        <ChromaDownloadMenu
                          variant="bulk"
                          isBulk
                          align="start"
                          label="Download selected"
                          ariaLabel="Download selected documents"
                          disabled={downloading || overExportLimit}
                          disabledTitle={
                            overExportLimit
                              ? `Select at most ${MAX_EXPORT_DOCUMENTS} documents per export`
                              : undefined
                          }
                          onSelectFormat={(format) =>
                            void handleDownload(
                              selectedItems.map((d) => ({
                                collection_name: d.collection_name,
                                document_id: d.document_id,
                              })),
                              format,
                            )
                          }
                        />
                        {overExportLimit && (
                          <span
                            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--warn)]"
                            role="status"
                          >
                            <AlertTriangle size={13} aria-hidden="true" />
                            Export limit: max {MAX_EXPORT_DOCUMENTS} documents
                          </span>
                        )}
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
                  <Table className="min-w-[680px] table-fixed">
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col" className="w-10 px-3">
                          <Checkbox
                            checked={allVisibleSelected}
                            onCheckedChange={(checked) => toggleSelectAll(Boolean(checked))}
                            aria-label="Select all documents"
                          />
                        </TableHead>
                        <TableHead scope="col" className="w-[33%] px-3">
                          Document
                        </TableHead>
                        <TableHead scope="col" className="w-[27%] px-3">
                          Owner / Uploader
                        </TableHead>
                        <TableHead scope="col" numeric className="w-[68px] px-3">
                          Chunks
                        </TableHead>
                        <TableHead scope="col" className="w-[108px] px-3">
                          Uploaded
                        </TableHead>
                        <TableHead scope="col" className="w-[146px] px-3 text-end">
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
                            <TableCell className="px-3">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(val) => toggleRow(doc, Boolean(val))}
                                aria-label={`Select ${doc.filename ?? doc.document_id}`}
                              />
                            </TableCell>
                            <TableCell className="min-w-0 px-3">
                              <button
                                type="button"
                                onClick={() => void openDocumentDetail(doc)}
                                className="group block w-full min-w-0 text-left"
                              >
                                <div
                                  className="truncate text-sm font-medium text-foreground group-hover:text-[var(--accent-text)]"
                                  title={doc.filename ?? 'Untitled document'}
                                >
                                  {doc.filename ?? 'Untitled document'}
                                </div>
                                <code className="block truncate text-[11px] text-muted-foreground tabular-nums">
                                  {doc.document_id.slice(0, 12)}
                                </code>
                              </button>
                            </TableCell>
                            <TableCell className="min-w-0 px-3">
                              {doc.owner_email ? (
                                <div className="min-w-0">
                                  <div
                                    className="truncate text-xs font-medium text-foreground"
                                    title={doc.owner_email}
                                  >
                                    {doc.owner_email}
                                  </div>
                                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <span className="truncate">{doc.owner_name ?? 'No name'}</span>
                                    {doc.owner_role === 'admin' && (
                                      <span className="inline-flex shrink-0 items-center rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-medium text-[var(--accent-text)]">
                                        Admin
                                      </span>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <span className="block truncate text-xs text-muted-foreground">
                                  {doc.owner_user_id ? doc.owner_user_id.slice(0, 12) : 'Unknown'}
                                </span>
                              )}
                            </TableCell>
                            <TableCell numeric className="px-3 whitespace-nowrap tabular-nums text-foreground">
                              {doc.chunk_count.toLocaleString()}
                            </TableCell>
                            <TableCell className="px-3 whitespace-nowrap">
                              {doc.created_at ? (
                                <span title={formatDate(doc.created_at)} className="block min-w-0">
                                  <span className="block truncate text-xs font-medium text-foreground tabular-nums">
                                    {relativeTime(doc.created_at)}
                                  </span>
                                  <small className="block truncate text-[11px] text-muted-foreground tabular-nums">
                                    {formatDate(doc.created_at)}
                                  </small>
                                </span>
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell className="px-3 whitespace-nowrap">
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
                                <ChromaDownloadMenu
                                  variant="icon"
                                  ariaLabel={`Download ${doc.filename ?? doc.document_id}`}
                                  disabled={downloading}
                                  originalAvailable={doc.original_available}
                                  originalUnavailableReason={doc.original_unavailable_reason}
                                  onSelectFormat={(format) =>
                                    void handleDownload(
                                      [{ collection_name: doc.collection_name, document_id: doc.document_id }],
                                      format,
                                      doc.filename ?? doc.document_id,
                                    )
                                  }
                                />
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
                )}
              </>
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
