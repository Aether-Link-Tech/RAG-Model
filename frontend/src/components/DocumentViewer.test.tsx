import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import DocumentViewer from './DocumentViewer';
import { ToastProvider } from './Toast';
import type { Document } from '../types';

const mockGetPage = vi.fn();
const mockDestroy = vi.fn(async () => {});
const mockGetDocument = vi.fn();

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: (...args: unknown[]) => mockGetDocument(...args),
  TextLayer: class {
    render() {
      return Promise.resolve();
    }
    cancel() {}
  },
}));

vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/assets/pdf.worker.min.mjs',
}));

const sampleDoc = (over: Partial<Document> = {}): Document => ({
  id: 'doc-1',
  filename: 'Handbook.pdf',
  mime_type: 'application/pdf',
  file_size: 4096,
  file_hash: 'a'.repeat(64),
  status: 'indexed',
  visibility: 'private',
  is_owner: true,
  user_id: 'u1',
  error_message: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: null,
  ...over,
});

function encode(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetPage.mockImplementation(async (pageNum: number) => ({
    getViewport: ({ scale }: { scale: number }) => ({
      width: 600 * scale,
      height: 800 * scale,
      scale,
    }),
    render: () => ({
      promise: Promise.resolve(),
      cancel: vi.fn(),
    }),
    getTextContent: async () => ({
      items: [
        {
          str:
            pageNum === 1
              ? 'Introduction to Aether Link'
              : pageNum === 2
                ? 'Paid leave policy: 20 days per year'
                : 'Appendix and references',
        },
      ],
    }),
  }));

  mockGetDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 3,
      getPage: mockGetPage,
      destroy: mockDestroy,
    }),
    destroy: vi.fn(),
  });
});

describe('DocumentViewer', () => {
  it('renders TXT content with search highlighting and zoom controls', async () => {
    const doc = sampleDoc({ filename: 'Notes.txt', mime_type: 'text/plain' });
    render(
      <ToastProvider>
        <DocumentViewer
          doc={doc}
          data={encode('Alpha beta alpha gamma')}
          mimeType="text/plain"
          loading={false}
          error={null}
          onBack={vi.fn()}
        />
      </ToastProvider>,
    );

    expect(screen.getByTestId('txt-viewer')).toBeInTheDocument();
    expect(screen.getByText(/Alpha beta alpha gamma/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/find in document/i), 'alpha');
    expect(screen.getByTestId('search-match-count')).toHaveTextContent('1 / 2');

    await userEvent.click(screen.getByRole('button', { name: /next match/i }));
    expect(screen.getByTestId('search-match-count')).toHaveTextContent('2 / 2');

    await userEvent.click(screen.getByRole('button', { name: /zoom in/i }));
    expect(screen.getByText('115%')).toBeInTheDocument();
  });

  it('opens PDF at the requested 1-based cited page and supports page nav, zoom, and search', async () => {
    const onPageChange = vi.fn();
    render(
      <ToastProvider>
        <DocumentViewer
          doc={sampleDoc()}
          data={encode('%PDF-1.4 mock')}
          mimeType="application/pdf"
          loading={false}
          error={null}
          initialPage={2}
          onBack={vi.fn()}
          onPageChange={onPageChange}
        />
      </ToastProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('pdf-page-total')).toHaveTextContent('/ 3'));
    expect(screen.getByLabelText(/page number/i)).toHaveValue('2');
    expect(mockGetPage).toHaveBeenCalledWith(2);

    await userEvent.click(screen.getByRole('button', { name: /next page/i }));
    expect(screen.getByLabelText(/page number/i)).toHaveValue('3');
    expect(onPageChange).toHaveBeenCalledWith(3);

    await userEvent.click(screen.getByRole('button', { name: /zoom in/i }));
    expect(screen.getByTestId('pdf-zoom-label')).toHaveTextContent('135%');

    await userEvent.type(screen.getByLabelText(/search pdf text/i), 'paid leave');
    await waitFor(() => expect(screen.getByTestId('search-match-count')).toHaveTextContent('1 / 1'));
    expect(screen.getByLabelText(/page number/i)).toHaveValue('2');
  });

  it('clamps out-of-range initialPage to the last PDF page', async () => {
    render(
      <ToastProvider>
        <DocumentViewer
          doc={sampleDoc()}
          data={encode('%PDF-1.4 mock')}
          mimeType="application/pdf"
          loading={false}
          error={null}
          initialPage={999}
          onBack={vi.fn()}
        />
      </ToastProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('pdf-page-total')).toHaveTextContent('/ 3'));
    expect(screen.getByLabelText(/page number/i)).toHaveValue('3');
  });

  it('shows safe error state when access is denied or unsupported', () => {
    const onBack = vi.fn();
    render(
      <ToastProvider>
        <DocumentViewer
          doc={null}
          data={null}
          mimeType={null}
          loading={false}
          error="Document not found or you do not have permission to view it."
          errorStatus={404}
          onBack={onBack}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/do not have permission/i);
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });
});
