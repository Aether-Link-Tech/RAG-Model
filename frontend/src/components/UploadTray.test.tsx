// AL-365 (FR-088): uploads keep going and show their progress on every page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from './Toast';
import { followedStorageKey } from './UploadManager';
import { POLL_INTERVAL_MS } from '../hooks/useUploadQueue';
import { session } from '../services/session';
import * as docs from '../services/documentService';
import type { Document, User } from '../types';

vi.mock('../services/documentService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/documentService')>();
  return {
    ...actual,
    listDocuments: vi.fn(),
    getDocument: vi.fn(),
    uploadCheck: vi.fn(),
    uploadDocument: vi.fn(),
    retryDocument: vi.fn(),
  };
});
vi.mock('../services/chatService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chatService')>();
  return { ...actual, ask: vi.fn(), listConversations: vi.fn(async () => []), getConversation: vi.fn() };
});
vi.mock('../services/collectionService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/collectionService')>();
  return { ...actual, listCollections: vi.fn(async () => []) };
});
vi.mock('../services/authService', () => ({ loginWithGoogle: vi.fn(), logout: vi.fn(async () => session.clear()) }));

const me: User = { id: 'me', email: 'owner@example.com', role: 'user', created_at: '', is_deleted: false };
const doc = (over: Partial<Document>): Document => ({
  id: 'd', filename: 'a.pdf', mime_type: 'application/pdf', file_size: 3, file_hash: 'f'.repeat(64),
  status: 'indexed', visibility: 'private', is_owner: true, user_id: 'me', error_message: null,
  created_at: '', updated_at: null, ...over,
});
const file = (name: string) => new File(['abc'], name, { type: 'application/pdf' });

function renderAt(path: string) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

const tray = () => screen.queryByRole('complementary', { name: 'Uploads' });
const findTray = () => screen.findByRole('complementary', { name: 'Uploads' });

async function uploadOnDocuments(...names: string[]) {
  renderAt('/documents');
  await userEvent.upload(await screen.findByTestId('file-input'), names.map(file));
  await userEvent.click(screen.getByRole('button', { name: /^upload (document|\d+ documents)$/i }));
}

async function goTo(link: 'chat' | 'documents') {
  if (link === 'chat') {
    // The sidebar's New Chat (pages also have a New chat shortcut at the top right).
    const sidebar = screen.getByRole('complementary', { name: 'Workspace navigation' });
    await userEvent.click(within(sidebar).getByRole('button', { name: /new chat/i }));
  }
  else await userEvent.click(screen.getByRole('link', { name: /my documents/i }));
}

