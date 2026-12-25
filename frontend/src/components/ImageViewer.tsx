import { useEffect, useState } from 'react';
import { RotateCcw, Search, ZoomIn, ZoomOut } from 'lucide-react';
import { Lens } from './al-edrisy/lens';

interface ImageViewerProps {
  data: ArrayBuffer;
  mimeType: string;
  filename: string;
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;

export default function ImageViewer({ data, mimeType, filename }: ImageViewerProps) {
  const [zoom, setZoom] = useState(1);
  const [lensEnabled, setLensEnabled] = useState(true);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    const blob = new Blob([data], { type: mimeType || 'image/png' });
    const url = URL.createObjectURL(blob);
    setObjectUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [data, mimeType]);

  const img = objectUrl ? (
    <img
      src={objectUrl}
      alt={filename}
      className="block max-w-full rounded-lg object-contain transition-transform duration-150 ease-[var(--ease-out)]"
      style={{
        width: zoom === 1 ? 'auto' : `${Math.round(zoom * 100)}%`,
        maxHeight: zoom === 1 ? '72vh' : 'none',
      }}
    />
  ) : null;

  return (
    <div className="doc-viewer__body" data-testid="image-viewer">
      <div className="doc-viewer__toolbar">
        <div className="doc-viewer__group">
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={zoom <= MIN_ZOOM}
            onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2))))}
          >
            <ZoomOut size={16} />
          </button>
          <span className="doc-viewer__zoom-label tabular-nums">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={zoom >= MAX_ZOOM}
            onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))))}
          >
            <ZoomIn size={16} />
          </button>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Reset zoom"
            title="Reset zoom"
            disabled={zoom === 1}
            onClick={() => setZoom(1)}
          >
            <RotateCcw size={15} />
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
      </div>

      <div className="doc-viewer__canvas-scroll">
        <div className="inline-flex items-center justify-center rounded-xl border border-border bg-card p-3 shadow-[var(--shadow-float)]">
          {img &&
            (lensEnabled ? (
              <Lens zoomFactor={2} lensSize={190} ariaLabel={`Magnifier lens for ${filename}`}>
                {img}
              </Lens>
            ) : (
              img
            ))}
        </div>
      </div>
    </div>
  );
}
