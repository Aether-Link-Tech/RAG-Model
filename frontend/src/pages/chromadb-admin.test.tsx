import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import type {
  ChromaCollectionDetail,
  ChromaCollectionSummary,
  ChromaIntegrityReport,
  ChromaStatus,
  User,
} from '../types';

vi.mock('../services/adminService', () => ({
  fetchUserHealth: vi.fn(),
  fetchAuditLog: vi.fn(),
  setShowcase: vi.fn(),
  wipeUser: vi.fn(),
  unquarantineUser: vi.fn(),
  getChromaStatus: vi.fn(),
  reconnectChroma: vi.fn(),
  getChromaCollections: vi.fn(),
  getChromaCollectionDetail: vi.fn(),
  deleteChromaCollection: vi.fn(),
  getChromaIntegrity: vi.fn(),
}));
vi.mock('../services/documentService', () => ({
  listDocuments: vi.fn(async () => []),
  uploadCheck: vi.fn(async () => null),
}));

import * as admin from '../services/adminService';

const adminUser: User = { id: 'a', email: 'admin@example.com', role: 'admin', created_at: '', is_deleted: false };
const member: User = { id: 'm', email: 'member@example.com', role: 'user', created_at: '', is_deleted: false };

const STATUS: ChromaStatus = {
  status: 'connected',
  host: 'chromadb',
  port: 8000,
  latency_ms: 14.2,
  heartbeat: 1700000000,
  version: '0.5.20',
  public_collection: 'public_documents',
  private_collection_template: 'user_{user_id}_docs',
  embedding_model: 'text-embedding-3-small',
  embedding_model_version: 'v1',
  embedding_dim: 1536,
  embedding_batch_size: 64,
  collection_count: 3,
  total_vectors: 420,
  public_vectors: 300,
  private_vectors: 100,
  unknown_collections: 1,
  error: null,
  checked_at: '2026-12-19T12:00:00Z',
};

const COLLECTIONS: ChromaCollectionSummary[] = [
  {
    name: 'public_documents',
    kind: 'public',
    owner_user_id: null,
    vector_count: 300,
    metadata: { scope: 'public' },
    is_expected: true,
  },
  {
    name: 'user_u1_docs',
    kind: 'private',
    owner_user_id: 'u1',
    vector_count: 100,
    metadata: { scope: 'private' },
    is_expected: true,
  },
  {
    name: 'orphan_legacy',
    kind: 'unknown',
    owner_user_id: null,
    vector_count: 20,
    metadata: {},
    is_expected: false,
  },
];

function renderAt(path = '/admin/chromadb') {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(admin.getChromaStatus).mockResolvedValue({ ...STATUS });
  vi.mocked(admin.reconnectChroma).mockResolvedValue({ ...STATUS });
  vi.mocked(admin.getChromaCollections).mockResolvedValue({ items: [...COLLECTIONS], total: COLLECTIONS.length });
  vi.mocked(admin.getChromaIntegrity).mockResolvedValue({
    available: false,
    generated_at: null,
    source: null,
    issues_count: 0,
    critical_count: 0,
    summary: null,
    issues: [],
  });
  session.start('tok', adminUser, 3600);
});

describe('access control', () => {
  it('redirects non-admins and hides the ChromaDB nav link', async () => {
    session.start('tok', member, 3600);
    renderAt();
    expect(await screen.findByRole('heading', { name: /ask your knowledge base/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /chromadb/i })).not.toBeInTheDocument();
    expect(admin.getChromaStatus).not.toHaveBeenCalled();
  });

  it('shows the ChromaDB nav link to admins', async () => {
    renderAt();
    expect(await screen.findByRole('link', { name: /chromadb/i })).toBeInTheDocument();
  });
});

describe('header and telemetry strip', () => {
  it('renders connected status, latency, and unified vector telemetry strip', async () => {
    renderAt();
    expect(await screen.findByTestId('chroma-status-badge')).toHaveTextContent('Connected');
    expect(screen.getByText('14.2 ms')).toBeInTheDocument();
    expect(screen.getByText('420')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /vector split: 71% public, 29% private/i })).toBeInTheDocument();
  });

  it('shows unreachable status and reconnects on button click', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.getChromaStatus).mockResolvedValueOnce({ ...STATUS, status: 'not_reachable', error: 'Connection refused' });
    renderAt();
    expect(await screen.findByTestId('chroma-status-badge')).toHaveTextContent('Unreachable');

    await user.click(screen.getByRole('button', { name: /reconnect/i }));
    await waitFor(() => expect(admin.reconnectChroma).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('chroma-status-badge')).toHaveTextContent('Connected');
  });

  it('shows status fetch error banner when API fails', async () => {
    vi.mocked(admin.getChromaStatus).mockRejectedValueOnce(new Error('Boom'));
    renderAt();
    expect(await screen.findByRole('alert')).toHaveTextContent(/boom/i);
  });
});

