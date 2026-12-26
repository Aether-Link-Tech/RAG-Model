// AL-365 (FR-088): the upload list in a corner of every page, so uploads stay in view while the
// user works elsewhere: upload %, then the processing stage, then ready or the reason it
// failed. Hidden while an upload panel shows the same list (Documents, the chat upload window).
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, CloudUpload, X } from 'lucide-react';
import FileIcon from './FileIcon';
import { Button } from './ui/button';
import UploadProgress from './UploadProgress';
import { StatusBadge } from './Badges';
import { useUploadManager } from './UploadManager';
import { isFollowed, isSending, type UploadItem } from '../hooks/useUploadQueue';
import { problemText, stageText } from '../utils/uploadStage';
import { documentPath } from '../utils/documentPath';
import { cn } from '@/lib/utils';
import type { Document } from '../types';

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
  const location = useLocation();
  const [open, setOpen] = useState(true);

  // Files of started uploads; files only chosen (or refused before sending) stay in the panel.
  const items = manager.items.filter((item) => item.visibility !== null && item.status !== 'ready');
  if (manager.panelOpen || !items.length) return null;
  const active = items.some((item) => isSending(item) || isFollowed(item));
  const problems = items.some((item) => problemText(item));

  return (
    <aside
      className="upload-tray-float fixed right-4 bottom-4 z-70 flex max-h-[min(420px,calc(100vh-32px))] w-[min(350px,calc(100%-32px))] flex-col overflow-hidden rounded-2xl border border-border bg-card/95 text-card-foreground shadow-[var(--shadow-float)] backdrop-blur-md"
      aria-label="Uploads"
    >
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        <CloudUpload className="size-4 shrink-0 text-info" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <strong className="block text-xs font-semibold text-foreground">Uploads</strong>
          <span className="block text-[11px] tabular-nums text-muted-foreground" role="status" data-testid="upload-tray-summary">
            {summary(items)}
          </span>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 rounded-full text-muted-foreground hover:text-foreground"
          aria-expanded={open}
          aria-label={open ? 'Hide upload list' : 'Show upload list'}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? <ChevronDown className="size-4" aria-hidden="true" /> : <ChevronUp className="size-4" aria-hidden="true" />}
        </Button>
        {!active && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 rounded-full text-muted-foreground hover:text-foreground"
            aria-label="Close uploads"
            onClick={manager.clearFinished}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        )}
      </div>

      {open && (
        <ul className="divide-y divide-border overflow-y-auto border-t border-border" aria-label="Uploaded files">
          {items.map((item) => (
            <TrayRow
              key={item.id}
              item={item}
              onOpen={(doc) => navigate(documentPath(doc), { state: { returnTo: `${location.pathname}${location.search}` } })}
            />
          ))}
        </ul>
      )}
      {open && problems && (
        <div className="border-t border-border bg-muted/40 px-3.5 py-2">
          <button
            type="button"
            className="text-xs font-medium text-info hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => navigate('/documents')}
          >
            Open My Documents to retry or remove files
          </button>
        </div>
      )}
    </aside>
  );
}

function TrayRow({ item, onOpen }: { item: UploadItem; onOpen: (doc: Document) => void }) {
  const problem = problemText(item);
  const doc = item.status === 'rejected' ? null : item.doc;
  return (
    <li
      className={cn(
        'relative flex items-start gap-2.5 px-3.5 py-2.5',
        (item.status === 'rejected' || item.status === 'failed') && 'bg-[var(--danger-bg)]/35',
      )}
      data-testid="tray-row"
    >
      <FileIcon filename={item.name} />
      <div className="min-w-0 flex-1 space-y-0.5">
        {doc ? (
          // The button's area covers the whole row (see .upload-open in chat-answers.css).
          <button type="button" className="upload-open" title={`Open ${item.name}`} onClick={() => onOpen(doc)}>
            {item.name}
          </button>
        ) : (
          <strong className="block truncate text-xs font-semibold text-foreground" title={item.name}>
            {item.name}
          </strong>
        )}
        <span className="block text-[11px] tabular-nums text-muted-foreground" data-testid="tray-row-stage">
          {stageText(item)}
        </span>
        <UploadProgress item={item} />
        {problem && (
          <span className="block text-[11px] leading-snug text-destructive" data-testid="tray-row-error">
            {problem}
          </span>
        )}
      </div>
      {item.doc && item.status !== 'rejected' && <StatusBadge status={item.doc.status} />}
    </li>
  );
}
