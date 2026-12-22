import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import * as chatService from '../services/chatService';
import * as docService from '../services/documentService';
import * as colService from '../services/collectionService';
import type { ChatAnswer, Document, User } from '../types';

vi.mock('../services/chatService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chatService')>();
  return {
    ...actual,
    ask: vi.fn(),
    listConversations: vi.fn(),
    getConversation: vi.fn(),
    deleteConversation: vi.fn(),
  };
});

vi.mock('../services/documentService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/documentService')>();
  return {
    ...actual,
    listDocuments: vi.fn(),
    getDocument: vi.fn(),
    fetchDocumentContent: vi.fn(),
    uploadCheck: vi.fn(),
    uploadDocument: vi.fn(),
  };
});

vi.mock('../services/collectionService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/collectionService')>();
  return {
    ...actual,
    listCollections: vi.fn(),
  };
});

const user: User = {
  id: 'u1',
  email: 'user@example.com',
  full_name: 'Test User',
  role: 'user',
  created_at: '2026-01-01T00:00:00Z',
  is_deleted: false,
};

const indexedDoc: Document = {
  id: 'd1',
  filename: 'Handbook.pdf',
  mime_type: 'application/pdf',
  file_size: 1024,
  file_hash: 'a'.repeat(64),
  status: 'indexed',
  visibility: 'private',
  is_owner: true,
  user_id: 'u1',
  error_message: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: null,
};

function renderAt(path = '/chat') {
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
  session.start('tok', user, 3600);
  vi.mocked(docService.listDocuments).mockResolvedValue([indexedDoc]);
  vi.mocked(docService.uploadCheck).mockResolvedValue({
    max_files_per_batch: 10,
    max_file_size: 25 * 1024 * 1024,
    storage_limit: 1024 * 1024 * 1024,
    storage_used: 1024,
    storage_left: 1024 * 1024 * 1024 - 1024,
    uploads_left: 20,
    upload_bytes_left: 2 * 1024 * 1024 * 1024,
    files: [],
  });
  vi.mocked(colService.listCollections).mockResolvedValue([]);
  vi.mocked(chatService.listConversations).mockResolvedValue([]);
});

