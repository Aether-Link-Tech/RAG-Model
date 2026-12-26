import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, RotateCcw, Search, X, ZoomIn, ZoomOut } from 'lucide-react';
import { locatePassage } from '../utils/passage';
import { Lens } from './al-edrisy/lens';

interface TxtViewerProps {
  data: ArrayBuffer;
  filename: string;
  /** Highlight this cited passage and scroll to it. */
  passage?: { text: string; highlight?: string | null } | null;
  onPassageResult?: (found: boolean) => void;
}

const MIN_SCALE = 0.75;
const MAX_SCALE = 2.0;
const SCALE_STEP = 0.15;

export default function TxtViewer({ data, filename, passage = null, onPassageResult }: TxtViewerProps) {
  const [scale, setScale] = useState(1);
  const [lensEnabled, setLensEnabled] = useState(false);
  const [query, setQuery] = useState('');
  const [activeMatch, setActiveMatch] = useState(0);
  const contentRef = useRef<HTMLPreElement>(null);

  const text = useMemo(() => new TextDecoder('utf-8', { fatal: false }).decode(data), [data]);

  const trimmedQuery = query.trim();

  const matches = useMemo(() => {
    if (!trimmedQuery) return [] as { start: number; end: number }[];
    const lowerText = text.toLowerCase();
    const lowerQuery = trimmedQuery.toLowerCase();
    const found: { start: number; end: number }[] = [];
    let pos = 0;
    while (pos <= lowerText.length - lowerQuery.length) {
      const idx = lowerText.indexOf(lowerQuery, pos);
      if (idx === -1) break;
      found.push({ start: idx, end: idx + lowerQuery.length });
      pos = idx + Math.max(1, lowerQuery.length);
    }
    return found;
  }, [text, trimmedQuery]);

  useEffect(() => {
    setActiveMatch(0);
  }, [trimmedQuery, text]);

  useEffect(() => {
    if (!matches.length) return;
    const activeEl = contentRef.current?.querySelector<HTMLElement>('[data-active-match="true"]');
    activeEl?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [activeMatch, matches]);

  // Where the cited passage is in the file (light) and its key sentence (strong).
  const passageRanges = useMemo(() => {
    if (!passage) return null;
    const soft = locatePassage(text, passage.text);
    const strong = passage.highlight ? locatePassage(text, passage.highlight) : null;
    return soft || strong ? { soft, strong } : null;
  }, [text, passage]);

  useEffect(() => {
    if (!passage) return;
    onPassageResult?.(Boolean(passageRanges));
    if (passageRanges) {
      contentRef.current
        ?.querySelector<HTMLElement>('[data-source-mark="true"]')
        ?.scrollIntoView?.({ block: 'center' });
    }
    // Report once per file and passage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passageRanges]);

  const renderedText = useMemo<ReactNode>(() => {
    if (!matches.length && passageRanges) {
      const cuts = new Set<number>([0, text.length]);
      [passageRanges.soft, passageRanges.strong].forEach((r) => {
        if (r) {
          cuts.add(r.start);
          cuts.add(r.end);
        }
      });
      const points = [...cuts].sort((a, b) => a - b);
      const nodes: ReactNode[] = [];
      let marked = false;
      for (let i = 0; i < points.length - 1; i += 1) {
        const a = points[i];
        const b = points[i + 1];
        if (b <= a) continue;
        const { soft, strong } = passageRanges;
        const inStrong = strong && a >= strong.start && b <= strong.end;
        const inSoft = soft && a >= soft.start && b <= soft.end;
        if (inStrong || inSoft) {
          nodes.push(
            <mark
              key={a}
              className={`source-mark${inStrong ? ' source-mark--key' : ''}`}
              data-source-mark={marked ? undefined : 'true'}
            >
              {text.slice(a, b)}
            </mark>,
          );
          marked = true;
        } else nodes.push(text.slice(a, b));
      }
      return nodes;
    }
    if (!matches.length) return text;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    matches.forEach((m, index) => {
      if (m.start > cursor) {
        nodes.push(text.slice(cursor, m.start));
      }
      const isCurrent = index === activeMatch;
      nodes.push(
        <mark
          key={`${m.start}-${m.end}`}
          className={`doc-viewer__mark${isCurrent ? ' doc-viewer__mark--active' : ''}`}
          data-active-match={isCurrent ? 'true' : undefined}
        >
          {text.slice(m.start, m.end)}
        </mark>,
      );
      cursor = m.end;
    });
    if (cursor < text.length) {
      nodes.push(text.slice(cursor));
    }
    return nodes;
  }, [text, matches, activeMatch, passageRanges]);

  function stepMatch(delta: number) {
    if (!matches.length) return;
    setActiveMatch((prev) => (prev + delta + matches.length) % matches.length);
  }

  return (
    <div className="doc-viewer__body" data-testid="txt-viewer">
      <div className="doc-viewer__toolbar" role="toolbar" aria-label={`Text controls for ${filename}`}>
        <div className="doc-viewer__group">
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Zoom out"
            disabled={scale <= MIN_SCALE}
            onClick={() => setScale((s) => Math.max(MIN_SCALE, Number((s - SCALE_STEP).toFixed(2))))}
          >
            <ZoomOut size={15} />
          </button>
          <span className="doc-viewer__zoom-label tabular-nums">{Math.round(scale * 100)}%</span>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Zoom in"
            disabled={scale >= MAX_SCALE}
            onClick={() => setScale((s) => Math.min(MAX_SCALE, Number((s + SCALE_STEP).toFixed(2))))}
          >
            <ZoomIn size={15} />
          </button>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Reset zoom"
            title="Reset zoom"
            disabled={scale === 1}
            onClick={() => setScale(1)}
          >
            <RotateCcw size={14} />
          </button>
          <button
            type="button"
            aria-label="Toggle magnifier lens"
            aria-pressed={lensEnabled}
            title={lensEnabled ? 'Disable magnifier lens' : 'Enable magnifier lens'}
            onClick={() => setLensEnabled((v) => !v)}
            className={`ml-2 inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-[transform,background-color,color,border-color] duration-150 ease-[var(--ease-out)] active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              lensEnabled
                ? 'border-brand bg-brand text-brand-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            <Search size={13} aria-hidden="true" />
            <span>Lens</span>
          </button>
        </div>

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
            placeholder="Find in document"
            aria-label="Find in document"
          />
          {trimmedQuery && (
            <>
              <span className="doc-viewer__match-count tabular-nums" data-testid="search-match-count">
                {matches.length > 0 ? `${activeMatch + 1} / ${matches.length}` : '0 matches'}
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

      <div className="doc-viewer__canvas-scroll">
        <Lens
          enabled={lensEnabled}
          zoomFactor={2}
          lensSize={190}
          ariaLabel={`Magnifier lens for ${filename}`}
          overlayContent={
            <pre
              aria-hidden="true"
              className="doc-viewer__txt"
              style={{ fontSize: `${(14 * scale).toFixed(1)}px` }}
            >
              {renderedText}
            </pre>
          }
        >
          <pre
            ref={contentRef}
            className="doc-viewer__txt"
            style={{ fontSize: `${(14 * scale).toFixed(1)}px` }}
          >
            {renderedText}
          </pre>
        </Lens>
      </div>
    </div>
  );
}
