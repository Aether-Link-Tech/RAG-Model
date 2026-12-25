import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import type { ChromaDocumentDetail, ChromaDocumentItem, ChromaStatus, User } from '../types';

vi.mock('../services/adminService', () => ({
  getChromaStatus: vi.fn(),
  reconnectChroma: vi.fn(),
  getChromaDocuments: vi.fn(),
  getChromaDocumentDetail: vi.fn(),
  bulkDeleteChromaDocuments: vi.fn(),
  bulkDownloadChromaDocuments: vi.fn(),
  getChromaIntegrity: vi.fn(),
  fetchUserHealth: vi.fn(),
  fetchAuditLog: vi.fn(),
}));
vi.mock('../services/documentService', () => ({
  listDocuments: vi.fn(async () => []),
  uploadCheck: vi.fn(async () => null),
}));

import * as admin from '../services/adminService';

const adminUser: User = { id: 'a', email: 'admin@example.com', role: 'admin', created_at: '', is_deleted: false };

const STATUS: ChromaStatus = {
  status: 'connected',
  host: 'localhost',
  port: 8001,
  latency_ms: 4.2,
  heartbeat: 123,
  version: '0.5.0',
  public_collection: 'public_knowledge',
  private_collection_template: 'user_{user_id}_private',
  embedding_model: 'nomic-embed-text',
  embedding_model_version: '1.0',
  embedding_dim: 768,
  embedding_batch_size: 32,
  collection_count: 2,
  total_vectors: 10,
  public_vectors: 6,
  private_vectors: 4,
  unknown_collections: 0,
  error: null,
  checked_at: '2026-12-24T10:00:00Z',
};

const PUB_DOC: ChromaDocumentItem = {
  document_id: 'doc-pub-111111',
  filename: 'public-handbook.pdf',
  collection_name: 'public_knowledge',
  kind: 'public',
  owner_user_id: 'u1',
  owner_email: 'admin@example.com',
  owner_name: 'Admin User',
  owner_role: 'admin',
  chunk_count: 6,
  created_at: '2026-12-20T10:00:00Z',
  metadata: { mime_type: 'application/pdf' },
};

const PRIV_DOC: ChromaDocumentItem = {
  document_id: 'doc-priv-222222',
  filename: 'private-notes.pdf',
  collection_name: 'user_u2_private',
  kind: 'private',
  owner_user_id: 'u2',
  owner_email: 'bob@example.com',
  owner_name: 'Bob Member',
  owner_role: 'user',
  chunk_count: 4,
  created_at: '2026-12-23T10:00:00Z',
  metadata: { mime_type: 'application/pdf' },
};

const PRIV_DETAIL: ChromaDocumentDetail = {
  ...PRIV_DOC,
  chunks: [
    {
      chunk_id: 'c-0',
      document_id: PRIV_DOC.document_id,
      filename: PRIV_DOC.filename,
      chunk_index: 0,
      visibility: 'private',
      user_id: 'u2',
      owner_email: 'bob@example.com',
      owner_name: 'Bob Member',
      preview: 'Secret private chunk content.',
      content: 'Secret private chunk content.',
      metadata: { chunk_index: 0 },
    },
  ],
};

function renderPage() {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/admin/chromadb']}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

beforeEach(() => {
  session.start('tok', adminUser, 3600);
  vi.mocked(admin.getChromaStatus).mockResolvedValue(STATUS);
  vi.mocked(admin.reconnectChroma).mockResolvedValue(STATUS);
  vi.mocked(admin.getChromaDocuments).mockImplementation(async (q) => ({
    items: q?.kind === 'private' ? [PRIV_DOC] : [PUB_DOC],
    total: 1,
    public_total: 1,
    private_total: 1,
  }));
  vi.mocked(admin.getChromaDocumentDetail).mockResolvedValue(PRIV_DETAIL);
  vi.mocked(admin.bulkDeleteChromaDocuments).mockResolvedValue({
    action: 'bulk_delete_documents',
    target: '1 document(s)',
    success: true,
    message: 'Deleted 4 vector(s) across 1 document(s).',
    details: { deleted_documents: 1, deleted_vectors: 4 },
  });
});

describe('ChromaDbAdminPage', () => {
  it('displays connection status, KPI totals, and separate Public/Private tabs with owners', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/connected/i)).toBeInTheDocument();
    expect(await screen.findByText('public-handbook.pdf')).toBeInTheDocument();
    const pubRow = screen.getByTestId('chroma-doc-row');
    expect(within(pubRow).getByText('admin@example.com')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /private/i }));
    expect(await screen.findByText('private-notes.pdf')).toBeInTheDocument();
    const privRow = screen.getByTestId('chroma-doc-row');
    expect(within(privRow).getByText('bob@example.com')).toBeInTheDocument();
  });

  it('opens the full unredacted chunk viewer for a private document', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('tab', { name: /private/i }));
    await screen.findByText('private-notes.pdf');
    await user.click(screen.getByRole('button', { name: /^view$/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Secret private chunk content.')).toBeInTheDocument();
    expect(within(dialog).getByText(/bob@example\.com/)).toBeInTheDocument();
  });

  it('supports selecting rows and bulk deleting with confirmation', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('public-handbook.pdf');
    await user.click(screen.getByLabelText('Select all documents'));
    expect(screen.getByText('1 selected')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /delete selected/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^delete vectors$/i }));

    await waitFor(() =>
      expect(admin.bulkDeleteChromaDocuments).toHaveBeenCalledWith([
        { collection_name: 'public_knowledge', document_id: 'doc-pub-111111' },
      ]),
    );
  });

  it('switches date filter modes and sends query params', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('public-handbook.pdf');
    await user.selectOptions(screen.getByLabelText('Date filter mode'), 'after');
    await user.type(screen.getByLabelText('After date'), '2026-12-22');

    await waitFor(() =>
      expect(admin.getChromaDocuments).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'public', after: '2026-12-22' }),
      ),
    );
  });
});
