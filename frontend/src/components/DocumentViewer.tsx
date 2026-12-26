import { useState } from 'react';
import { ArrowLeft, CircleAlert, Download, FileText } from 'lucide-react';
import PdfViewer from './PdfViewer';
import TxtViewer from './TxtViewer';
import ImageViewer from './ImageViewer';
import DocxViewer from './DocxViewer';
import XlsxViewer from './XlsxViewer';
import PptxViewer from './PptxViewer';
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
  const isTxt =
    resolvedMime === 'text/plain' ||
    resolvedMime === 'text/markdown' ||
    resolvedMime === 'text/csv' ||
    resolvedMime === 'application/xml' ||
    ext === '.txt' ||
    ext === '.md' ||
    ext === '.csv' ||
    ext === '.xml';
  const isImage =
    resolvedMime === 'image/png' ||
    resolvedMime === 'image/jpeg' ||
    ext === '.png' ||
    ext === '.jpg' ||
    ext === '.jpeg';
  const isDocx =
    resolvedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === '.docx';
  const isXlsx =
    resolvedMime === 'application/vnd.ms-excel' ||
    resolvedMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    ext === '.xls' ||
    ext === '.xlsx';
  const isPptx =
    resolvedMime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    ext === '.pptx';

  const badgeLabel = isPdf
    ? 'PDF'
    : isTxt
      ? ext ? ext.slice(1).toUpperCase() : 'TXT'
      : isImage
        ? ext === '.png' || resolvedMime === 'image/png'
          ? 'PNG'
          : 'JPG'
        : isDocx
          ? 'DOCX'
          : isXlsx
            ? ext === '.xls' ? 'XLS' : 'XLSX'
            : isPptx
              ? 'PPTX'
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
      ) : data && isDocx ? (
        <DocxViewer data={data} filename={doc?.filename ?? 'document.docx'} />
      ) : data && isXlsx ? (
        <XlsxViewer data={data} filename={doc?.filename ?? 'spreadsheet.xlsx'} />
      ) : data && isPptx ? (
        <PptxViewer data={data} filename={doc?.filename ?? 'presentation.pptx'} />
      ) : (
        <div className="doc-viewer__state doc-viewer__state--error" role="alert">
          <CircleAlert size={22} aria-hidden="true" />
          <p>Inline viewing is supported for PDF, TXT, MD, CSV, XML, PNG, JPG, DOCX, XLS/XLSX, and PPTX files.</p>
          <Button variant="ghost" onClick={onBack}>
            Go back
          </Button>
        </div>
      )}
    </div>
  );
}
