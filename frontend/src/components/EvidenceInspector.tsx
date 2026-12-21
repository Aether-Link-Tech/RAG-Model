// Evidence inspector (FR-045 / AL-71): opens when a citation is clicked and shows the cited
// passage with its supporting sentence highlighted, plus document name, page and section.
// Uses the passage text already in the answer's sources (no extra request). Side panel on
// desktop, full-screen sheet on phones; Escape or the close button closes it and focus
// returns to the citation that opened it.
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, FileText, ScanText, X } from 'lucide-react';
import Button from './Button';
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
    <>
      <div className="evidence-backdrop" onClick={onClose} />
      <aside
        ref={panelRef}
        className="evidence-inspector"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="evidence-inspector__head">
          <span className="source-card__marker tabular-nums" aria-label={`Source ${source.marker}`}>
            {source.marker}
          </span>
          <h2 id={titleId} className="evidence-inspector__title">
            <FileText size={16} aria-hidden="true" />
            <span>{source.document_name}</span>
          </h2>
          <button type="button" className="icon-button" aria-label="Close evidence" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <dl className="evidence-inspector__facts">
          <div>
            <dt>Page</dt>
            <dd className="tabular-nums">{source.page ?? '—'}</dd>
          </div>
          <div>
            <dt>Section</dt>
            <dd>{source.section || '—'}</dd>
          </div>
          <div>
            <dt>Relevance</dt>
            <dd className="tabular-nums">{pct}%</dd>
          </div>
        </dl>

        {source.source_type === 'ocr' && (
          <p className="evidence-inspector__note">
            <ScanText size={13} aria-hidden="true" /> Text extracted from an image via OCR; it may contain errors.
          </p>
        )}

        <h3 className="evidence-inspector__label">Cited passage</h3>
        <blockquote className="evidence-inspector__passage">
          <HighlightedExcerpt text={source.text} highlight={source.highlight} />
        </blockquote>

        {canOpenViewer && onOpenViewer && (
          <div className="evidence-inspector__actions">
            <Button wide onClick={() => onOpenViewer(source)}>
              <ExternalLink size={15} aria-hidden="true" />
              {source.page != null ? `Open document (p. ${source.page})` : 'Open document'}
            </Button>
          </div>
        )}
      </aside>
    </>,
    document.body,
  );
}
