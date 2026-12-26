// Side panel for one document: details (FR-009), download (owner only), rename/replace (FR-010),
// delete with confirmation (FR-011), publish a private document to everyone (FR-082),
// retry failed processing, ask in chat, and for admins the landing-page showcase switch.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  Copy,
  Download,
  Eye,
  FilePen,
  Globe,
  MessageSquarePlus,
  MessageSquareText,
  RefreshCcw,
  RefreshCw,
  ScanText,
  Sparkles,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import FileIcon from './FileIcon';
import RejectionDialog from './RejectionDialog';
import { StatusBadge, VisibilityBadge } from './Badges';
import { useToast } from './Toast';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  deleteDocument,
  downloadDocument,
  isViewableDocument,
  publishDocument,
  renameDocument,
  replaceDocument,
  retryDocument,
} from '../services/documentService';
import { moveDocument } from '../services/collectionService';
import { setShowcase } from '../services/adminService';
import { ALLOWED_EXTENSIONS } from '../services/config';
import { useSession } from '../hooks/useSession';
import { getErrorMessage, hasStatus } from '../services/api';
import { describeUploadError, precheck, type UploadRejection } from '../utils/uploadErrors';
import { extensionOf, fileKind, formatBytes, formatDate } from '../utils/format';
import type { Collection, Document } from '../types';

/** Something to start as soon as the panel opens (chosen in a card's menu). */
export type DrawerAction = 'rename' | 'replace' | 'publish';

interface Props {
  doc: Document | null;
  action?: DrawerAction | null;
  canDelete: boolean;
  collections?: Collection[];
  onClose: () => void;
  onChanged: (doc: Document) => void;
  onMoved?: (doc: Document) => void;
  onDeleted: (id: string) => void;
  /** Publishing replaces the private document with a new public one (new id). */
  onPublished?: (oldId: string, doc: Document) => void;
}

