// FR-008 / FR-087 upload UI: choose or drop up to 10 files, private/public toggle (FR-077),
// and one row per file with upload %, stage, reason and Retry (AL-359).
import { useRef, useState, type DragEvent } from 'react';
import { CircleHelp, CloudUpload, FileUp, Globe, Info, Lock, RotateCcw, X } from 'lucide-react';
import Alert from './Alert';
import Button from './Button';
import FileIcon from './FileIcon';
import RejectionDialog from './RejectionDialog';
import { StatusBadge } from './Badges';
import { useToast } from './Toast';
import { ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES, UPLOAD_BATCH_MAX_FILES } from '../services/config';
import { isFinished, useUploadQueue, type BatchResult, type UploadItem } from '../hooks/useUploadQueue';
import { extensionOf, formatBytes } from '../utils/format';
import type { Document, DocumentVisibility } from '../types';

interface Props {
  onUploaded: (doc: Document) => void; // a file was stored
  onUpdated?: (doc: Document) => void; // a stored file changed status (processing, retry)
  onFinished?: (result: BatchResult) => void; // every file of the batch was sent or refused
}

function stageText(item: UploadItem): string {
  switch (item.status) {
    case 'ready':
      return 'Ready to upload';
    case 'waiting':
      return 'Waiting…';
    case 'uploading':
      return item.progress < 100 ? `Uploading… ${item.progress}%` : 'Saving…';
    case 'queued':
    case 'processing':
    case 'indexed':
    case 'failed':
      return 'Uploaded'; // the status badge shows the processing stage
    case 'rejected':
      return item.doc ? 'Rejected' : 'Not uploaded'; // with a doc: the malware scan rejected it
  }
}

