// FR-008 / FR-087 upload UI: choose or drop up to 10 files, private/public toggle (FR-077),
// optional private collection target, quota visibility, and one row per file with upload %,
// stage, reason and Retry (AL-359).
import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  CircleHelp,
  CloudUpload,
  FileUp,
  Folder,
  Globe,
  Lock,
  RotateCcw,
  X,
} from 'lucide-react';
import Alert from './Alert';
import { Button } from './ui/button';
import FileIcon from './FileIcon';
import RejectionDialog from './RejectionDialog';
import UploadProgress from './UploadProgress';
import { StatusBadge } from './Badges';
import { useUploadManager } from './UploadManager';
import { ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES, UPLOAD_BATCH_MAX_FILES } from '../services/config';
import { isFinished, type BatchResult, type UploadItem } from '../hooks/useUploadQueue';
import { extensionOf, formatBytes } from '../utils/format';
import { stageText } from '../utils/uploadStage';
import { cn } from '@/lib/utils';
import type { Collection, Document } from '../types';

interface Props {
  onUploaded: (doc: Document) => void; // a file was stored
  onUpdated?: (doc: Document) => void; // a stored file changed status (processing, retry)
  onFinished?: (result: BatchResult) => void; // every file of the batch was sent or refused
  embedded?: boolean; // when inside Modal, omit outer card frame & duplicate title
  collections?: Collection[];
  defaultCollectionId?: string | null;
}

