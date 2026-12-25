import { useState } from 'react';
import { ArrowLeft, CircleAlert, Download, FileText } from 'lucide-react';
import PdfViewer from './PdfViewer';
import TxtViewer from './TxtViewer';
import ImageViewer from './ImageViewer';
import Button from './Button';
import { useToast } from './Toast';
import { downloadDocument } from '../services/documentService';
import { getErrorMessage, hasStatus } from '../services/api';
import { extensionOf } from '../utils/format';
import type { Document } from '../types';

export interface DocumentViewerProps {
  doc: Document | null;
  data: ArrayBuffer | null;
  mimeType: string | null;
  loading: boolean;
  error: string | null;
  errorStatus?: number;
  initialPage?: number;
  onBack: () => void;
  onRetry?: () => void;
  onPageChange?: (page: number) => void;
}

export default function DocumentViewer({
  doc,
  data,
  mimeType,
  loading,
  error,
  errorStatus,
  initialPage = 1,
  onBack,
  onRetry,
  onPageChange,
}: DocumentViewerProps) {
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);

  const resolvedMime = (mimeType || doc?.mime_type || '').toLowerCase();
  const ext = doc ? extensionOf(doc.filename) : '';
  const isPdf = resolvedMime === 'application/pdf' || ext === '.pdf';
  const isTxt = resolvedMime === 'text/plain' || ext === '.txt';
  const isImage =
    resolvedMime === 'image/png' ||
    resolvedMime === 'image/jpeg' ||
    ext === '.png' ||
    ext === '.jpg' ||
    ext === '.jpeg';
  const isDocx =
    resolvedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === '.docx';

  const badgeLabel = isPdf
    ? 'PDF'
    : isTxt
      ? 'TXT'
      : isImage
        ? ext === '.png' || resolvedMime === 'image/png'
          ? 'PNG'
          : 'JPG'
        : isDocx
          ? 'DOCX'
          : null;

  async function handleDownload() {
    if (!doc) return;
    setDownloading(true);
    try {
      await downloadDocument(doc);
    } catch (err) {
      toast.error(
        'Download failed',
        hasStatus(err, 404) ? 'The file is no longer available.' : getErrorMessage(err),
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="doc-viewer" data-testid="document-viewer">
      <header className="ws-topbar doc-viewer__header">
        <div className="ws-topbar__left">
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Go back"
            title="Go back"
            onClick={onBack}
          >
            <ArrowLeft size={16} />
          </button>
          <FileText size={16} aria-hidden="true" style={{ flexShrink: 0, color: 'var(--ws-muted)' }} />
          <span className="ws-topbar__title" title={doc?.filename ?? 'Document Viewer'}>
            {doc?.filename ?? 'Document Viewer'}
          </span>
          {badgeLabel && <span className="doc-viewer__badge">{badgeLabel}</span>}
        </div>

        <div className="ws-topbar__actions">
          {doc?.is_owner && (
            <Button
              variant="ghost"
              onClick={() => void handleDownload()}
              loading={downloading}
              loadingText="Downloading"
            >
              <Download size={15} /> Download
            </Button>
          )}
        </div>
      </header>

      {loading ? (
        <div className="doc-viewer__state" role="status">
          Loading document…
        </div>
      ) : error ? (
        <div className="doc-viewer__state doc-viewer__state--error" role="alert">
          <CircleAlert size={22} aria-hidden="true" />
          <p>{error}</p>
          <div className="doc-viewer__state-actions">
            {onRetry && errorStatus !== 404 && errorStatus !== 415 && (
              <Button variant="ghost" onClick={onRetry}>
                Try again
              </Button>
            )}
            <Button variant="ghost" onClick={onBack}>
              Go back
            </Button>
          </div>
        </div>
      ) : data && isPdf ? (
        <PdfViewer
          data={data}
          filename={doc?.filename ?? 'document.pdf'}
          initialPage={initialPage}
          onPageChange={onPageChange}
        />
      ) : data && isTxt ? (
        <TxtViewer data={data} filename={doc?.filename ?? 'document.txt'} />
      ) : data && isImage ? (
        <ImageViewer
          data={data}
          mimeType={resolvedMime || (ext === '.png' ? 'image/png' : 'image/jpeg')}
          filename={doc?.filename ?? 'image'}
        />
      ) : isDocx && doc ? (
        <div className="doc-viewer__state" data-testid="docx-preview">
          <FileText size={28} aria-hidden="true" />
          <p>
            Rich inline rendering for Word (<strong>.docx</strong>) files is not yet enabled. Download the file to view its full formatting, or ask questions about it in Chat.
          </p>
          <div className="doc-viewer__state-actions">
            {doc.is_owner && (
              <Button
                variant="primary"
                onClick={() => void handleDownload()}
                loading={downloading}
                loadingText="Downloading"
              >
                <Download size={15} /> Download DOCX
              </Button>
            )}
            <Button variant="ghost" onClick={onBack}>
              Go back
            </Button>
          </div>
        </div>
      ) : (
        <div className="doc-viewer__state doc-viewer__state--error" role="alert">
          <CircleAlert size={22} aria-hidden="true" />
          <p>Inline viewing is supported for PDF, TXT, PNG, JPG, and DOCX files.</p>
          <Button variant="ghost" onClick={onBack}>
            Go back
          </Button>
        </div>
      )}
    </div>
  );
}
