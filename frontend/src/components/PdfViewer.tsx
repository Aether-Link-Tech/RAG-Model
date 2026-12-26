import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Maximize2,
  RotateCcw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Lens } from './al-edrisy/lens';
import {
  GlobalWorkerOptions,
  TextLayer,
  getDocument,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { locateInPieces } from '../utils/passage';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfPassage {
  /** The cited chunk: shown with a light highlight. */
  text: string;
  /** The sentence that supports the answer: shown with a stronger highlight. */
  highlight?: string | null;
}

interface PdfViewerProps {
  data: ArrayBuffer;
  filename: string;
  initialPage?: number;
  onPageChange?: (page: number) => void;
  /** Highlight this passage on the page and scroll to it. */
  passage?: PdfPassage | null;
  /** Called after each page render: was the passage found on this page? */
  onPassageResult?: (found: boolean, page: number) => void;
}

/** Mark the text layer spans that hold the cited passage; returns the first one. */
function markPassage(container: HTMLElement, passage: PdfPassage): HTMLElement | null {
  const spans = Array.from(container.querySelectorAll<HTMLElement>('span')).filter(
    (span) => !span.querySelector('span') && (span.dataset.rawText ?? span.textContent ?? '').trim(),
  );
  spans.forEach((span) => span.classList.remove('pdf-cited', 'pdf-cited--key'));
  const pieces = spans.map((span) => span.dataset.rawText ?? span.textContent ?? '');
  const soft = locateInPieces(pieces, passage.text);
  const strong = passage.highlight ? locateInPieces(pieces, passage.highlight) : null;
  let first: HTMLElement | null = null;
  spans.forEach((span, index) => {
    const isKey = strong?.ranges.has(index) ?? false;
    if (soft?.ranges.has(index) || isKey) {
      span.classList.add('pdf-cited');
      if (isKey) span.classList.add('pdf-cited--key');
      first = first ?? span;
    }
  });
  return first;
}

interface SearchMatch {
  page: number;
  occurrenceOnPage: number;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.0;
const SCALE_STEP = 0.25;

function clampPage(value: number, total: number): number {
  if (!Number.isFinite(value) || total < 1) return 1;
  return Math.min(Math.max(1, Math.trunc(value)), total);
}

function highlightTextLayer(container: HTMLElement, query: string, activeOccurrence: number | null) {
  const spans = Array.from(container.querySelectorAll('span'));
  let seen = 0;
  const lowerQuery = query.toLowerCase();

  for (const span of spans) {
    const original = span.dataset.rawText ?? span.textContent ?? '';
    if (span.dataset.rawText === undefined) {
      span.dataset.rawText = original;
    }

    if (!lowerQuery) {
      if (span.textContent !== original || span.querySelector('mark')) {
        span.textContent = original;
      }
      continue;
    }

    const lower = original.toLowerCase();
    if (!lower.includes(lowerQuery)) {
      if (span.querySelector('mark')) {
        span.textContent = original;
      }
      continue;
    }

    const fragment = document.createDocumentFragment();
    let cursor = 0;
    while (cursor < original.length) {
      const idx = lower.indexOf(lowerQuery, cursor);
      if (idx === -1) {
        fragment.appendChild(document.createTextNode(original.slice(cursor)));
        break;
      }
      if (idx > cursor) {
        fragment.appendChild(document.createTextNode(original.slice(cursor, idx)));
      }
      const mark = document.createElement('mark');
      const isCurrent = activeOccurrence !== null && seen === activeOccurrence;
      mark.className = `doc-viewer__pdf-mark${isCurrent ? ' doc-viewer__pdf-mark--active' : ''}`;
      mark.textContent = original.slice(idx, idx + lowerQuery.length);
      if (isCurrent) {
        mark.dataset.activeMatch = 'true';
      }
      fragment.appendChild(mark);
      seen += 1;
      cursor = idx + lowerQuery.length;
    }
    span.textContent = '';
    span.appendChild(fragment);
  }

  const activeEl = container.querySelector<HTMLElement>('[data-active-match="true"]');
  activeEl?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}

export default function PdfViewer({
  data,
  filename,
  initialPage = 1,
  onPageChange,
  passage = null,
  onPassageResult,
}: PdfViewerProps) {
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(() => Math.max(1, Math.trunc(initialPage) || 1));
  const [pageInput, setPageInput] = useState(() => String(Math.max(1, Math.trunc(initialPage) || 1)));
  const [scale, setScale] = useState(1.1);
  const [lensEnabled, setLensEnabled] = useState(false);
  const [lensSnapshot, setLensSnapshot] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [searching, setSearching] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const scrollWrapRef = useRef<HTMLDivElement>(null);
  const pageTextCacheRef = useRef<Map<number, string>>(new Map());
  const textLayerReadyRef = useRef(0);
  const passageRef = useRef(passage);
  passageRef.current = passage;
  const onPassageResultRef = useRef(onPassageResult);
  onPassageResultRef.current = onPassageResult;

  // Load the PDF document from the authenticated ArrayBuffer (sliced to avoid StrictMode detachment).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setRenderError(null);
    pageTextCacheRef.current.clear();

    const loadingTask = getDocument({ data: new Uint8Array(data.slice(0)) });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        const startPage = clampPage(initialPage, doc.numPages);
        setPage(startPage);
        setPageInput(String(startPage));
        onPageChange?.(startPage);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setRenderError(err instanceof Error ? err.message : 'Unable to render this PDF document.');
        setLoading(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
      setPdfDoc(null);
    };
  }, [data]);

  const goToPage = useCallback(
    (target: number) => {
      if (numPages < 1) return;
      const clamped = clampPage(target, numPages);
      setPage(clamped);
      setPageInput(String(clamped));
      onPageChange?.(clamped);
    },
    [numPages, onPageChange],
  );

  // Sync external initialPage changes after document load (e.g. navigating between citations).
  useEffect(() => {
    if (!numPages) return;
    const target = clampPage(initialPage, numPages);
    setPage(target);
    setPageInput(String(target));
  }, [initialPage, numPages]);

  // Render active page to canvas + aligned TextLayer.
  useEffect(() => {
    if (!pdfDoc || !numPages) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;

    async function renderCurrentPage() {
      try {
        const pdfPage = await pdfDoc!.getPage(page);
        if (cancelled) return;

        const viewport = pdfPage.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;

        const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;

        const context = canvas.getContext('2d');
        renderTask = pdfPage.render({
          canvas,
          canvasContext: context ?? undefined,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await renderTask.promise;
        if (cancelled) return;
        try {
          setLensSnapshot(canvas.toDataURL('image/png'));
        } catch {
          setLensSnapshot(null);
        }

        const textContainer = textLayerRef.current;
        if (textContainer && typeof TextLayer === 'function') {
          textContainer.innerHTML = '';
          textContainer.style.width = `${viewport.width}px`;
          textContainer.style.height = `${viewport.height}px`;
          textContainer.style.setProperty('--scale-factor', String(viewport.scale));
          // pdf.js sizes and places each text piece with these values; without them
          // the invisible text (and its highlights) did not line up with the page.
          textContainer.style.setProperty('--total-scale-factor', String(viewport.scale));

          const textContent = await pdfPage.getTextContent();
          if (cancelled) return;

          textLayer = new TextLayer({
            textContentSource: textContent,
            container: textContainer,
            viewport,
          });
          await textLayer.render();
          if (cancelled) return;
          textLayerReadyRef.current += 1;

          const trimmed = query.trim();
          const currentMatch = matches[activeMatchIndex];
          const activeOccurrence =
            trimmed && currentMatch && currentMatch.page === page ? currentMatch.occurrenceOnPage : null;
          highlightTextLayer(textContainer, trimmed, activeOccurrence);

          if (passageRef.current) {
            const first = markPassage(textContainer, passageRef.current);
            onPassageResultRef.current?.(Boolean(first), page);
            if (first && !trimmed) first.scrollIntoView?.({ block: 'center' });
          }
        }
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string })?.name;
        if (name === 'RenderingCancelledException' || name === 'AbortException') return;
        setRenderError('Could not render this page.');
      }
    }

    void renderCurrentPage();

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [pdfDoc, numPages, page, scale]);

  // Update search highlights on the already-rendered text layer when query or active match changes.
  useEffect(() => {
    const container = textLayerRef.current;
    if (!container) return;
    const trimmed = query.trim();
    const currentMatch = matches[activeMatchIndex];
    const activeOccurrence =
      trimmed && currentMatch && currentMatch.page === page ? currentMatch.occurrenceOnPage : null;
    highlightTextLayer(container, trimmed, activeOccurrence);
  }, [query, matches, activeMatchIndex, page]);

  // Lazy cross-page text search across the PDF.
  useEffect(() => {
    const trimmed = query.trim();
    if (!pdfDoc || !trimmed) {
      setMatches([]);
      setActiveMatchIndex(0);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const lowerQuery = trimmed.toLowerCase();

    async function runSearch() {
      const found: SearchMatch[] = [];
      for (let p = 1; p <= pdfDoc!.numPages; p += 1) {
        if (cancelled) return;
        let pageText = pageTextCacheRef.current.get(p);
        if (pageText === undefined) {
          const pdfPage = await pdfDoc!.getPage(p);
          if (cancelled) return;
          const content = await pdfPage.getTextContent();
          pageText = content.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ');
          pageTextCacheRef.current.set(p, pageText);
        }

        const lowerText = pageText.toLowerCase();
        let pos = 0;
        let occurrenceOnPage = 0;
        while (pos <= lowerText.length - lowerQuery.length) {
          const idx = lowerText.indexOf(lowerQuery, pos);
          if (idx === -1) break;
          found.push({ page: p, occurrenceOnPage });
          occurrenceOnPage += 1;
          pos = idx + Math.max(1, lowerQuery.length);
        }
      }

      if (cancelled) return;
      setMatches(found);
      setActiveMatchIndex(0);
      setSearching(false);
      if (found.length > 0 && found[0].page !== page) {
        goToPage(found[0].page);
      }
    }

    void runSearch();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, query]);

  // Keyboard page navigation when not typing in an input.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPage(page - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToPage(page + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [page, goToPage]);

  function stepMatch(delta: number) {
    if (!matches.length) return;
    const nextIdx = (activeMatchIndex + delta + matches.length) % matches.length;
    setActiveMatchIndex(nextIdx);
    const targetPage = matches[nextIdx].page;
    if (targetPage !== page) {
      goToPage(targetPage);
    }
  }

  async function fitWidth() {
    if (!pdfDoc || !scrollWrapRef.current) return;
    const pdfPage = await pdfDoc.getPage(page);
    const baseViewport = pdfPage.getViewport({ scale: 1 });
    const available = Math.max(320, scrollWrapRef.current.clientWidth - 48);
    const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number((available / baseViewport.width).toFixed(2))));
    setScale(nextScale);
  }

  function commitPageInput() {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(page));
      return;
    }
    goToPage(parsed);
  }

  const trimmedQuery = query.trim();

  return (
    <div className="doc-viewer__body" data-testid="pdf-viewer">
      <div className="doc-viewer__toolbar" role="toolbar" aria-label={`PDF controls for ${filename}`}>
        {/* Page navigation */}
        <div className="doc-viewer__group">
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Previous page"
            disabled={loading || page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <div className="doc-viewer__page-control">
            <input
              type="text"
              inputMode="numeric"
              className="doc-viewer__page-input tabular-nums"
              aria-label="Page number"
              value={pageInput}
              disabled={loading || numPages < 1}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={commitPageInput}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPageInput();
                }
              }}
            />
            <span className="doc-viewer__page-total tabular-nums" data-testid="pdf-page-total">
              / {numPages || '–'}
            </span>
          </div>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Next page"
            disabled={loading || page >= numPages}
            onClick={() => goToPage(page + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>

        {/* Zoom controls */}
        <div className="doc-viewer__group">
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Zoom out"
            disabled={loading || scale <= MIN_SCALE}
            onClick={() => setScale((s) => Math.max(MIN_SCALE, Number((s - SCALE_STEP).toFixed(2))))}
          >
            <ZoomOut size={15} />
          </button>
          <span className="doc-viewer__zoom-label tabular-nums" data-testid="pdf-zoom-label">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Zoom in"
            disabled={loading || scale >= MAX_SCALE}
            onClick={() => setScale((s) => Math.min(MAX_SCALE, Number((s + SCALE_STEP).toFixed(2))))}
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Fit width"
            title="Fit width"
            disabled={loading}
            onClick={() => void fitWidth()}
          >
            <Maximize2 size={14} />
          </button>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Reset zoom"
            title="Reset zoom"
            disabled={loading || scale === 1}
            onClick={() => setScale(1)}
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            aria-label="Toggle magnifier lens"
            aria-pressed={lensEnabled}
            title={lensEnabled ? 'Disable magnifier lens' : 'Enable magnifier lens'}
            disabled={loading}
            onClick={() => setLensEnabled((v) => !v)}
            className={`ml-2 inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-[transform,background-color,color,border-color] duration-150 ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
              lensEnabled
                ? 'border-brand bg-brand text-brand-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <Search size={13} aria-hidden="true" />
            <span>Lens</span>
          </button>
        </div>

        {/* Text search */}
        <div className="doc-viewer__search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                stepMatch(e.shiftKey ? -1 : 1);
              }
            }}
            placeholder="Search PDF text"
            aria-label="Search PDF text"
            disabled={loading}
          />
          {trimmedQuery && (
            <>
              <span className="doc-viewer__match-count tabular-nums" data-testid="search-match-count">
                {searching
                  ? 'Searching…'
                  : matches.length > 0
                    ? `${activeMatchIndex + 1} / ${matches.length}`
                    : '0 matches'}
              </span>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Previous match"
                disabled={matches.length === 0}
                onClick={() => stepMatch(-1)}
              >
                <ChevronUp size={14} />
              </button>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Next match"
                disabled={matches.length === 0}
                onClick={() => stepMatch(1)}
              >
                <ChevronDown size={14} />
              </button>
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Clear search"
                onClick={() => setQuery('')}
              >
                <X size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      <div ref={scrollWrapRef} className="doc-viewer__canvas-scroll">
        {loading && (
          <div className="doc-viewer__state" role="status">
            Loading PDF…
          </div>
        )}
        {renderError && !loading && (
          <div className="doc-viewer__state doc-viewer__state--error" role="alert">
            {renderError}
          </div>
        )}
        {!loading && !renderError && (
          <Lens
            enabled={lensEnabled}
            zoomFactor={2}
            lensSize={190}
            className="shrink-0"
            ariaLabel={`Magnifier lens for ${filename}`}
            overlayContent={
              lensSnapshot ? (
                <img
                  src={lensSnapshot}
                  alt=""
                  aria-hidden="true"
                  className="block h-full w-full select-none object-contain"
                />
              ) : undefined
            }
          >
            <div className="doc-viewer__pdf-stage">
              <canvas ref={canvasRef} className="doc-viewer__pdf-canvas" />
              <div ref={textLayerRef} className="doc-viewer__pdf-text-layer textLayer" />
            </div>
          </Lens>
        )}
      </div>
    </div>
  );
}