describe('redesigned chat workspace', () => {
  it('renders sidebar with storage quota and hides unsupported Team section', async () => {
    renderAt('/chat');
    expect(await screen.findByText('Storage Limit')).toBeInTheDocument();
    expect(screen.getByText(/20 uploads left/)).toBeInTheDocument();
    expect(screen.queryByText(/invite/i)).not.toBeInTheDocument();
  });

  it('shows starter prompts from real indexed documents and streams an answer with citations', async () => {
    const answer: ChatAnswer = {
      conversation_id: 'c1',
      message_id: 'm1',
      answer: 'Leave is 20 days per year [1].',
      sources: [
        {
          marker: 1,
          document_id: 'd1',
          document_name: 'Handbook.pdf',
          page: 2,
          section: null,
          source_type: 'text',
          text: 'Full-time staff receive 20 days of paid leave.',
          score: 0.91,
          highlight: '20 days of paid leave',
        },
      ],
      insufficient: false,
      uncertain: false,
      claims: [{ text: 'Leave is 20 days per year', markers: [1], supported: true, score: 0.9, reason: null }],
      removed_claims: 0,
      injection_detected: false,
      uncertain_reason: null,
      comparison: null,
    };

    vi.mocked(chatService.ask).mockImplementation(async (_req, opts) => {
      opts?.onToken?.('Leave is 20 days ');
      return answer;
    });

    renderAt('/chat');
    const promptBtn = await screen.findByRole('button', { name: /Summarize Handbook\.pdf/i });
    await userEvent.click(promptBtn);

    expect(await screen.findByText(/Leave is 20 days per year/)).toBeInTheDocument();
    expect(screen.getByText('1 of 1')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();

    // Open EvidenceInspector via citation chip
    await userEvent.click(screen.getByRole('button', { name: '1' }));
    expect(await screen.findByText(/Full-time staff receive/)).toBeInTheDocument();
  });

  it('respects Private Docs and Public Knowledge scope toggles', async () => {
    vi.mocked(chatService.ask).mockResolvedValue({
      conversation_id: 'c2',
      message_id: 'm2',
      answer: 'Answer from private docs.',
      sources: [],
      insufficient: false,
      uncertain: false,
      claims: [],
      removed_claims: 0,
      injection_detected: false,
      uncertain_reason: null,
      comparison: null,
    });

    renderAt('/chat');
    await userEvent.click(await screen.findByRole('button', { name: /Public Knowledge/i }));
    const input = screen.getByLabelText(/Ask anything about your documents/i);
    await userEvent.type(input, 'What is our policy?{enter}');

    await waitFor(() => {
      expect(chatService.ask).toHaveBeenCalledWith(
        expect.objectContaining({
          question: 'What is our policy?',
          include_private: true,
          include_public: false,
        }),
        expect.any(Object),
      );
    });
  });

  it('shows errors when ask fails', async () => {
    vi.mocked(chatService.ask).mockRejectedValue(new chatService.ChatError('Backend unavailable'));
    renderAt('/chat');
    const input = await screen.findByLabelText(/Ask anything about your documents/i);
    await userEvent.type(input, 'Hello?{enter}');
    expect(await screen.findByText('Backend unavailable')).toBeInTheDocument();
  });

  it('loads a saved conversation from Chat History', async () => {
    vi.mocked(chatService.listConversations).mockResolvedValue([
      {
        id: 'conv-1',
        title: 'Saved Thread',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        message_count: 2,
      },
    ]);
    vi.mocked(chatService.getConversation).mockResolvedValue({
      id: 'conv-1',
      title: 'Saved Thread',
      message_count: 2,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      messages: [
        {
          id: 'u-msg',
          conversation_id: 'conv-1',
          role: 'user',
          content: 'Saved question',
          sources: [],
          insufficient: false,
          uncertain: false,
          claims: [],
          removed_claims: 0,
          injection_detected: false,
          uncertain_reason: null,
          comparison: null,
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'a-msg',
          conversation_id: 'conv-1',
          role: 'assistant',
          content: 'Saved answer',
          sources: [],
          insufficient: false,
          uncertain: false,
          claims: [],
          removed_claims: 0,
          injection_detected: false,
          uncertain_reason: null,
          comparison: null,
          created_at: '2026-01-01T00:00:01Z',
        },
      ],
    });

    renderAt('/chat');
    await userEvent.click(await screen.findByRole('button', { name: 'Saved Thread' }));
    expect(await screen.findByText('Saved question')).toBeInTheDocument();
    expect(screen.getByText('Saved answer')).toBeInTheDocument();
  });

  it('shows Open document (p. 2) for owned PDF citations and keeps non-owner public citations passage-only', async () => {
    const publicDoc: Document = {
      ...indexedDoc,
      id: 'd-public',
      filename: 'SharedPolicy.pdf',
      visibility: 'public',
      is_owner: false,
      user_id: null,
    };
    vi.mocked(docService.listDocuments).mockResolvedValue([indexedDoc, publicDoc]);
    vi.mocked(chatService.ask).mockResolvedValue({
      conversation_id: 'c-cite',
      message_id: 'm-cite',
      answer: 'Owned detail [1] and public detail [2].',
      sources: [
        {
          marker: 1,
          document_id: 'd1',
          document_name: 'Handbook.pdf',
          page: 2,
          section: 'Leave',
          source_type: 'text',
          text: 'Owned passage text.',
          score: 0.92,
          highlight: 'Owned passage text.',
        },
        {
          marker: 2,
          document_id: 'd-public',
          document_name: 'SharedPolicy.pdf',
          page: 5,
          section: 'Rules',
          source_type: 'text',
          text: 'Public passage text.',
          score: 0.88,
          highlight: 'Public passage text.',
        },
      ],
      insufficient: false,
      uncertain: false,
      uncertain_reason: null,
      claims: [],
      removed_claims: 0,
      injection_detected: false,
      comparison: null,
    });

    renderAt('/chat');
    await userEvent.type(screen.getByPlaceholderText(/ask anything/i), 'Check policies{enter}');
    expect(await screen.findByText(/Owned detail/)).toBeInTheDocument();

    // Non-owner public citation [2]: passage-only, no Open document button
    await userEvent.click(screen.getByRole('button', { name: '2' }));
    expect(screen.getByRole('dialog', { name: /sharedpolicy\.pdf/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /open document/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /close evidence/i }));

    // Owner PDF citation [1]: shows Open document (p. 2)
    await userEvent.click(screen.getByRole('button', { name: '1' }));
    expect(screen.getByRole('dialog', { name: /handbook\.pdf/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open document \(p\. 2\)/i })).toBeInTheDocument();
  });

  it('keeps the upload window open while one of several files has a problem (AL-359)', async () => {
    vi.mocked(docService.uploadDocument)
      .mockResolvedValueOnce({ ...indexedDoc, id: 'n1', filename: 'a.pdf' })
      .mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          isAxiosError: true,
          response: { status: 409, data: { detail: 'A private document with this content hash already exists in your workspace.' } },
        }),
      );
    renderAt('/chat');
    await userEvent.click(await screen.findByRole('button', { name: 'Upload document' }));
    const dialog = await screen.findByRole('dialog', { name: /upload documents/i });
    await userEvent.upload(within(dialog).getByTestId('file-input'), [
      new File(['a'], 'a.pdf', { type: 'application/pdf' }),
      new File(['b'], 'b.pdf', { type: 'application/pdf' }),
    ]);
    await userEvent.click(within(dialog).getByRole('button', { name: /upload 2 documents/i }));

    expect(await within(dialog).findByTestId('upload-row-error')).toHaveTextContent(/already uploaded/i);
    expect(docService.uploadDocument).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog', { name: /upload documents/i })).toBeInTheDocument();
  });

  it('closes the upload window once every file was uploaded (AL-359)', async () => {
    vi.mocked(docService.uploadDocument)
      .mockResolvedValueOnce({ ...indexedDoc, id: 'n1', filename: 'a.pdf' })
      .mockResolvedValueOnce({ ...indexedDoc, id: 'n2', filename: 'b.pdf' });
    renderAt('/chat');
    await userEvent.click(await screen.findByRole('button', { name: 'Upload document' }));
    const dialog = await screen.findByRole('dialog', { name: /upload documents/i });
    await userEvent.upload(within(dialog).getByTestId('file-input'), [
      new File(['a'], 'a.pdf', { type: 'application/pdf' }),
      new File(['b'], 'b.pdf', { type: 'application/pdf' }),
    ]);
    await userEvent.click(within(dialog).getByRole('button', { name: /upload 2 documents/i }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /upload documents/i })).not.toBeInTheDocument());
    expect(docService.uploadDocument).toHaveBeenCalledTimes(2);
  });
});
