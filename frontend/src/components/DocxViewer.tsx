import { useEffect, useState } from 'react';
import mammoth from 'mammoth';

export interface DocxViewerProps {
  data: ArrayBuffer;
  filename: string;
}

export default function DocxViewer({ data }: DocxViewerProps) {
  const [html, setHtml] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    mammoth
      .convertToHtml({ arrayBuffer: data })
      .then((result) => {
        if (!cancelled) {
          setHtml(result.value || '<p><em>Empty document</em></p>');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to render DOCX file.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [data]);

  if (loading) {
    return (
      <div className="doc-viewer__state" data-testid="docx-loading">
        <p>Rendering Word document...</p>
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

  return (
    <div
      className="h-full overflow-auto p-6 bg-background text-foreground"
      data-testid="docx-preview"
    >
      <div
        className="mx-auto max-w-3xl rounded-xl border border-border bg-card p-8 shadow-sm prose prose-sm dark:prose-invert max-w-none"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
