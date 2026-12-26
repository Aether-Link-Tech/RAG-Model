import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import WorkspaceSidebar from './WorkspaceSidebar';
import { useChatOrganizer } from '../hooks/useChatOrganizer';
import * as chatService from '../services/chatService';
import type { ConversationSummary, User } from '../types';

vi.mock('../services/chatService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chatService')>();
  return { ...actual, getConversation: vi.fn() };
});

const user: User = {
  id: 'u-row',
  email: 'row@example.com',
  full_name: 'Row User',
  role: 'user',
  created_at: '2026-01-01T00:00:00Z',
  is_deleted: false,
};

const chats: ConversationSummary[] = ['Budget plan', 'Travel rules'].map((title, i) => ({
  id: `chat-${i}`,
  title,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  message_count: 2,
}));

const onDelete = vi.fn();

function Sidebar() {
  const { titles } = useChatOrganizer(user.id);
  return (
    <WorkspaceSidebar
      user={user}
      collections={[]}
      conversations={chats.map((c) => ({ ...c, title: titles[c.id] ?? c.title }))}
      activeConversationId={null}
      quota={null}
      busyDocsCount={0}
      failedDocsCount={0}
      mobileOpen={false}
      onCloseMobile={vi.fn()}
      onNewChat={vi.fn()}
      onSelectConversation={vi.fn()}
      onDeleteConversation={onDelete}
      onOpenAccount={vi.fn()}
      onLogout={vi.fn()}
    />
  );
}

const openMenu = (title: string) => userEvent.click(screen.getByRole('button', { name: `Options for ${title}` }));
const choose = async (name: RegExp) => userEvent.click(await screen.findByRole('menuitem', { name }));

function clearSaved() {
  localStorage.clear();
  // Tell the hooks that storage was cleared.
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
}

describe('chat menu in the sidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(chatService.getConversation).mockRejectedValue(new Error('not needed'));
    render(
      <MemoryRouter initialEntries={['/chat']}>
        <Sidebar />
      </MemoryRouter>,
    );
    clearSaved();
  });
  afterEach(clearSaved);

  it('marks a chat as unread and clears it when the chat is opened', async () => {
    await openMenu('Budget plan');
    await choose(/mark as unread/i);
    expect(await screen.findByRole('img', { name: 'Unread' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Budget plan/ }));
    expect(screen.queryByRole('img', { name: 'Unread' })).not.toBeInTheDocument();
  });

  it('renames a chat', async () => {
    await openMenu('Budget plan');
    await choose(/rename/i);
    const box = await screen.findByRole('textbox', { name: 'Chat name' });
    await userEvent.clear(box);
    await userEvent.type(box, 'Money 2027{enter}');
    expect(await screen.findByRole('button', { name: 'Money 2027' })).toBeInTheDocument();
    expect(screen.queryByText('Budget plan')).not.toBeInTheDocument();
  });

  it('moves a chat to a new section, and removing the section keeps the chat', async () => {
    await openMenu('Travel rules');
    const sub = await screen.findByRole('menuitem', { name: /move to section/i });
    sub.focus();
    await userEvent.keyboard('{ArrowRight}');
    await choose(/new section/i);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Section name' }), 'Work{enter}');

    const group = await screen.findByRole('group', { name: 'Work' });
    expect(within(group).getByText('Travel rules')).toBeInTheDocument();
    expect(within(group).queryByText('Budget plan')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Options for section Work' }));
    await choose(/remove section/i);
    expect(screen.queryByRole('group', { name: 'Work' })).not.toBeInTheDocument();
    expect(screen.getByText('Travel rules')).toBeInTheDocument();
  });

  it('works with the letter keys while the menu is open', async () => {
    await openMenu('Budget plan');
    await screen.findByRole('menu');
    await userEvent.keyboard('p');
    expect(await screen.findByText('Pinned')).toBeInTheDocument();
    await openMenu('Budget plan');
    await screen.findByRole('menu');
    await userEvent.keyboard('{Backspace}');
    expect(onDelete).toHaveBeenCalledWith('chat-0');
  });

  it('shows the files a chat used when the mouse is over it', async () => {
    const source = { marker: 1, document_id: 'd1', document_name: 'Handbook.pdf' };
    vi.mocked(chatService.getConversation).mockResolvedValue({
      ...chats[0],
      messages: [{ sources: [source, { ...source, marker: 2 }] }],
    } as unknown as Awaited<ReturnType<typeof chatService.getConversation>>);
    await userEvent.hover(screen.getByRole('button', { name: 'Budget plan' }));
    await waitFor(() => expect(screen.getAllByText('Handbook.pdf')).toHaveLength(1), { timeout: 2000 });
  });

  it('does not show the details card while a pop-up is open', async () => {
    const popup = document.createElement('div');
    popup.setAttribute('role', 'alertdialog');
    document.body.append(popup);
    try {
      await userEvent.hover(screen.getByRole('button', { name: 'Budget plan' }));
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(screen.queryByText(/2 messages/)).not.toBeInTheDocument();
    } finally {
      popup.remove();
    }
  });
});
