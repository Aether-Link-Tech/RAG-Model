import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import NewChatButton from './NewChatButton';
import AppLayout from '../layouts/AppLayout';
import { ToastProvider } from './Toast';
import { session } from '../services/session';

vi.mock('../services/chatService', () => ({ listConversations: async () => [], deleteConversation: vi.fn() }));
vi.mock('../services/collectionService', () => ({ listCollections: async () => [] }));
vi.mock('../services/documentService', () => ({ uploadCheck: async () => null }));

function renderAt(path: string) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path="/chat" element={<p>Chat page</p>} />
            <Route path="*" element={<p>Other page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe('New chat button in the corner', () => {
  beforeEach(() => {
    session.start(
      'token',
      { id: 'u1', email: 'u1@example.com', role: 'user', created_at: '2026-01-01T00:00:00Z', is_deleted: false },
      3600,
    );
  });
  afterEach(() => session.clear());

  it('opens a new chat from another page and is not shown on the chat page', async () => {
    renderAt('/documents');
    // The exact name: the sidebar has its own "New Chat".
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(await screen.findByText('Chat page')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
  });

  it('is there on an open file and on admin pages too', () => {
    for (const path of ['/documents/d1/view', '/admin/users']) {
      const view = renderAt(path);
      expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument();
      view.unmount();
    }
  });

  it('wears a cap of snow only while snow is on', () => {
    const { container, rerender } = render(<NewChatButton />, { wrapper: MemoryRouter });
    expect(container.querySelector('.ws-newchat-fab__cap')).toBeNull();
    rerender(<NewChatButton snowOn />);
    expect(container.querySelector('.ws-newchat-fab__cap')).not.toBeNull();
  });
});