export default function UploadPanel({
  onUploaded,
  onUpdated,
  onFinished,
  embedded = false,
  collections = [],
  defaultCollectionId = null,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const queue = useUploadManager();
  const { visibility, setVisibility, subscribe, showPanel } = queue;
  const [dragging, setDragging] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [collectionId, setCollectionId] = useState<string>(defaultCollectionId ?? '');

  useEffect(() => {
    setCollectionId(defaultCollectionId ?? '');
  }, [defaultCollectionId]);

  // The page's callbacks, read when an upload started here finishes (it may have left by then).
  const handlers = useRef({ onUploaded, onUpdated, onFinished });
  const mounted = useRef(false);
  useEffect(() => {
    handlers.current = { onUploaded, onUpdated, onFinished };
  });
  useEffect(() => {
    mounted.current = true;
    const stopListening = subscribe((doc, change) =>
      change === 'uploaded' ? handlers.current.onUploaded(doc) : handlers.current.onUpdated?.(doc),
    );
    const hidePanel = showPanel(); // the corner tray stays hidden while this list is shown
    return () => {
      mounted.current = false;
      stopListening();
      hidePanel();
    };
  }, [subscribe, showPanel]);

  const ready = queue.items.filter((item) => item.status === 'ready').length;
  const finished = queue.items.filter(isFinished).length;
  const detailsItem = queue.items.find((item) => item.id === details && item.rejection) ?? null;

  function onDragEnter(event: DragEvent) {
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }

  function onDragLeave(event: DragEvent) {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    queue.add(Array.from(event.dataTransfer.files ?? []));
  }

  async function upload() {
    const targetCollection = visibility === 'private' && collectionId ? collectionId : null;
    const result: BatchResult | null = await queue.upload(targetCollection);
    if (result && mounted.current) handlers.current.onFinished?.(result);
  }

  function chooseAnother(id: string) {
    setDetails(null);
    queue.remove(id);
    inputRef.current?.click();
  }

  return (
    <section
      className={cn(
        'flex flex-col gap-3 text-foreground',
        !embedded && 'rounded-2xl border border-border/60 bg-card p-4',
      )}
      aria-label="Upload documents"
    >
      <div className="flex items-center gap-2">
        {!embedded && <h2 className="text-sm font-semibold tracking-tight text-foreground">Upload</h2>}
        <div
          className="ml-auto grid grid-cols-2 gap-0.5 rounded-lg border border-border bg-muted/60 p-0.5"
          role="radiogroup"
          aria-label="Visibility"
          title="Applies to every file in this upload. Public documents can be searched by all signed-in users."
        >
          <button
            type="button"
            role="radio"
            aria-checked={visibility === 'private'}
            className={cn(
              'inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium',
              'transition-[transform,background-color,color,box-shadow] duration-150 ease-[var(--ease-out)] active:scale-[0.97]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              visibility === 'private'
                ? 'bg-brand text-brand-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
            onClick={() => setVisibility('private')}
            disabled={queue.busy}
          >
            <Lock className="size-3.5" aria-hidden="true" /> Private
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={visibility === 'public'}
            className={cn(
              'inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium',
              'transition-[transform,background-color,color,box-shadow] duration-150 ease-[var(--ease-out)] active:scale-[0.97]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
              visibility === 'public'
                ? 'bg-brand text-brand-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
            onClick={() => setVisibility('public')}
            disabled={queue.busy}
          >
            <Globe className="size-3.5" aria-hidden="true" /> Public
          </button>
        </div>
      </div>

      <div
        className={cn(
          'upload-drop group flex cursor-pointer items-center gap-3 rounded-xl border border-dashed px-3.5 py-3.5 text-left',
          'transition-[border-color,background-color,box-shadow] duration-150 ease-[var(--ease-out)]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          dragging
            ? 'border-brand bg-brand-subtle ring-2 ring-ring/30'
            : 'border-border-strong bg-muted/40 hover:border-brand/60 hover:bg-muted/70',
        )}
        onDragEnter={onDragEnter}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        aria-label="Choose or drop PDF, DOCX, TXT, PNG or JPG files"
        data-testid="dropzone"
      >
        <span
          className={cn(
            'grid size-10 shrink-0 place-items-center rounded-lg border transition-[transform,border-color,background-color,color] duration-150 ease-[var(--ease-out)]',
            '[@media(hover:hover)]:group-hover:-translate-y-0.5',
            dragging
              ? 'scale-105 border-brand bg-brand text-brand-foreground shadow-sm'
              : 'border-border bg-card text-muted-foreground shadow-xs group-hover:border-brand/40 group-hover:text-foreground',
          )}
        >
          <FileUp className="size-5" aria-hidden="true" />
        </span>
        <div className="space-y-0.5">
          <strong className="block text-sm font-semibold text-foreground">
            {dragging
              ? 'Release to add files'
              : queue.items.length
                ? 'Add more files'
                : (
                    <>
                      <span className="max-sm:hidden">Drop files or browse</span>
                      <span className="sm:hidden">Upload files</span>
                    </>
                  )}
          </strong>
          <span className="block text-xs text-muted-foreground">
            PDF, DOCX, TXT, PNG, JPG · up to {formatBytes(MAX_UPLOAD_BYTES)} each, {UPLOAD_BATCH_MAX_FILES} at a time
          </span>
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ALLOWED_EXTENSIONS.join(',')}
        hidden
        data-testid="file-input"
        onChange={(e) => {
          queue.add(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />

      {queue.notice && <Alert message={queue.notice} />}

      {queue.items.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-muted-foreground tabular-nums">
              {queue.items.length} file{queue.items.length === 1 ? '' : 's'}
            </span>
            <div className="flex items-center gap-3">
              {ready > 0 && !queue.busy && (
                <button
                  type="button"
                  className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={queue.clearReady}
                >
                  Clear queue
                </button>
              )}
              {finished > 0 && !queue.busy && (
                <button
                  type="button"
                  className="text-xs font-medium text-info hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={queue.clearFinished}
                >
                  Clear finished
                </button>
              )}
            </div>
          </div>
          <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto pr-0.5" aria-label="Files to upload">
            {queue.items.map((item) => (
              <UploadRow
                key={item.id}
                item={item}
                busy={queue.busy}
                onRemove={() => queue.remove(item.id)}
                onRetry={() => void queue.retry(item.id)}
                onDetails={() => setDetails(item.id)}
              />
            ))}
          </ul>
        </div>
      )}

      {visibility === 'public' && (
        <p className="rounded-lg border border-brand-border bg-brand-subtle px-3 py-2 text-[11px] leading-snug text-info">
          Shared with all signed-in users once indexed. Public visibility cannot be reverted to private.
        </p>
      )}

      {visibility === 'private' && collections.length > 0 && queue.items.length > 0 && (
        <label className="flex flex-col gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Folder className="size-3.5" aria-hidden="true" />
            Add to collection
          </span>
          <select
            aria-label="Upload to collection"
            value={collectionId}
            disabled={queue.busy}
            onChange={(e) => setCollectionId(e.target.value)}
            className="h-9 w-full rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:border-border-strong focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/25 disabled:opacity-50"
          >
            <option value="">Uncategorized</option>
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {(ready > 0 || queue.busy) && (
        <Button
          type="button"
          variant="brand"
          className="h-10 w-full rounded-xl font-semibold disabled:border disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
          disabled={!ready || queue.busy}
          onClick={() => void upload()}
        >
          <CloudUpload className="size-4" aria-hidden="true" />
          {queue.busy ? 'Uploading…' : ready > 1 ? `Upload ${ready} documents` : 'Upload document'}
        </Button>
      )}

      <RejectionDialog
        rejection={detailsItem?.rejection ? { ...detailsItem.rejection, filename: detailsItem.name } : null}
        onClose={() => setDetails(null)}
        onChooseAnother={() => detailsItem && chooseAnother(detailsItem.id)}
        onRetry={() => {
          setDetails(null);
          if (detailsItem) void queue.retry(detailsItem.id);
        }}
      />
    </section>
  );
}

interface RowProps {
  item: UploadItem;
  busy: boolean;
  onRemove: () => void;
  onRetry: () => void;
  onDetails: () => void;
}

function UploadRow({ item, busy, onRemove, onRetry, onDetails }: RowProps) {
  const name = item.name;
  const canRetry =
    (item.status === 'rejected' && item.rejection?.retryable && item.file) || (item.status === 'failed' && item.doc);
  const canRemove = item.status !== 'waiting' && item.status !== 'uploading';

  return (
    <li
      className={cn(
        'flex items-start gap-2.5 rounded-xl border bg-background/60 p-2.5',
        item.status === 'rejected' || item.status === 'failed'
          ? 'border-[var(--danger-border)] bg-[var(--danger-bg)]/40'
          : item.status === 'indexed'
            ? 'border-[var(--success-border)]'
            : 'border-border',
      )}
      data-testid="upload-row"
    >
      <FileIcon filename={name} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <strong className="block truncate text-xs font-semibold text-foreground" title={name}>
          {name}
        </strong>
        <span className="block text-[11px] tabular-nums text-muted-foreground" data-testid="upload-row-stage">
          {formatBytes(item.size)} · {extensionOf(name).slice(1).toUpperCase()} · {stageText(item)}
        </span>
        <UploadProgress item={item} />
        {item.status === 'rejected' && item.rejection && (
          <span className="block text-[11px] leading-snug text-destructive" data-testid="upload-row-error">
            <strong className="font-semibold">{item.rejection.title}:</strong> {item.rejection.reason}
          </span>
        )}
        {item.status === 'failed' && item.error && (
          <span className="block text-[11px] leading-snug text-destructive" data-testid="upload-row-error">
            {item.error}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {item.doc && item.status !== 'rejected' && <StatusBadge status={item.doc.status} />}
        {item.status === 'rejected' && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 rounded-full text-muted-foreground hover:text-foreground"
            aria-label={item.doc ? `Why was ${name} rejected?` : `Why was ${name} not uploaded?`}
            onClick={onDetails}
          >
            <CircleHelp className="size-3.5" aria-hidden="true" />
          </Button>
        )}
        {canRetry && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 rounded-full text-muted-foreground hover:text-foreground"
            aria-label={`Retry ${name}`}
            onClick={onRetry}
            disabled={busy}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
          </Button>
        )}
        {canRemove && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 rounded-full text-muted-foreground hover:text-foreground"
            aria-label={`Remove ${name}`}
            onClick={onRemove}
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    </li>
  );
}