export default function UploadPanel({ onUploaded, onUpdated, onFinished }: Props) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const queue = useUploadQueue({
    onDocument: (doc, change) => (change === 'uploaded' ? onUploaded(doc) : onUpdated?.(doc)),
  });
  const [visibility, setVisibility] = useState<DocumentVisibility>('private');
  const [dragging, setDragging] = useState(false);
  const [details, setDetails] = useState<string | null>(null);

  const ready = queue.items.filter((item) => item.status === 'ready').length;
  const finished = queue.items.filter(isFinished).length;
  const detailsItem = queue.items.find((item) => item.id === details && item.rejection) ?? null;

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    queue.add(Array.from(event.dataTransfer.files ?? []));
  }

  function announce({ docs, rejected }: BatchResult) {
    const total = docs.length + rejected;
    const processingFailed = docs.filter((doc) => doc.status === 'failed');
    if (total === 1 && docs.length === 1) {
      const doc = docs[0];
      if (doc.status === 'failed') {
        // e.g. an image without enough readable text (FR-084): say why, don't claim success.
        toast.error(`Could not process ${doc.filename}`, doc.error_message ?? 'Processing failed.');
      } else {
        toast.success('Uploaded', `${doc.filename} is ${doc.status === 'indexed' ? 'ready' : 'being processed'}.`);
      }
      return;
    }
    const problems = rejected + processingFailed.length;
    if (!problems) toast.success('Uploaded', `${docs.length} files were uploaded.`);
    else if (total > 1) toast.error(`${problems} of ${total} files had a problem`, 'The upload list shows the reason for each file.');
  }

  async function upload() {
    const result = await queue.start(visibility);
    if (!result) return;
    announce(result);
    setVisibility('private');
    onFinished?.(result);
  }

  function chooseAnother(id: string) {
    setDetails(null);
    queue.remove(id);
    inputRef.current?.click();
  }

  return (
    <section className="panel upload-panel" aria-label="Upload documents">
      <div className="panel__head">
        <h2>
          <CloudUpload size={19} /> Upload
        </h2>
        <span className="muted">PDF, DOCX, TXT, PNG, JPG · up to {formatBytes(MAX_UPLOAD_BYTES)} each</span>
      </div>

      <div
        className={`dropzone${dragging ? ' dropzone--active' : ''}${queue.items.length ? ' dropzone--compact' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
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
        <span className="dropzone__icon">
          <FileUp size={26} />
        </span>
        <strong>{queue.items.length ? 'Add more files' : 'Drag & drop files here'}</strong>
        <span className="muted">
          or <u>browse your computer</u> · up to {UPLOAD_BATCH_MAX_FILES} at a time
        </span>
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
        <div className="upload-list">
          <div className="upload-list__head">
            <span className="muted">
              {queue.items.length} file{queue.items.length === 1 ? '' : 's'}
            </span>
            {finished > 0 && !queue.busy && (
              <button type="button" className="link-button" onClick={queue.clearFinished}>
                Clear finished
              </button>
            )}
          </div>
          <ul aria-label="Files to upload">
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

      <div className="visibility-toggle" role="radiogroup" aria-label="Visibility">
        <button
          type="button"
          role="radio"
          aria-checked={visibility === 'private'}
          className={visibility === 'private' ? 'is-active' : ''}
          onClick={() => setVisibility('private')}
          disabled={queue.busy}
        >
          <Lock size={15} /> Private
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={visibility === 'public'}
          className={visibility === 'public' ? 'is-active' : ''}
          onClick={() => setVisibility('public')}
          disabled={queue.busy}
        >
          <Globe size={15} /> Public
        </button>
        <span className="tooltip" tabIndex={0} aria-label="Public documents can be seen by all users">
          <Info size={15} />
          <span className="tooltip__bubble">
            Applies to every file in this upload. Public documents can be seen by all users. Visibility can't be changed after upload.
          </span>
        </span>
      </div>

      <Button wide disabled={!ready} loading={queue.busy} loadingText="Uploading" onClick={() => void upload()}>
        <CloudUpload size={18} /> {ready > 1 ? `Upload ${ready} documents` : 'Upload document'}
      </Button>

      <RejectionDialog
        rejection={detailsItem?.rejection ? { ...detailsItem.rejection, filename: detailsItem.file.name } : null}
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
  const name = item.file.name;
  const canRetry = (item.status === 'rejected' && item.rejection?.retryable) || (item.status === 'failed' && item.doc);
  const canRemove = item.status !== 'waiting' && item.status !== 'uploading';

  return (
    <li className={`upload-row upload-row--${item.status}`} data-testid="upload-row">
      <FileIcon filename={name} />
      <div className="upload-row__meta">
        <strong title={name}>{name}</strong>
        <span className="muted" data-testid="upload-row-stage">
          {formatBytes(item.file.size)} · {extensionOf(name).slice(1).toUpperCase()} · {stageText(item)}
        </span>
        {item.status === 'uploading' && (
          <div
            className="upload-row__bar"
            role="progressbar"
            aria-label={`Uploading ${name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={item.progress}
          >
            <div style={{ width: `${item.progress}%` }} />
          </div>
        )}
        {item.status === 'rejected' && item.rejection && (
          <span className="upload-row__error" data-testid="upload-row-error">
            <strong>{item.rejection.title}:</strong> {item.rejection.reason}
          </span>
        )}
        {item.status === 'failed' && item.error && (
          <span className="upload-row__error" data-testid="upload-row-error">
            {item.error}
          </span>
        )}
      </div>
      <div className="upload-row__actions">
        {item.doc && item.status !== 'rejected' && <StatusBadge status={item.doc.status} />}
        {item.status === 'rejected' && (
          <button
            type="button"
            className="icon-button"
            aria-label={item.doc ? `Why was ${name} rejected?` : `Why was ${name} not uploaded?`}
            onClick={onDetails}
          >
            <CircleHelp size={16} />
          </button>
        )}
        {canRetry && (
          <button type="button" className="icon-button" aria-label={`Retry ${name}`} onClick={onRetry} disabled={busy}>
            <RotateCcw size={16} />
          </button>
        )}
        {canRemove && (
          <button type="button" className="icon-button" aria-label={`Remove ${name}`} onClick={onRemove}>
            <X size={16} />
          </button>
        )}
      </div>
    </li>
  );
}
