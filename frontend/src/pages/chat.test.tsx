import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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
    uploadCheck: vi.fn(),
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
      claims: [{ text: 'Leave is 20 days per year', markers: [1], supported: true, score: 0.9, chunk_id: null, reason: null }],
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
});
