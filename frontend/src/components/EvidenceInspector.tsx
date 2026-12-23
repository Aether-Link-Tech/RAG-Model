// Evidence inspector (FR-045 / AL-71): opens when a citation is clicked and shows the cited
// passage with its supporting sentence highlighted, plus document name, page and section.
// Uses the passage text already in the answer's sources (no extra request). Side panel on
// desktop, full-screen sheet on phones; Escape or the close button closes it and focus
// returns to the citation that opened it.
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, FileText, ScanText, X } from 'lucide-react';
import Button from './Button';
import { Button as UiButton } from './ui/button';
import { HighlightedExcerpt } from './SourcesPanel';
import { useFocusTrap } from '../hooks/useFocusTrap';
import type { ChatSource } from '../types';

interface Props {
  source: ChatSource | null;
  onClose: () => void;
  canOpenViewer?: boolean;
  onOpenViewer?: (source: ChatSource) => void;
}

export default function EvidenceInspector({ source, onClose, canOpenViewer = false, onOpenViewer }: Props) {
  const panelRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const open = source !== null;

  useFocusTrap(panelRef, open, onClose);

  // Bring the highlighted sentence into view in long passages.
  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector('mark')?.scrollIntoView?.({ block: 'center' });
  }, [open, source]);

  if (!source) return null;
  const pct = Math.round(Math.max(0, Math.min(1, source.score)) * 100);

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="evidence-backdrop fixed inset-0 bg-[var(--backdrop)] backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        ref={panelRef}
        className="ws-inspector relative z-10 flex h-full w-full max-w-md flex-col gap-4 overflow-y-auto border-l border-[var(--ws-border)] bg-[var(--ws-surface)] p-5 text-[var(--ws-text)] shadow-2xl focus-visible:outline-none"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--ws-border)] pb-3">
          <span
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--ws-surface-2)] text-xs font-semibold text-[var(--ws-text)] tabular-nums"
            aria-label={`Source ${source.marker}`}
          >
            {source.marker}
          </span>
          <h2 id={titleId} className="flex min-w-0 flex-1 items-center gap-2 truncate text-sm font-semibold text-[var(--ws-text)]">
            <FileText size={16} className="shrink-0 text-[var(--ws-muted)]" aria-hidden="true" />
            <span className="truncate">{source.document_name}</span>
          </h2>
          <UiButton
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
            aria-label="Close evidence"
            onClick={onClose}
          >
            <X className="size-4" aria-hidden="true" />
          </UiButton>
        </div>

        <dl className="grid grid-cols-3 gap-2 rounded-xl border border-[var(--ws-border)] bg-[var(--ws-surface-2)] p-3 text-xs">
          <div>
            <dt className="text-[var(--ws-muted)]">Page</dt>
            <dd className="mt-0.5 font-medium text-[var(--ws-text)] tabular-nums">{source.page ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-[var(--ws-muted)]">Section</dt>
            <dd className="mt-0.5 truncate font-medium text-[var(--ws-text)]">{source.section || '—'}</dd>
          </div>
          <div>
            <dt className="text-[var(--ws-muted)]">Relevance</dt>
            <dd className="mt-0.5 font-medium text-[var(--ws-text)] tabular-nums">{pct}%</dd>
          </div>
        </dl>

        {source.source_type === 'ocr' && (
          <p className="flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            <ScanText size={14} className="shrink-0" aria-hidden="true" />
            <span>Text extracted from an image via OCR; it may contain errors.</span>
          </p>
        )}

        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium uppercase tracking-wider text-[var(--ws-muted)]">Cited passage</h3>
          <blockquote className="whitespace-pre-line rounded-xl border border-[var(--ws-border)] bg-[var(--ws-surface-2)] p-3.5 text-sm leading-relaxed text-[var(--ws-text-secondary)]">
            <HighlightedExcerpt text={source.text} highlight={source.highlight} />
          </blockquote>
        </div>

        {canOpenViewer && onOpenViewer && (
          <div className="mt-auto pt-2">
            <Button wide onClick={() => onOpenViewer(source)}>
              <ExternalLink size={15} aria-hidden="true" />
              {source.page != null ? `Open document (p. ${source.page})` : 'Open document'}
            </Button>
          </div>
        )}
      </aside>
    </div>,
    document.body,
  );
}
