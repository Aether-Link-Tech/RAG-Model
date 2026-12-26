import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import type {
  ChromaDocumentDetail,
  ChromaDocumentItem,
  ChromaStatus,
  RetrievalQueryResponse,
  User,
} from '../types';

vi.mock('../services/adminService', () => ({
  getChromaStatus: vi.fn(),
  reconnectChroma: vi.fn(),
  getChromaDocuments: vi.fn(),
  getChromaDocumentDetail: vi.fn(),
  bulkDeleteChromaDocuments: vi.fn(),
  bulkDownloadChromaDocuments: vi.fn(),
  getChromaIntegrity: vi.fn(),
  getSearchSettings: vi.fn(),
  fetchUserHealth: vi.fn(),
  fetchAuditLog: vi.fn(),
}));
vi.mock('../services/documentService', () => ({
  listDocuments: vi.fn(async () => []),
  uploadCheck: vi.fn(async () => null),
}));
vi.mock('../services/searchService', () => ({
  liveSearch: vi.fn(),
  queryRetrieval: vi.fn(),
}));

import * as admin from '../services/adminService';
import * as searchService from '../services/searchService';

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
  original_available: true,
  original_unavailable_reason: null,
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
  original_available: false,
  original_unavailable_reason: 'Private source file is restricted',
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
      metadata: { chunk_index: 0, page: 1 },
    },
    {
      chunk_id: 'c-1',
      document_id: PRIV_DOC.document_id,
      filename: PRIV_DOC.filename,
      chunk_index: 1,
      visibility: 'private',
      user_id: 'u2',
      owner_email: 'bob@example.com',
      owner_name: 'Bob Member',
      preview: 'Second quarterly budget summary.',
      content: 'Second quarterly budget summary.',
      metadata: { chunk_index: 1, page: 2 },
    },
  ],
};

const PUB_DETAIL: ChromaDocumentDetail = {
  ...PUB_DOC,
  chunks: [
    {
      chunk_id: 'pub-c-0',
      document_id: PUB_DOC.document_id,
      filename: PUB_DOC.filename,
      chunk_index: 0,
      visibility: 'public',
      user_id: 'u1',
      owner_email: 'admin@example.com',
      owner_name: 'Admin User',
      preview: 'Public onboarding guidelines for engineers.',
      content: 'Public onboarding guidelines for engineers.',
      metadata: { chunk_index: 0, page: 3 },
    },
  ],
};

