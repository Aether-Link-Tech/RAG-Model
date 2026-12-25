import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import OcrOutcomesPanel from './OcrOutcomesPanel';
import type { DocumentWithOcr } from '@/types/ocr';

vi.mock('@/services/documentService', () => ({
  listDocuments: vi.fn(),
}));

import { listDocuments } from '@/services/documentService';

const BASE_DOCS: DocumentWithOcr[] = [
  {
    id: 'd1',
    filename: 'policy.pdf',
    mime_type: 'application/pdf',
    file_size: 102400,
    file_hash: 'a'.repeat(64),
    status: 'indexed',
    visibility: 'public',
    is_owner: true,
    user_id: 'u1',
    error_message: null,
    created_at: '2026-12-19T10:00:00Z',
    updated_at: '2026-12-19T10:05:00Z',
  },
  {
    id: 'd2',
    filename: 'scan-blurry.pdf',
    mime_type: 'application/pdf',
    file_size: 204800,
    file_hash: 'b'.repeat(64),
    status: 'failed',
    visibility: 'private',
    is_owner: true,
    user_id: 'u1',
    error_message: 'OCR timeout on page 3',
    created_at: '2026-12-19T11:00:00Z',
    updated_at: '2026-12-19T11:02:00Z',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listDocuments).mockResolvedValue([...BASE_DOCS]);
});

describe('OcrOutcomesPanel', () => {
  it('shows honest unavailable notice and real document outcomes when OCR metrics are absent', async () => {
    render(<OcrOutcomesPanel />);

    expect(await screen.findByTestId('ocr-metrics-unavailable')).toHaveTextContent(
      /ocr accuracy metrics are not yet available/i,
    );
    expect(screen.getByTestId('ocr-total-files')).toHaveTextContent('2');
    expect(screen.getByTestId('ocr-indexed-count')).toHaveTextContent('1');
    expect(screen.getByTestId('ocr-failed-count')).toHaveTextContent('1');
    expect(screen.queryByTestId('ocr-avg-confidence')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ocr-avg-cer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ocr-avg-wer')).not.toBeInTheDocument();

    const rows = screen.getAllByTestId('ocr-outcome-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText('OCR timeout on page 3')).toBeInTheDocument();
  });

  it('filters rows by outcome status and search query', async () => {
    const user = userEvent.setup();
    render(<OcrOutcomesPanel />);

    expect(await screen.findAllByTestId('ocr-outcome-row')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: /^failed/i }));
    expect(screen.getAllByTestId('ocr-outcome-row')).toHaveLength(1);
    expect(screen.getByText('scan-blurry.pdf')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/search ocr outcomes/i), 'nonexistent');
    expect(screen.getByText(/no matching files/i)).toBeInTheDocument();
  });

  it('displays backend-reported OCR accuracy metrics when present', async () => {
    vi.mocked(listDocuments).mockResolvedValueOnce([
      {
        ...BASE_DOCS[0],
        ocr_engine: 'paddleocr',
        ocr_mode: 'hybrid',
        ocr_confidence: 0.942,
        cer: 0.018,
        wer: 0.041,
        processing_ms: 1450,
      } as DocumentWithOcr,
    ] as Awaited<ReturnType<typeof listDocuments>>);

    render(<OcrOutcomesPanel />);

    expect(await screen.findByTestId('ocr-avg-confidence')).toHaveTextContent('94.2%');
    expect(screen.getByTestId('ocr-avg-cer')).toHaveTextContent('1.8%');
    expect(screen.getByTestId('ocr-avg-wer')).toHaveTextContent('4.1%');
    expect(screen.queryByTestId('ocr-metrics-unavailable')).not.toBeInTheDocument();
    expect(screen.getByText('paddleocr / hybrid')).toBeInTheDocument();
    expect(screen.getByText('1.45 s')).toBeInTheDocument();
  });

  it('shows error notice and retries when listDocuments fails', async () => {
    const user = userEvent.setup();
    vi.mocked(listDocuments).mockRejectedValueOnce(new Error('Network down'));

    render(<OcrOutcomesPanel />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Network down');

    await user.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByTestId('ocr-total-files')).toHaveTextContent('2');
  });
});