beforeEach(() => {
  vi.resetAllMocks();
  session.start('tok', me, 3600);
  vi.mocked(docs.listDocuments).mockResolvedValue([]);
  vi.mocked(docs.uploadCheck).mockImplementation(async (files = []) => ({
    max_files_per_batch: 10, max_file_size: 25 * 1024 * 1024, storage_limit: 1024 ** 3, storage_used: 0,
    storage_left: 1024 ** 3, uploads_left: 20, upload_bytes_left: 2 * 1024 ** 3,
    files: files.map((f) => ({ ...f, ok: true, reason: null })),
  }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('UploadTray: uploads on every page (AL-365)', () => {
  it('keeps uploading when the user changes page, and shows the same state on return', async () => {
    let finish!: (value: Document) => void;
    vi.mocked(docs.uploadDocument).mockImplementationOnce((_f, _v, onProgress) => {
      onProgress?.(40);
      return new Promise<Document>((resolve) => {
        finish = resolve;
      });
    });
    await uploadOnDocuments('a.pdf');
    expect(await screen.findByRole('progressbar', { name: 'Uploading a.pdf' })).toHaveAttribute('aria-valuenow', '40');
    expect(tray()).not.toBeInTheDocument(); // the panel shows the list here

    await goTo('chat');
    await screen.findByRole('textbox', { name: /ask anything/i });
    const corner = tray()!;
    expect(within(corner).getByTestId('upload-tray-summary')).toHaveTextContent('Uploading 1 file…');
    expect(within(corner).getByRole('progressbar', { name: 'Uploading a.pdf' })).toHaveAttribute('aria-valuenow', '40');

    await act(async () => finish(doc({ id: 'd1', status: 'queued' })));
    await waitFor(() => expect(within(tray()!).getByTestId('upload-tray-summary')).toHaveTextContent('Processing 1 file…'));
    expect(within(tray()!).getByTestId('status-badge')).toHaveTextContent('Queued');
    expect(screen.getByText(/a\.pdf is being processed/i)).toBeInTheDocument(); // announced on this page
    expect(sessionStorage.getItem(followedStorageKey('me'))).toBe('d1');

    await goTo('documents');
    const row = await screen.findByTestId('upload-row');
    expect(row).toHaveTextContent('a.pdf');
    expect(within(row).getByTestId('status-badge')).toHaveTextContent('Queued');
    expect(tray()).not.toBeInTheDocument();
    expect(docs.uploadDocument).toHaveBeenCalledTimes(1);
  });

  it('shows ready and failed files with the reason, and closes when finished', async () => {
    vi.mocked(docs.uploadDocument)
      .mockImplementationOnce(async (f) => doc({ id: 'ok', filename: f.name }))
      .mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          isAxiosError: true,
          response: { status: 409, data: { detail: 'You already uploaded this file as b.pdf.' } },
        }),
      );
    await uploadOnDocuments('a.pdf', 'b.pdf');
    await screen.findByText(/1 of 2 files had a problem/i);

    await goTo('chat');
    const corner = await findTray();
    expect(within(corner).getByTestId('upload-tray-summary')).toHaveTextContent('1 of 2 files had a problem');
    const [ready, failed] = within(corner).getAllByTestId('tray-row');
    expect(within(ready).getByTestId('status-badge')).toHaveTextContent('Ready');
    expect(within(failed).getByTestId('tray-row-error')).toHaveTextContent('Already uploaded: You already uploaded this file as b.pdf.');
    expect(within(corner).getByRole('button', { name: /open my documents/i })).toBeInTheDocument();

    await userEvent.click(within(corner).getByRole('button', { name: 'Hide upload list' }));
    expect(within(corner).queryAllByTestId('tray-row')).toHaveLength(0);
    await userEvent.click(within(corner).getByRole('button', { name: 'Close uploads' }));
    expect(tray()).not.toBeInTheDocument();
  });

  it('warns before the tab is closed or refreshed while a file is still being sent', async () => {
    let finish!: (value: Document) => void;
    vi.mocked(docs.uploadDocument).mockImplementationOnce(
      () => new Promise<Document>((resolve) => {
        finish = resolve;
      }),
    );
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await uploadOnDocuments('a.pdf');
    await screen.findByRole('progressbar', { name: 'Uploading a.pdf' });
    expect(leave()).toBe(true);

    await act(async () => finish(doc({ id: 'd1', status: 'queued' })));
    await waitFor(() => expect(leave()).toBe(false)); // stored: processing goes on without the tab
  });

  it('follows documents that were still processing before a page refresh', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    sessionStorage.setItem(followedStorageKey('me'), 'p1,gone');
    vi.mocked(docs.getDocument).mockImplementation(async (id) => {
      if (id === 'gone') throw Object.assign(new Error('x'), { isAxiosError: true, response: { status: 404, data: {} } });
      return doc({ id: 'p1', filename: 'report.pdf', status: vi.mocked(docs.getDocument).mock.calls.length > 2 ? 'indexed' : 'processing' });
    });
    renderAt('/chat');

    const corner = await findTray();
    const rows = within(corner).getAllByTestId('tray-row');
    expect(rows).toHaveLength(1); // the document that is gone is not shown
    expect(rows[0]).toHaveTextContent('report.pdf');
    expect(within(rows[0]).getByTestId('status-badge')).toHaveTextContent('Processing');

    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(within(tray()!).getByTestId('status-badge')).toHaveTextContent('Ready'));
    expect(within(tray()!).getByTestId('upload-tray-summary')).toHaveTextContent('1 file ready');
    expect(sessionStorage.getItem(followedStorageKey('me'))).toBeNull();
  });

  it('does not follow documents of another account', async () => {
    sessionStorage.setItem(followedStorageKey('someone-else'), 'p1');
    renderAt('/chat');
    await screen.findByRole('textbox', { name: /ask anything/i });
    expect(docs.getDocument).not.toHaveBeenCalled();
    expect(tray()).not.toBeInTheDocument();
  });
});