describe('collections tab', () => {
  it('renders DataTable rows and WCAG-contrast filter buttons', async () => {
    const user = userEvent.setup();
    renderAt();
    expect(await screen.findByText('public_documents')).toBeInTheDocument();
    expect(screen.getByText('user_u1_docs')).toBeInTheDocument();

    const allBtn = screen.getByRole('button', { name: /^all$/i });
    expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    expect(allBtn.className).toContain('bg-brand');
    expect(allBtn.className).toContain('text-brand-foreground');

    await user.click(screen.getByRole('button', { name: /^private$/i }));
    await waitFor(() =>
      expect(admin.getChromaCollections).toHaveBeenCalledWith(expect.objectContaining({ kind: 'private' })),
    );
  });

  it('opens slide-over Drawer with redaction notice for private collections', async () => {
    const user = userEvent.setup();
    const detail: ChromaCollectionDetail = {
      ...COLLECTIONS[1],
      text_redacted: true,
      sample_chunks: [
        {
          chunk_id: 'c-1',
          document_id: 'doc-1',
          filename: 'secret.pdf',
          chunk_index: 0,
          visibility: 'private',
          user_id: 'u1',
          preview: 'SHOULD NOT SHOW',
        },
      ],
    };
    vi.mocked(admin.getChromaCollectionDetail).mockResolvedValueOnce(detail);

    renderAt();
    await screen.findByText('user_u1_docs');
    const inspectButtons = screen.getAllByRole('button', { name: /inspect/i });
    await user.click(inspectButtons[1]);

    expect(await screen.findByText(/chunk text is redacted/i)).toBeInTheDocument();
    expect(screen.queryByText('SHOULD NOT SHOW')).not.toBeInTheDocument();
  });

  it('opens AlertDialog and deletes a non-public collection', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.deleteChromaCollection).mockResolvedValueOnce({
      action: 'delete',
      target: 'user_u1_docs',
      success: true,
      message: 'Deleted user_u1_docs',
      details: {},
    });

    renderAt();
    await screen.findByText('user_u1_docs');
    const deleteButtons = screen.getAllByRole('button', { name: /delete/i });
    await user.click(deleteButtons[1]);

    expect(await screen.findByRole('heading', { name: /delete chromadb collection/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /delete collection/i }));
    await waitFor(() => expect(admin.deleteChromaCollection).toHaveBeenCalledWith('user_u1_docs'));
  });
});

describe('configuration, integrity, and OCR tabs', () => {
  it('renders Configuration details from status', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByTestId('chroma-status-badge');

    await user.click(screen.getByRole('tab', { name: /configuration/i }));
    expect(await screen.findByText('text-embedding-3-small')).toBeInTheDocument();
    expect(screen.getByText('chromadb:8000')).toBeInTheDocument();
  });

  it('renders honest empty Integrity state with docker command', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByTestId('chroma-status-badge');

    await user.click(screen.getByRole('tab', { name: /integrity/i }));
    expect(await screen.findByText(/no integrity report available/i)).toBeInTheDocument();
    expect(screen.getByText(/docker compose --profile ops up -d integrity-check/i)).toBeInTheDocument();
  });

  it('renders Integrity report findings when available', async () => {
    const user = userEvent.setup();
    const report: ChromaIntegrityReport = {
      available: true,
      generated_at: '2026-12-19T12:00:00Z',
      source: 'file',
      issues_count: 1,
      critical_count: 1,
      summary: { documents_checked: 5, collections_checked: 2, chunks_checked: 20 },
      issues: [{ severity: 'critical', kind: 'owner_mismatch', detail: 'Bad owner', collection: 'user_u1_docs' }],
    };
    vi.mocked(admin.getChromaIntegrity).mockResolvedValueOnce(report);

    renderAt();
    await screen.findByTestId('chroma-status-badge');
    await user.click(screen.getByRole('tab', { name: /integrity/i }));
    expect(await screen.findByText(/critical isolation issues detected/i)).toBeInTheDocument();
    expect(screen.getByText('owner_mismatch')).toBeInTheDocument();
  });

  it('renders OCR Outcomes tab with honest unavailable notice', async () => {
    const user = userEvent.setup();
    renderAt();
    await screen.findByTestId('chroma-status-badge');

    await user.click(screen.getByRole('tab', { name: /ocr outcomes/i }));
    expect(await screen.findByTestId('ocr-metrics-unavailable')).toBeInTheDocument();
  });
});
