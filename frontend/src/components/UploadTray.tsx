// AL-365 (FR-088): the upload list in a corner of every page, so uploads stay in view while the
// user works elsewhere: upload %, then the processing stage, then ready or the reason it
// failed. Hidden while an upload panel shows the same list (Documents, the chat upload window).
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, CloudUpload, X } from 'lucide-react';
import FileIcon from './FileIcon';
import { StatusBadge } from './Badges';
import { useUploadManager } from './UploadManager';
import { isFollowed, isSending, type UploadItem } from '../hooks/useUploadQueue';
import { problemText, stageText } from '../utils/uploadStage';

const files = (count: number) => `${count} file${count === 1 ? '' : 's'}`;

function summary(items: UploadItem[]): string {
  const sending = items.filter(isSending).length;
  const processing = items.filter(isFollowed).length;
  const problems = items.filter((item) => item.status === 'failed' || item.status === 'rejected').length;
  if (sending) return `Uploading ${files(sending)}…`;
  if (processing) return `Processing ${files(processing)}…`;
  if (problems) return `${problems} of ${files(items.length)} had a problem`;
  return `${files(items.length)} ready`;
}

export default function UploadTray() {
  const manager = useUploadManager();
  const navigate = useNavigate();
  const [open, setOpen] = useState(true);

  // Files of started uploads; files only chosen (or refused before sending) stay in the panel.
  const items = manager.items.filter((item) => item.visibility !== null && item.status !== 'ready');
  if (manager.panelOpen || !items.length) return null;
  const active = items.some((item) => isSending(item) || isFollowed(item));
  const problems = items.some((item) => problemText(item));

  return (
    <aside className="upload-tray" aria-label="Uploads">
      <div className="upload-tray__head">
        <CloudUpload size={17} aria-hidden="true" />
        <div className="upload-tray__title">
          <strong>Uploads</strong>
          <span className="muted" role="status" data-testid="upload-tray-summary">
            {summary(items)}
          </span>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-expanded={open}
          aria-label={open ? 'Hide upload list' : 'Show upload list'}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
        </button>
        {!active && (
          <button type="button" className="icon-button" aria-label="Close uploads" onClick={manager.clearFinished}>
            <X size={16} />
          </button>
        )}
      </div>

      {open && (
        <ul className="upload-tray__list" aria-label="Uploaded files">
          {items.map((item) => (
            <TrayRow key={item.id} item={item} />
          ))}
        </ul>
      )}
      {open && problems && (
        <button type="button" className="link-button upload-tray__link" onClick={() => navigate('/documents')}>
          Open My Documents to retry or remove files
        </button>
      )}
    </aside>
  );
}

function TrayRow({ item }: { item: UploadItem }) {
  const problem = problemText(item);
  return (
    <li className={`upload-tray__row upload-row--${item.status}`} data-testid="tray-row">
      <FileIcon filename={item.name} />
      <div className="upload-tray__meta">
        <strong title={item.name}>{item.name}</strong>
        <span className="muted" data-testid="tray-row-stage">
          {stageText(item)}
        </span>
        {item.status === 'uploading' && (
          <div
            className="upload-row__bar"
            role="progressbar"
            aria-label={`Uploading ${item.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={item.progress}
          >
            <div style={{ width: `${item.progress}%` }} />
          </div>
        )}
        {problem && (
          <span className="upload-row__error" data-testid="tray-row-error">
            {problem}
          </span>
        )}
      </div>
      {item.doc && item.status !== 'rejected' && <StatusBadge status={item.doc.status} />}
    </li>
  );
}
