// Side panel that opens a cited source file next to the chat and highlights the
// passage the answer used. PDF, TXT and Word files show the passage highlighted
// in the file; images show the picture with the text read from it.
// The original file can only be opened by its owner (a backend security rule);
// for other people's public files the panel shows the cited passage instead.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  FileImage,
  FileText,
  Lock,
  Maximize2,
  Minimize2,
  PanelRightClose,
  ScanText,
} from 'lucide-react';
import axios from 'axios';
import PdfViewer from './PdfViewer';
import TxtViewer from './TxtViewer';
import ImageViewer from './ImageViewer';
import DocxViewer from './DocxViewer';
import { HighlightedExcerpt } from './SourcesPanel';
import { fetchDocumentContent, getDocument, isViewableDocument } from '../services/documentService';
import { statusOf } from '../services/api';
import { extensionOf } from '../utils/format';
import type { ChatSource, Document } from '../types';

type FileKind = 'pdf' | 'txt' | 'image' | 'docx' | 'other';

type Loaded =
  | { status: 'ready'; doc: Document; data: ArrayBuffer; mime: string; kind: FileKind }
  | { status: 'passage-only'; reason: 'not-owner' | 'not-viewable' | 'missing'; doc: Document | null }
  | { status: 'error'; message: string };

const WIDTH_KEY = 'aether.sourcePanelWidth';
export const SOURCE_PANEL_MIN = 380;
const SOURCE_PANEL_MAX_SHARE = 0.7;

function kindOf(doc: Document, mime: string | null): FileKind {
  const type = (mime || doc.mime_type || '').toLowerCase();
  const ext = extensionOf(doc.filename);
  if (type === 'application/pdf' || ext === '.pdf') return 'pdf';
  if (type === 'text/plain' || ext === '.txt') return 'txt';
  if (type === 'image/png' || type === 'image/jpeg' || ['.png', '.jpg', '.jpeg'].includes(ext)) return 'image';
  if (type.includes('wordprocessingml') || ext === '.docx') return 'docx';
  return 'other';
}

function fileTypeLabel(name: string, loaded: Loaded | null): string {
  const ext = extensionOf(loaded && loaded.status === 'ready' ? loaded.doc.filename : name).replace('.', '');
  return ext ? ext.toUpperCase() : 'FILE';
}

