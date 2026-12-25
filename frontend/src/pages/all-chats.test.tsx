import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AllChatsPage from './all-chats';
import { session } from '../services/session';
import { splitPinned } from '../hooks/usePinnedChats';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import type { ConversationSummary } from '../types';

const chats: ConversationSummary[] = [
  { id: 'c1', title: 'Budget questions', created_at: '2026-12-20T10:00:00Z', updated_at: '2026-12-24T10:00:00Z', message_count: 4 },
  { id: 'c2', title: 'Contract summary', created_at: '2026-12-19T10:00:00Z', updated_at: '2026-12-23T10:00:00Z', message_count: 1 },
  { id: 'c3', title: 'Holiday plan', created_at: '2026-12-18T10:00:00Z', updated_at: '2026-12-22T10:00:00Z', message_count: 2 },
];

function renderPage(context: Partial<WorkspaceContextValue>) {
  const value = {
    refreshSidebar: vi.fn().mockResolvedValue(undefined),
    openMobileSidebar: vi.fn(),
    toggleSidebar: vi.fn(),
    sidebarCollapsed: false,
    quota: null,
    setDocHealth: vi.fn(),
    conversations: chats,
    requestDeleteConversation: vi.fn(),
    ...context,
  } as WorkspaceContextValue;
  render(
    <MemoryRouter initialEntries={['/chats']}>
      <Routes>
        <Route element={<Outlet context={value} />}>
          <Route path="/chats" element={<AllChatsPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  return value;
}

describe('All chats page', () => {
  beforeEach(() => {
    localStorage.clear();
    session.start('token', {
      id: 'u1',
      email: 'u1@example.com',
      role: 'user',
      created_at: '2026-01-01T00:00:00Z',
      is_deleted: false,
    }, 3600);
  });

  afterEach(() => {
    session.clear();
    localStorage.clear();
  });

  it('lists every chat and finds chats by search', () => {
    renderPage({});
    expect(screen.getByText('3 chats')).toBeInTheDocument();
    expect(screen.getByText('Budget questions')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: /search your chats/i }), { target: { value: 'contract' } });
    expect(screen.getByText('Contract summary')).toBeInTheDocument();
    expect(screen.queryByText('Budget questions')).toBeNull();
    expect(screen.getByText(/1 chat matches/i)).toBeInTheDocument();
  });

  it('asks before deleting instead of deleting straight away', async () => {
    const ctx = renderPage({});
    await userEvent.click(screen.getByRole('button', { name: 'Options for Holiday plan' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(ctx.requestDeleteConversation).toHaveBeenCalledWith('c3');
  });

  it('moves a pinned chat to the Pinned section', async () => {
    renderPage({});
    await userEvent.click(screen.getByRole('button', { name: 'Options for Holiday plan' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Pin/ }));
    const pinnedSection = screen.getByRole('region', { name: 'Pinned chats' });
    expect(within(pinnedSection).getByText('Holiday plan')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Options for Holiday plan' }));
    expect(await screen.findByRole('menuitem', { name: /^Unpin/ })).toBeInTheDocument();
  });
});

describe('splitPinned', () => {
  it('keeps pin order first and leaves the rest in place', () => {
    const { pinnedItems, others } = splitPinned(chats, ['c3', 'missing', 'c1']);
    expect(pinnedItems.map((c) => c.id)).toEqual(['c3', 'c1']);
    expect(others.map((c) => c.id)).toEqual(['c2']);
  });
});