export default function DocumentDrawer({
  doc,
  action = null,
  canDelete,
  collections = [],
  onClose,
  onChanged,
  onMoved,
  onDeleted,
  onPublished,
}: Props) {
  const toast = useToast();
  const navigate = useNavigate();
  const replaceInput = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [copiedHash, setCopiedHash] = useState(false);
  const [busy, setBusy] = useState<
    null | 'download' | 'rename' | 'replace' | 'delete' | 'move' | 'publish' | 'showcase' | 'retry'
  >(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const { user } = useSession();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rejection, setRejection] = useState<(UploadRejection & { filename: string }) | null>(null);

  useEffect(() => {
    setRenaming(action === 'rename');
    setConfirmDelete(false);
    setConfirmPublish(action === 'publish');
    setCopiedHash(false);
    setName(doc?.filename ?? '');
    if (doc && action === 'replace') replaceInput.current?.click();
    // Runs once per opened document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.id, action]);

  const trapActive = Boolean(doc) && !confirmDelete && !confirmPublish && !rejection;
  useFocusTrap(drawerRef, trapActive, onClose, true);

  if (!doc) return null;
  const current = doc;
  const owner = current.is_owner;
  const canView = owner && isViewableDocument(current);
  const canPublish = owner && current.visibility === 'private';
  const publishReady = current.status === 'indexed';
  const isAdmin = user?.role === 'admin';
  const isImageOcr = fileKind(current.filename) === 'img';
  const ext = extensionOf(current.filename);

  async function move(collectionId: string | null) {
    if (!doc) return;
    setBusy('move');
    try {
      const updated = await moveDocument(doc.id, collectionId);
      const target = collections.find((c) => c.id === collectionId)?.name ?? 'Uncategorized';
      toast.success('Moved', `${updated.filename} → ${target}`);
      (onMoved ?? onChanged)(updated);
    } catch (err) {
      toast.error('Could not move document', getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function download() {
    setBusy('download');
    try {
      await downloadDocument(current);
    } catch (error) {
      toast.error('Download failed', hasStatus(error, 404) ? 'The file is no longer available.' : getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function retry() {
    setBusy('retry');
    try {
      const updated = await retryDocument(current.id);
      onChanged(updated);
      toast.success('Retry queued', `${current.filename} is being processed again.`);
    } catch (error) {
      toast.error('Could not retry document', getErrorMessage(error, 'Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  async function toggleShowcase() {
    setBusy('showcase');
    try {
      const result = await setShowcase(current.id, !current.showcase);
      onChanged({ ...current, showcase: result.showcase });
      toast.success(
        result.showcase ? 'Shown on the landing page' : 'Removed from the landing page',
        result.showcase ? 'Guests can now ask questions about this document.' : current.filename,
      );
    } catch (error) {
      toast.error('Could not change landing page access', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function saveName() {
    const trimmed = name.trim();
    if (!trimmed || trimmed === current.filename) {
      setRenaming(false);
      return;
    }
    if (extensionOf(trimmed) !== ext) {
      toast.error('Keep the file type', `The name must still end with ${ext}.`);
      return;
    }
    setBusy('rename');
    try {
      const updated = await renameDocument(current.id, trimmed);
      onChanged(updated);
      setRenaming(false);
      toast.success('Renamed', updated.filename);
    } catch (error) {
      toast.error('Rename failed', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function replace(file: File | undefined) {
    if (!file) return;
    const problem = precheck(file);
    if (problem) {
      setRejection({ ...problem, filename: file.name });
      return;
    }
    setBusy('replace');
    try {
      const updated = await replaceDocument(current.id, file);
      onChanged(updated);
      toast.success('File replaced', 'Re-indexing in the background.');
    } catch (error) {
      setRejection({ ...describeUploadError(error), filename: file.name });
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    setBusy('publish');
    try {
      const published = await publishDocument(current.id);
      setConfirmPublish(false);
      (onPublished ?? ((_: string, d: Document) => onChanged(d)))(current.id, published);
      if (published.warning) toast.info('Published with a warning', published.warning);
      else toast.success('Published', `${published.filename} is now shared with everyone.`);
    } catch (error) {
      toast.error('Publish failed', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('delete');
    try {
      await deleteDocument(current.id);
      setConfirmDelete(false);
      onDeleted(current.id);
      toast.success('Deleted', `${current.filename} and its search index were removed.`);
    } catch (error) {
      toast.error('Delete failed', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }

  async function copyHash() {
    try {
      await navigator.clipboard.writeText(current.file_hash);
      setCopiedHash(true);
      setTimeout(() => setCopiedHash(false), 1600);
    } catch {
      toast.error('Copy failed', 'Could not copy SHA-256 hash.');
    }
  }

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-40 bg-[var(--backdrop)] backdrop-blur-xs transition-opacity duration-150 ease-[var(--ease-out)]"
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col gap-5 overflow-y-auto border-l border-border bg-card p-6 text-card-foreground shadow-[var(--shadow-float)] animate-[drawer-in-right_200ms_var(--ease-out)_both]"
        role="dialog"
        aria-modal="true"
        aria-label={`Document ${current.filename}`}
        tabIndex={-1}
      >
        <div className="flex items-start gap-3">
          <FileIcon filename={current.filename} size="lg" />
          <div className="min-w-0 flex-1 space-y-2">
            {renaming ? (
              <form
                className="space-y-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveName();
                }}
              >
                <div className="flex items-center gap-1.5">
                  <Input
                    autoFocus
                    aria-label="New file name"
                    value={name}
                    maxLength={255}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)}
                    className="h-8 text-sm"
                  />
                  <Button type="submit" variant="brand" size="sm" disabled={busy === 'rename' || !name.trim()}>
                    {busy === 'rename' ? 'Saving…' : 'Save'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setName(current.filename);
                      setRenaming(false);
                    }}
                    disabled={busy === 'rename'}
                  >
                    Cancel
                  </Button>
                </div>
                {ext && (
                  <p className="text-[11px] text-muted-foreground">
                    Keep the <code className="font-mono">{ext}</code> extension.
                  </p>
                )}
              </form>
            ) : (
              <h2
                className="text-base font-semibold tracking-tight text-foreground [overflow-wrap:anywhere]"
                title={current.filename}
              >
                {current.filename}
              </h2>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={current.status} />
              <VisibilityBadge visibility={current.visibility} isOwner={owner} />
              {isImageOcr && (
                <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                  <ScanText className="size-3" aria-hidden="true" />
                  OCR
                </span>
              )}
              {current.showcase && (
                <span className="inline-flex items-center gap-1 rounded-md border border-brand-border bg-brand-subtle px-2 py-0.5 text-[11px] font-semibold text-info">
                  <Sparkles className="size-3" aria-hidden="true" />
                  Showcase
                </span>
              )}
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
            aria-label="Close details"
            onClick={onClose}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {(current.status === 'failed' || current.status === 'rejected') && current.error_message && (
          <div className="flex items-start gap-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-xs leading-relaxed text-[var(--danger)] [overflow-wrap:anywhere]">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              <strong className="font-semibold">
                {current.status === 'rejected' ? 'Rejected:' : 'Processing failed:'}
              </strong>{' '}
              {current.error_message}
            </span>
          </div>
        )}

        <dl className="grid grid-cols-1 divide-y divide-border rounded-xl border border-border bg-muted/30 text-sm">
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-xs font-medium text-muted-foreground">Type</dt>
            <dd className="font-medium text-foreground">
              {ext.slice(1).toUpperCase() || current.mime_type}
              {isImageOcr ? ' · Image OCR' : ''}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-xs font-medium text-muted-foreground">Size</dt>
            <dd className="font-medium tabular-nums text-foreground">{formatBytes(current.file_size)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-xs font-medium text-muted-foreground">Uploaded</dt>
            <dd className="tabular-nums text-foreground">{formatDate(current.created_at)}</dd>
          </div>
          {current.updated_at && (
            <div className="flex items-center justify-between gap-4 px-4 py-2.5">
              <dt className="text-xs font-medium text-muted-foreground">Updated</dt>
              <dd className="tabular-nums text-foreground">{formatDate(current.updated_at)}</dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-xs font-medium text-muted-foreground">Owner</dt>
            <dd className="text-foreground">{owner ? 'You' : 'Another user (shared publicly)'}</dd>
          </div>
          {owner && (
            <div className="flex items-center justify-between gap-4 px-4 py-2.5">
              <dt className="text-xs font-medium text-muted-foreground">Collection</dt>
              <dd>
                <select
                  aria-label="Move to collection"
                  value={current.collection_id ?? ''}
                  disabled={busy !== null}
                  onChange={(e) => void move(e.target.value || null)}
                  className="h-8 max-w-[190px] rounded-lg border border-border bg-background px-2.5 py-0 text-xs font-medium leading-none text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50"
                >
                  <option value="">Uncategorized</option>
                  {collections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </dd>
            </div>
          )}
          {current.has_preview && (
            <div className="flex items-center justify-between gap-4 px-4 py-2.5">
              <dt className="text-xs font-medium text-muted-foreground">Preview</dt>
              <dd className="text-xs font-medium text-[var(--success)]">Safe preview ready</dd>
            </div>
          )}
          <div className="flex items-center justify-between gap-4 px-4 py-2.5">
            <dt className="text-xs font-medium text-muted-foreground">SHA-256</dt>
            <dd className="flex items-center gap-1.5">
              <span className="font-mono text-xs text-muted-foreground" title={current.file_hash}>
                {current.file_hash.slice(0, 16)}…
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 rounded-md text-muted-foreground hover:text-foreground"
                aria-label="Copy SHA-256 hash"
                title={copiedHash ? 'Copied!' : 'Copy full SHA-256 hash'}
                onClick={() => void copyHash()}
              >
                {copiedHash ? (
                  <Check className="size-3.5 text-[var(--success)]" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            </dd>
          </div>
        </dl>

        <div className="mt-auto flex flex-col gap-2">
          {canView && (
            <Button
              type="button"
              variant="brand"
              className="w-full"
              onClick={() => {
                onClose();
                navigate(`/documents/${current.id}/view`, { state: { returnTo: '/documents' } });
              }}
              disabled={busy !== null}
            >
              <Eye className="size-4" aria-hidden="true" /> View document
            </Button>
          )}
          {current.status === 'indexed' && (
            <Button
              type="button"
              variant={canView || owner ? 'outline' : 'brand'}
              className="w-full"
              onClick={() => {
                onClose();
                navigate('/chat', { state: { askDoc: current.filename } });
              }}
              disabled={busy !== null}
            >
              <MessageSquarePlus className="size-4" aria-hidden="true" /> Ask in chat
            </Button>
          )}
          {owner && current.status === 'failed' && (
            <Button
              type="button"
              variant={canView ? 'outline' : 'brand'}
              className="w-full"
              onClick={() => void retry()}
              disabled={busy !== null}
            >
              <RefreshCw className={`size-4${busy === 'retry' ? ' animate-spin' : ''}`} aria-hidden="true" />
              {busy === 'retry' ? 'Queueing retry…' : 'Retry processing'}
            </Button>
          )}
          {owner && (
            <Button
              type="button"
              variant={canView || current.status === 'failed' ? 'outline' : 'brand'}
              className="w-full"
              onClick={download}
              disabled={busy !== null}
            >
              <Download className="size-4" aria-hidden="true" />
              {busy === 'download' ? 'Preparing download…' : 'Download'}
            </Button>
          )}
          {isAdmin && current.visibility === 'public' && current.status === 'indexed' && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={toggleShowcase}
              disabled={busy !== null && busy !== 'showcase'}
            >
              <Globe className="size-4" aria-hidden="true" />
              {busy === 'showcase'
                ? 'Saving…'
                : current.showcase
                  ? 'Remove from landing page'
                  : 'Show on landing page'}
            </Button>
          )}
          {owner && (
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenaming(true)}
                disabled={busy !== null || renaming}
              >
                <FilePen className="size-4" aria-hidden="true" /> Rename
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => replaceInput.current?.click()}
                disabled={busy !== null}
              >
                <RefreshCcw className="size-4" aria-hidden="true" />
                {busy === 'replace' ? 'Replacing…' : 'Replace file'}
              </Button>
            </div>
          )}
          {canPublish && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => setConfirmPublish(true)}
              disabled={busy !== null || !publishReady}
              title={publishReady ? 'Share this document with every user' : 'Available once the document is indexed'}
            >
              <Globe className="size-4" aria-hidden="true" /> Publish to everyone
            </Button>
          )}
          {canDelete && (
            <div className="mt-2 border-t border-border pt-2">
              <Button
                type="button"
                variant="outline"
                className="w-full border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setConfirmDelete(true)}
                disabled={busy !== null}
              >
                <Trash2 className="size-4" aria-hidden="true" /> Delete document
              </Button>
            </div>
          )}
          {!owner && (
            <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
              <MessageSquareText className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>
                Shared publicly by another user. You can ask questions about it and see the cited passages; only the
                owner can download the file.
              </span>
            </p>
          )}
        </div>

        <input
          ref={replaceInput}
          type="file"
          hidden
          accept={ALLOWED_EXTENSIONS.join(',')}
          data-testid="replace-input"
          onChange={(e) => {
            void replace(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
      </aside>

      <Dialog open={confirmDelete} onOpenChange={(nextOpen) => busy !== 'delete' && setConfirmDelete(nextOpen)}>
        <DialogContent showCloseButton={busy !== 'delete'} className="sm:max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-destructive/10 text-destructive">
                <Trash2 className="size-5" aria-hidden="true" />
              </span>
              <DialogTitle className="[overflow-wrap:anywhere]">{`Delete ${current.filename}?`}</DialogTitle>
            </div>
            <DialogDescription className="pt-1">
              This cannot be undone. The file, its search index and all related data will be removed.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmDelete(false)} disabled={busy === 'delete'}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" onClick={remove} disabled={busy === 'delete'}>
              {busy === 'delete' ? 'Deleting…' : 'Delete permanently'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmPublish} onOpenChange={(nextOpen) => busy !== 'publish' && setConfirmPublish(nextOpen)}>
        <DialogContent showCloseButton={busy !== 'publish'} className="sm:max-w-md">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-subtle text-brand">
                <Globe className="size-5" aria-hidden="true" />
              </span>
              <DialogTitle className="[overflow-wrap:anywhere]">{`Publish ${current.filename}?`}</DialogTitle>
            </div>
            <DialogDescription className="pt-1">
              Every signed-in user will be able to ask questions about this document and see the cited passages; only
              you can download the file. Your name is not shown. The private copy is replaced by the public one.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmPublish(false)} disabled={busy === 'publish'}>
              Cancel
            </Button>
            <Button type="button" variant="brand" onClick={publish} disabled={busy === 'publish'}>
              {busy === 'publish' ? 'Publishing…' : 'Publish'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RejectionDialog
        rejection={rejection}
        onClose={() => setRejection(null)}
        onChooseAnother={() => {
          setRejection(null);
          replaceInput.current?.click();
        }}
        onRetry={() => setRejection(null)}
      />
    </>,
    document.body,
  );
}
