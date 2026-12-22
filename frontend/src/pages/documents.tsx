// Documents workspace (/documents): list + detail (FR-009), upload (FR-008/077),
// rename/replace (FR-010), delete (FR-011), rejection UX (FR-068).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { CircleAlert, FileStack, Globe, Lock, PanelLeft, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import UploadPanel from '../components/UploadPanel';
import DocumentDrawer from '../components/DocumentDrawer';
import CollectionsBar, { type CollectionFilter } from '../components/CollectionsBar';
import FileIcon from '../components/FileIcon';
import Modal from '../components/Modal';
import Button from '../components/Button';
import { StatusBadge, VisibilityBadge } from '../components/Badges';
import { useToast } from '../components/Toast';
import { useSession } from '../hooks/useSession';
import { deleteDocument, listDocuments, retryDocument } from '../services/documentService';
import { listCollections } from '../services/collectionService';
import { getErrorMessage } from '../services/api';
import { extensionOf, formatBytes, relativeTime } from '../utils/format';
import type { Collection, Document } from '../types';

type Filter = 'all' | 'mine' | 'shared' | 'failed';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'mine', label: 'My documents' },
  { id: 'shared', label: 'Shared with everyone' },
  { id: 'failed', label: 'Needs attention' },
];

export default function DocumentsPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const [searchParams] = useSearchParams();
  const toast = useToast();
  const { user } = useSession();
  const [docs, setDocs] = useState<Document[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collection, setCollection] = useState<CollectionFilter>('all');
  const [deleteTarget, setDeleteTarget] = useState<Document | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadCollections = useCallback(async () => {
    try {
      setCollections(await listCollections());
    } catch {
      /* the documents list still works without collections */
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
  }, [load, loadCollections]);

  // Keep polling while anything is still being processed.
  const busyCount = docs?.filter((d) => ['pending', 'queued', 'scanning', 'processing'].includes(d.status)).length ?? 0;
  useEffect(() => {
    if (!busyCount) return;
    const timer = setInterval(() => void load(true), 3000);
    return () => clearInterval(timer);
  }, [busyCount, load]);

  const stats = useMemo(() => {
    const list = docs ?? [];
    return {
      total: list.length,
      privateCount: list.filter((d) => d.visibility === 'private').length,
      publicCount: list.filter((d) => d.visibility === 'public').length,
      failed: list.filter((d) => d.status === 'failed' || d.status === 'rejected').length,
    };
  }, [docs]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (docs ?? []).filter((d) => {
      if (q && !d.filename.toLowerCase().includes(q)) return false;
      // Collections only contain your own documents (FR-012).
      if (collection === 'none' && (!d.is_owner || d.collection_id)) return false;
      if (collection !== 'all' && collection !== 'none' && d.collection_id !== collection) return false;
      if (filter === 'mine') return d.is_owner;
      if (filter === 'shared') return d.visibility === 'public';
      if (filter === 'failed') return d.status === 'failed' || d.status === 'rejected';
      return true;
    });
  }, [docs, query, filter, collection]);

  const selected = docs?.find((d) => d.id === selectedId) ?? null;
  const canDelete = (d: Document) => d.is_owner || (d.visibility === 'public' && user?.role === 'admin');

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
    } catch (error) {
      toast.error('Delete failed', getErrorMessage(error));
    } finally {
      setDeleting(false);
    }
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

  return (
    <div className="ws-main__scroll">
    <div className="documents-page">
      <section className="page-hero">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="ws-icon-btn ws-mobile-only"
            aria-label="Open sidebar"
            onClick={() => outlet?.openMobileSidebar()}
          >
            <PanelLeft size={16} />
          </button>
          <div>
            <h1>Your documents</h1>
            <p className="muted">Upload files to index them for search. Private files are visible only to you.</p>
          </div>
        </div>
        <button type="button" className="button button--ghost" onClick={() => void load()} disabled={refreshing}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} aria-hidden="true" /> Refresh
        </button>
      </section>

      <section className="stat-row" aria-label="Document summary">
        {[
          { label: 'Documents', value: stats.total, Icon: FileStack, tone: 'blue' },
          { label: 'Private', value: stats.privateCount, Icon: Lock, tone: 'navy' },
          { label: 'Public', value: stats.publicCount, Icon: Globe, tone: 'green' },
          { label: 'Needs attention', value: stats.failed, Icon: CircleAlert, tone: 'red' },
        ].map(({ label, value, Icon, tone }) => (
          <div key={label} className={`stat-card stat-card--${tone}`}>
            <span className="stat-card__icon" aria-hidden="true">
              <Icon size={18} />
            </span>
            <div>
              <strong data-testid={`stat-${label}`}>{docs ? value : '–'}</strong>
              <span>{label}</span>
            </div>
          </div>
        ))}
      </section>

      <div className="documents-grid">
        <section className="panel list-panel" aria-label="Document library">
          <CollectionsBar
            collections={collections}
            active={collection}
            uncategorizedCount={(docs ?? []).filter((d) => d.is_owner && !d.collection_id).length}
            onSelect={setCollection}
            onChanged={() => {
              void loadCollections();
              void load(true);
              void outlet?.refreshSidebar();
            }}
          />
          <div className="list-toolbar">
            <label className="search">
              <Search size={16} aria-hidden="true" />
              <input
                placeholder="Search by file name"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search documents"
              />
            </label>
            <div className="tabs" role="tablist" aria-label="Document filter">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  className={filter === f.id ? 'is-active' : ''}
                  onClick={() => setFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {loadError && (
            <div className="inline-error" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <span>{loadError}</span>
              <button type="button" className="link-button" onClick={() => void load()}>
                Try again
              </button>
            </div>
          )}

          {!docs && !loadError && (
            <ul className="doc-list" aria-busy="true" aria-label="Loading documents">
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className="doc-row doc-row--skeleton">
                  <span className="skeleton skeleton--icon" />
                  <span className="skeleton skeleton--line" />
                  <span className="skeleton skeleton--chip" />
                </li>
              ))}
            </ul>
          )}

          {docs && visible.length === 0 && (
            <div className="empty-state">
              <span className="empty-state__icon" aria-hidden="true">
                <FileStack size={24} />
              </span>
              <h2>{docs.length === 0 ? 'No documents yet' : 'No documents match'}</h2>
              <span className="muted">
                {docs.length === 0
                  ? 'Upload a PDF, DOCX, TXT, PNG or JPG file using the upload panel to get started.'
                  : 'Try adjusting your search or filter.'}
              </span>
            </div>
          )}

          {docs && visible.length > 0 && (
            <ul className="doc-list">
              {visible.map((doc) => {
                const ext = extensionOf(doc.filename).slice(1).toUpperCase() || 'FILE';
                return (
                  <li key={doc.id} className="doc-item">
                    <button
                      type="button"
                      className={`doc-row${selectedId === doc.id ? ' is-selected' : ''}`}
                      onClick={() => setSelectedId(doc.id)}
                      data-testid="doc-row"
                    >
                      <FileIcon filename={doc.filename} />
                      <span className="doc-row__main">
                        <strong title={doc.filename}>{doc.filename}</strong>
                        <span className="muted">
                          {ext} · {formatBytes(doc.file_size)} · {relativeTime(doc.created_at)}
                          {!doc.is_owner && ' · shared'}
                        </span>
                        {(doc.status === 'failed' || doc.status === 'rejected') && doc.is_owner && doc.error_message && (
                          <span className="doc-row__error" data-testid="doc-error">{doc.error_message}</span>
                        )}
                      </span>
                      <span className="doc-row__badges">
                        <VisibilityBadge visibility={doc.visibility} isOwner={doc.is_owner} />
                        <StatusBadge status={doc.status} />
                      </span>
                    </button>
                    {doc.status === 'failed' && doc.is_owner && (
                      <button
                        type="button"
                        className="button button--ghost doc-row__retry"
                        aria-label={`Retry processing ${doc.filename}`}
                        disabled={retryingId !== null}
                        onClick={() => void retry(doc)}
                      >
                        <RefreshCw size={15} className={retryingId === doc.id ? 'spin' : ''} aria-hidden="true" />
                        {retryingId === doc.id ? 'Retrying' : 'Retry'}
                      </button>
                    )}
                    {canDelete(doc) && (
                      <button
                        type="button"
                        className="icon-button icon-button--danger doc-item__delete"
                        aria-label={`Delete ${doc.filename}`}
                        title={`Delete ${doc.filename}`}
                        onClick={() => setDeleteTarget(doc)}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <UploadPanel
          onUploaded={(doc) => {
            upsert(doc);
            setFilter('all');
          }}
          onUpdated={upsert}
        />
      </div>

      <DocumentDrawer
        doc={selected}
        canDelete={selected ? canDelete(selected) : false}
        collections={collections}
        onClose={() => setSelectedId(null)}
        onMoved={(doc) => {
          upsert(doc);
          void loadCollections();
        }}
        onChanged={(doc) => {
          upsert(doc);
          if (doc.status === 'queued' || doc.status === 'processing') toast.info('Re-indexing', 'The document will be searchable again shortly.');
        }}
        onPublished={(oldId, doc) => {
          setDocs((list) => [doc, ...(list ?? []).filter((d) => d.id !== oldId && d.id !== doc.id)]);
          setSelectedId(doc.id);
          void loadCollections();
        }}
        onDeleted={(id) => {
          setSelectedId(null);
          setDocs((list) => (list ?? []).filter((d) => d.id !== id));
          void loadCollections();
        }}
      />

      {deleteTarget && (
        <Modal
          open
          tone="danger"
          title={`Delete ${deleteTarget.filename}?`}
          icon={<Trash2 size={20} />}
          onClose={() => !deleting && setDeleteTarget(null)}
          closable={!deleting}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
                Cancel
              </Button>
              <Button variant="danger" onClick={confirmRowDelete} loading={deleting} loadingText="Deleting">
                Delete permanently
              </Button>
            </>
          }
        >
          <p>This cannot be undone. The file, its search index, and all related data will be removed.</p>
        </Modal>
      )}
    </div>
    </div>
  );
}