function downloadFile(data: ArrayBuffer, mime: string, filename: string) {
  const url = URL.createObjectURL(new Blob([data], { type: mime || 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readWidth(): number {
  const fallback = Math.min(620, Math.round(window.innerWidth * 0.45));
  try {
    const saved = Number(window.localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved >= SOURCE_PANEL_MIN ? saved : fallback;
  } catch {
    return fallback;
  }
}

async function loadSource(documentId: string, signal: AbortSignal): Promise<Loaded> {
  let doc: Document | null = null;
  try {
    doc = await getDocument(documentId);
    if (!doc.is_owner) return { status: 'passage-only', reason: 'not-owner', doc };
    if (!isViewableDocument(doc) || kindOf(doc, null) === 'other') {
      return { status: 'passage-only', reason: 'not-viewable', doc };
    }
    const payload = await fetchDocumentContent(documentId, signal);
    return { status: 'ready', doc, data: payload.data, mime: payload.mimeType, kind: kindOf(doc, payload.mimeType) };
  } catch (err) {
    if (axios.isCancel(err)) throw err;
    const code = statusOf(err);
    if (code === 404) return { status: 'passage-only', reason: 'missing', doc };
    if (code === 415) return { status: 'passage-only', reason: 'not-viewable', doc };
    return { status: 'error', message: 'Could not open this file. Please try again.' };
  }
}

interface SourcePreviewPanelProps {
  open: boolean;
  sources: ChatSource[];
  activeMarker: number | null;
  onSelect: (marker: number) => void;
  onClose: () => void;
  /** Open the file in the full page viewer (owner only). */
  onOpenFullViewer?: (source: ChatSource) => void;
  /** Width in px while open on a wide screen (0 when closed or shown over the chat). */
  onLayoutWidth?: (width: number) => void;
}

export default function SourcePreviewPanel({
  open,
  sources,
  activeMarker,
  onSelect,
  onClose,
  onOpenFullViewer,
  onLayoutWidth,
}: SourcePreviewPanelProps) {
  const active = sources.find((s) => s.marker === activeMarker) ?? sources[0] ?? null;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // Was the passage found in the file? Kept per source, so a result from one
  // source can never show up while another is selected.
  const activeKey = active ? `${active.document_id}-${active.marker}` : '';
  const activeKeyRef = useRef(activeKey);
  activeKeyRef.current = activeKey;
  const [foundState, setFoundState] = useState<{ key: string; value: boolean } | null>(null);
  const found = foundState && foundState.key === activeKey ? foundState.value : null;
  const [passageOpen, setPassageOpen] = useState(true);
  const [width, setWidth] = useState(readWidth);
  const [wide, setWide] = useState(() => window.matchMedia?.('(min-width: 1100px)').matches ?? true);
  const [resizing, setResizing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const cache = useRef(new Map<string, Loaded>());

  // Load (or reuse) the file of the selected source.
  useEffect(() => {
    if (!open || !active) return;
    const cached = cache.current.get(active.document_id);
    if (cached) {
      setLoaded(cached);
      return;
    }
    setLoaded(null);
    const controller = new AbortController();
    loadSource(active.document_id, controller.signal)
      .then((result) => {
        if (result.status !== 'error') cache.current.set(active.document_id, result);
        setLoaded(result);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [open, active?.document_id, active?.marker]);

  // Wide screens show the panel beside the chat; narrow ones show it over the chat.
  useEffect(() => {
    const query = window.matchMedia?.('(min-width: 1100px)');
    if (!query) return;
    const onChange = () => setWide(query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);

  const maxWidth = Math.round(window.innerWidth * SOURCE_PANEL_MAX_SHARE);
  const shownWidth = expanded ? maxWidth : Math.min(width, maxWidth);
  useEffect(() => {
    onLayoutWidth?.(open && wide ? shownWidth : 0);
  }, [open, wide, shownWidth, onLayoutWidth]);

  // Escape closes the panel.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="alertdialog"], [role="dialog"][aria-modal="true"]')) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Drag the left edge to resize.
  const onResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = shownWidth;
      setResizing(true);
      setExpanded(false);
      const onMove = (e: PointerEvent) => {
        const max = Math.round(window.innerWidth * SOURCE_PANEL_MAX_SHARE);
        setWidth(Math.min(max, Math.max(SOURCE_PANEL_MIN, startWidth + (startX - e.clientX))));
      };
      const stop = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', stop);
        window.removeEventListener('pointercancel', stop);
        window.removeEventListener('blur', stop);
        setResizing(false);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
      window.addEventListener('blur', stop);
    },
    [shownWidth],
  );

  useEffect(() => {
    if (resizing) return;
    try {
      window.localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // Storage can be blocked; the width then resets next time.
    }
  }, [width, resizing]);

  const reportFound = useCallback(
    (value: boolean) => setFoundState({ key: activeKeyRef.current, value }),
    [],
  );

  if (!open || !active) return null;

  const passage = { text: active.text, highlight: active.highlight ?? null };
  const pageLabel = active.page != null ? `page ${active.page}` : null;

  let status: string | null = null;
  if (loaded?.status === 'ready') {
    if (loaded.kind === 'image') status = 'Text from this image is highlighted below';
    else if (found === true) status = 'Cited part highlighted';
    else if (found === false) status = 'Exact words not found, see the passage below';
  }

  const body = (() => {
    if (!loaded) return <div className="source-preview__state">Opening {active.document_name}…</div>;
    if (loaded.status === 'error') return <div className="source-preview__state source-preview__state--error">{loaded.message}</div>;
    if (loaded.status === 'passage-only') {
      return (
        <div className="source-preview__state">
          <Lock size={20} aria-hidden="true" />
          <p>
            {loaded.reason === 'not-owner'
              ? 'This is a shared public file. Only its owner can open the original, so the cited passage is shown below.'
              : loaded.reason === 'missing'
                ? 'The original file is no longer available. The cited passage is shown below.'
                : 'This file type cannot be shown here. The cited passage is shown below.'}
          </p>
        </div>
      );
    }
    const key = `${active.document_id}-${active.marker}`;
    switch (loaded.kind) {
      case 'pdf':
        return (
          <PdfViewer
            key={key}
            data={loaded.data}
            filename={loaded.doc.filename}
            initialPage={active.page ?? 1}
            passage={passage}
            onPassageResult={reportFound}
          />
        );
      case 'txt':
        return (
          <TxtViewer key={key} data={loaded.data} filename={loaded.doc.filename} passage={passage} onPassageResult={reportFound} />
        );
      case 'docx':
        return (
          <DocxViewer key={key} data={loaded.data} filename={loaded.doc.filename} passage={passage} onPassageResult={reportFound} />
        );
      case 'image':
        return <ImageViewer key={key} data={loaded.data} mimeType={loaded.mime} filename={loaded.doc.filename} />;
      default:
        return null;
    }
  })();

  const panel = (
    <>
      {!wide && <div className="source-preview__backdrop" onClick={onClose} aria-hidden="true" />}
      <aside
        className={`source-preview${wide ? ' is-docked' : ''}${resizing ? ' is-resizing' : ''}`}
        style={{ width: wide ? shownWidth : undefined }}
        aria-label="Source file"
        data-testid="source-preview"
      >
        {wide && (
          <div
            className="source-preview__resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize source panel"
            onPointerDown={onResizeStart}
          />
        )}
        <div className="source-preview__tabsbar">
          <nav className="source-preview__tabs" aria-label="Cited sources">
            {sources.map((s) => {
              const isActive = s.marker === active.marker;
              const isImage = /\.(png|jpe?g)$/i.test(s.document_name);
              return (
                <button
                  key={s.marker}
                  type="button"
                  className={`source-preview__tab${isActive ? ' is-active' : ''}`}
                  aria-pressed={isActive}
                  title={`${s.document_name}${s.page != null ? `, page ${s.page}` : ''}`}
                  onClick={() => onSelect(s.marker)}
                >
                  <span className="source-preview__tab-marker">{s.marker}</span>
                  {isImage ? <FileImage size={14} aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />}
                  <span className="source-preview__tab-name">{s.document_name}</span>
                </button>
              );
            })}
          </nav>
          <div className="source-preview__actions">
            {wide && (
              <button
                type="button"
                className="source-preview__iconbtn"
                aria-label={expanded ? 'Make panel smaller' : 'Make panel bigger'}
                title={expanded ? 'Make smaller' : 'Make bigger'}
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            )}
            {loaded?.status === 'ready' && onOpenFullViewer && (
              <button
                type="button"
                className="source-preview__iconbtn"
                aria-label="Open in full viewer"
                title="Open in full viewer"
                onClick={() => onOpenFullViewer(active)}
              >
                <ExternalLink size={15} />
              </button>
            )}
            <button
              type="button"
              className="source-preview__iconbtn"
              aria-label="Close source"
              title="Close"
              onClick={onClose}
            >
              <PanelRightClose size={16} />
            </button>
          </div>
        </div>

        <div className="source-preview__toolbar">
          <span className="source-preview__type">{fileTypeLabel(active.document_name, loaded)}</span>
          {pageLabel && <span className="source-preview__page">{pageLabel}</span>}
          {active.source_type === 'ocr' && (
            <span className="source-preview__ocr" title="Text read from an image">
              <ScanText size={11} aria-hidden="true" /> OCR
            </span>
          )}
          <span className="source-preview__status" role={status ? 'status' : undefined} title={status ?? undefined}>
            {status}
          </span>
          {loaded?.status === 'ready' && (
            <button
              type="button"
              className="source-preview__download"
              onClick={() => downloadFile(loaded.data, loaded.mime, loaded.doc.filename)}
              aria-label={`Download ${loaded.doc.filename}`}
              title="Download"
            >
              <Download size={15} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="source-preview__body">
          <div className="source-preview__surface">{body}</div>
        </div>

        <section className={`source-preview__passage${passageOpen ? ' is-open' : ''}`}>
          <button
            type="button"
            className="source-preview__passage-head"
            aria-expanded={passageOpen}
            onClick={() => setPassageOpen((v) => !v)}
          >
            <span>Cited passage</span>
            {passageOpen ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          {passageOpen && (
            <div className="source-preview__passage-text">
              <HighlightedExcerpt text={active.text} highlight={active.highlight} />
            </div>
          )}
        </section>
      </aside>
    </>
  );

  return createPortal(panel, document.body);
}
