import { useEffect, useState } from 'react';
import JSZip from 'jszip';

export interface PptxViewerProps {
  data: ArrayBuffer;
  filename: string;
}

interface SlideContent {
  number: number;
  lines: string[];
}

export default function PptxViewer({ data }: PptxViewerProps) {
  const [slides, setSlides] = useState<SlideContent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const zip = await JSZip.loadAsync(data);
        const slideFiles = Object.keys(zip.files)
          .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
          .sort((a, b) => {
            const numA = parseInt(a.match(/slide(\d+)\.xml/i)?.[1] ?? '0', 10);
            const numB = parseInt(b.match(/slide(\d+)\.xml/i)?.[1] ?? '0', 10);
            return numA - numB;
          });

        const parser = new DOMParser();
        const parsed: SlideContent[] = [];

        for (let i = 0; i < slideFiles.length; i++) {
          const xmlText = await zip.files[slideFiles[i]].async('text');
          const doc = parser.parseFromString(xmlText, 'application/xml');
          const paragraphs = Array.from(doc.getElementsByTagName('a:p'));
          const lines: string[] = [];

          for (const p of paragraphs) {
            const runs = Array.from(p.getElementsByTagName('a:t'))
              .map((t) => t.textContent ?? '')
              .join('')
              .trim();
            if (runs) lines.push(runs);
          }

          parsed.push({ number: i + 1, lines });
        }

        if (!cancelled) setSlides(parsed);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to parse PowerPoint file.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [data]);

  if (loading) {
    return (
      <div className="doc-viewer__state" data-testid="pptx-loading">
        <p>Rendering PowerPoint slides...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="doc-viewer__state doc-viewer__state--error" role="alert">
        <p>{error}</p>
      </div>
    );
  }

  if (slides.length === 0) {
    return (
      <div className="doc-viewer__state" data-testid="pptx-preview">
        <p>No slides found in this presentation.</p>
      </div>
    );
  }

  return (
    <div
      className="h-full overflow-auto p-6 bg-background text-foreground"
      data-testid="pptx-preview"
    >
      <div className="mx-auto max-w-3xl space-y-4">
        {slides.map((slide) => (
          <div
            key={slide.number}
            className="rounded-xl border border-border bg-card p-6 shadow-sm"
          >
            <div className="mb-3 flex items-center justify-between border-b border-border pb-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Slide {slide.number}
              </span>
            </div>
            {slide.lines.length === 0 ? (
              <p className="text-xs italic text-muted-foreground">(No text on this slide)</p>
            ) : (
              <div className="space-y-1.5">
                {slide.lines.map((line, idx) => (
                  <p
                    key={idx}
                    className={
                      idx === 0
                        ? 'text-base font-semibold text-foreground'
                        : 'text-sm text-foreground/90'
                    }
                  >
                    {line}
                  </p>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