const PUB_SEARCH_RES: RetrievalQueryResponse = {
  query: 'onboarding',
  top_k: 20,
  mode: 'hybrid',
  results: [
    {
      chroma_id: 'pub-c-0',
      document: 'Public onboarding guidelines for engineers.',
      distance: 0.12,
      score: 0.88,
      relevance: 0.88,
      rank: 1,
      semantic_rank: 1,
      keyword_rank: 1,
      rerank_score: null,
      matched_terms: ['onboarding'],
      visibility: 'public',
      metadata: { page: 3, section: 'Getting Started' },
      document_id: PUB_DOC.document_id,
      filename: PUB_DOC.filename,
      section: 'Getting Started',
      chunk_index: 0,
      source_type: 'text',
      page: 3,
    },
  ],
  private_collection_hit: false,
  took_ms: 14.4,
  no_relevant_results: false,
  reranked: false,
  message: null,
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
  vi.clearAllMocks();
  session.start('tok', adminUser, 3600);
  URL.createObjectURL = vi.fn(() => 'blob:mock-url');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(admin.getChromaStatus).mockResolvedValue(STATUS);
  vi.mocked(admin.reconnectChroma).mockResolvedValue(STATUS);
  vi.mocked(admin.getChromaDocuments).mockImplementation(async (q) => ({
    items: q?.kind === 'private' ? [PRIV_DOC] : [PUB_DOC],
    total: 1,
    public_total: 1,
    private_total: 1,
  }));
  vi.mocked(admin.getChromaDocumentDetail).mockImplementation(async (_col, docId) =>
    docId === PUB_DOC.document_id ? PUB_DETAIL : PRIV_DETAIL,
  );
  vi.mocked(admin.bulkDeleteChromaDocuments).mockResolvedValue({
    action: 'bulk_delete_documents',
    target: '1 document(s)',
    success: true,
    message: 'Deleted 1 vector(s) across 1 document(s).',
    details: { deleted_documents: 1, deleted_vectors: 1 },
  });
  vi.mocked(admin.bulkDownloadChromaDocuments).mockImplementation(async (targets, format = 'json') => ({
    blob: new Blob(['mock-content'], { type: 'application/octet-stream' }),
    filename: `export.${format === 'markdown' ? 'md' : format}`,
    format,
    documentCount: targets.length,
    chunkCount: format === 'original' ? 0 : 6,
    skippedCount: 0,
  }));
  vi.mocked(searchService.queryRetrieval).mockResolvedValue(PUB_SEARCH_RES);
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

  it('opens the in-page chunks explorer for a private document without a modal and navigates back cleanly', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('tab', { name: /private/i }));
    await screen.findByText('private-notes.pdf');
    await user.click(screen.getByRole('button', { name: /^view$/i }));

    expect(await screen.findByText('Secret private chunk content.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(/bob@example\.com/)).toBeInTheDocument();
    expect(screen.getAllByTestId('chroma-chunk-row')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: /back to private documents/i }));
    expect(await screen.findByTestId('chroma-doc-row')).toBeInTheDocument();
    expect(screen.queryByTestId('chroma-chunk-row')).not.toBeInTheDocument();
  });

  it('supports local chunk filtering, copy to clipboard, per-chunk export, and per-chunk delete', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    renderPage();

    await user.click(screen.getByRole('tab', { name: /private/i }));
    await screen.findByText('private-notes.pdf');
    await user.click(screen.getByRole('button', { name: /^view$/i }));
    await screen.findByText('Secret private chunk content.');

    // Filter chunks locally
    await user.type(screen.getByLabelText('Filter chunks'), 'budget');
    expect(screen.getAllByTestId('chroma-chunk-row')).toHaveLength(1);
    expect(screen.getByText('Second quarterly budget summary.')).toBeInTheDocument();

    // Copy chunk text
    await user.click(screen.getByRole('button', { name: 'Copy chunk #1' }));
    expect(writeText).toHaveBeenCalledWith('Second quarterly budget summary.');

    // Per-chunk export (no Original file option; passes chunk_ids)
    await user.click(screen.getByRole('button', { name: 'Download chunk #1' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: /original file/i })).not.toBeInTheDocument();
    await user.click(within(menu).getByRole('menuitem', { name: /^json\b/i }));

    await waitFor(() =>
      expect(admin.bulkDownloadChromaDocuments).toHaveBeenCalledWith(
        [
          {
            collection_name: 'user_u2_private',
            document_id: 'doc-priv-222222',
            chunk_ids: ['c-1'],
          },
        ],
        'json',
      ),
    );

    // Per-chunk delete (passes chunk_ids)
    await user.click(screen.getByRole('button', { name: 'Delete chunk #1' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^delete vectors$/i }));

    await waitFor(() =>
      expect(admin.bulkDeleteChromaDocuments).toHaveBeenCalledWith([
        {
          collection_name: 'user_u2_private',
          document_id: 'doc-priv-222222',
          chunk_ids: ['c-1'],
        },
      ]),
    );
  });

  it('supports scoped chunk search for Public and Private tabs and drilling into a hit document', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('public-handbook.pdf');

    // Switch to Search chunks mode on Public tab
    await user.click(screen.getByRole('button', { name: /search chunks/i }));
    expect(screen.getByText('Searching public chunks')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Search chunks query'), 'onboarding');
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() =>
      expect(searchService.queryRetrieval).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'onboarding',
          top_k: 20,
          mode: 'hybrid',
          include_public: true,
          include_private: false,
        }),
        expect.any(AbortSignal),
      ),
    );

    expect(await screen.findByText('Public onboarding guidelines for engineers.')).toBeInTheDocument();
    expect(screen.getByText('88%')).toBeInTheDocument();
    expect(screen.getByText(/found 1 chunk in 14 ms/i)).toBeInTheDocument();

    // Clicking the hit's document filename drills into the document in-page
    await user.click(screen.getByRole('button', { name: 'public-handbook.pdf' }));
    await waitFor(() =>
      expect(admin.getChromaDocumentDetail).toHaveBeenCalledWith(
        'public_knowledge',
        'doc-pub-111111',
      ),
    );
    expect(await screen.findByRole('button', { name: /back to public documents/i })).toBeInTheDocument();

    // Switching to Private tab resets drill-down and scopes search to private (RLS)
    await user.click(screen.getByRole('tab', { name: /private/i }));
    expect(await screen.findByText('Searching your private chunks (RLS)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^search$/i }));

    await waitFor(() =>
      expect(searchService.queryRetrieval).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'onboarding',
          include_public: false,
          include_private: true,
        }),
        expect.any(AbortSignal),
      ),
    );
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

  it('opens the row download menu and exports CSV, JSON, Markdown, XML, and Original with transparent toast', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('public-handbook.pdf');
    const target = [{ collection_name: 'public_knowledge', document_id: 'doc-pub-111111' }];

    const cases: Array<{ menuText: RegExp; format: 'csv' | 'json' | 'markdown' | 'xml' | 'original'; toastPattern: RegExp }> = [
      { menuText: /^csv/i, format: 'csv', toastPattern: /exported 1 document \(6 chunks\) as csv\./i },
      { menuText: /^json\b/i, format: 'json', toastPattern: /exported 1 document \(6 chunks\) as json\./i },
      { menuText: /^markdown/i, format: 'markdown', toastPattern: /exported 1 document \(6 chunks\) as markdown\./i },
      { menuText: /^xml/i, format: 'xml', toastPattern: /exported 1 document \(6 chunks\) as xml\./i },
      { menuText: /^original file/i, format: 'original', toastPattern: /exported 1 document as original file\./i },
    ];

    for (const c of cases) {
      await user.click(screen.getByRole('button', { name: 'Download public-handbook.pdf' }));
      const menu = await screen.findByRole('menu');
      expect(within(menu).getByText('Structured exports omit raw vector embeddings.')).toBeInTheDocument();

      await user.click(within(menu).getByRole('menuitem', { name: c.menuText }));

      await waitFor(() =>
        expect(admin.bulkDownloadChromaDocuments).toHaveBeenCalledWith(target, c.format),
      );
      expect(await screen.findByText(c.toastPattern)).toBeInTheDocument();
    }
  });

  it('disables Original file with unavailable reason when original_available is false', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('tab', { name: /private/i }));
    await screen.findByText('private-notes.pdf');

    await user.click(screen.getByRole('button', { name: 'Download private-notes.pdf' }));
    const menu = await screen.findByRole('menu');
    const origItem = within(menu).getByRole('menuitem', { name: /original file/i });

    expect(origItem).toBeDisabled();
    expect(origItem).toHaveAttribute('aria-disabled', 'true');
    expect(within(origItem).getByText('Private source file is restricted')).toBeInTheDocument();

    // Selecting a structured format still works
    await user.click(within(menu).getByRole('menuitem', { name: /^csv/i }));
    await waitFor(() =>
      expect(admin.bulkDownloadChromaDocuments).toHaveBeenCalledWith(
        [{ collection_name: 'user_u2_private', document_id: 'doc-priv-222222' }],
        'csv',
      ),
    );
  });

  it('supports bulk download menu with Original files (ZIP) and surfaces skipped count in toast', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.bulkDownloadChromaDocuments).mockResolvedValueOnce({
      blob: new Blob(['zip-bytes'], { type: 'application/zip' }),
      filename: 'chromadb-originals.zip',
      format: 'original',
      documentCount: 1,
      chunkCount: 0,
      skippedCount: 2,
    });

    renderPage();
    await screen.findByText('public-handbook.pdf');
    await user.click(screen.getByLabelText('Select all documents'));

    await user.click(screen.getByRole('button', { name: 'Download selected documents' }));
    const menu = await screen.findByRole('menu');
    const zipItem = within(menu).getByRole('menuitem', { name: /original files \(zip\)/i });
    expect(within(zipItem).getByText('Allowed files + manifest.json')).toBeInTheDocument();

    await user.click(zipItem);

    await waitFor(() =>
      expect(admin.bulkDownloadChromaDocuments).toHaveBeenCalledWith(
        [{ collection_name: 'public_knowledge', document_id: 'doc-pub-111111' }],
        'original',
      ),
    );
    expect(await screen.findByText(/exported 1 document as original file · 2 skipped\./i)).toBeInTheDocument();
  });

  it('closes drill-down download dropdown on Escape without leaving the document view', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('tab', { name: /private/i }));
    await screen.findByText('private-notes.pdf');
    await user.click(screen.getByRole('button', { name: /^view$/i }));

    await screen.findByText('Secret private chunk content.');
    await user.click(screen.getByRole('button', { name: 'Download private-notes.pdf' }));
    expect(await screen.findByRole('menu')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByText('Secret private chunk content.')).toBeInTheDocument();
  });
});
