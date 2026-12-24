// All chats (/chats): every past conversation, with search, pins and delete.
// Uses the chat list the sidebar already loads; no backend change.
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { MessageSquare, PanelLeft, Pin, PinOff, Plus, Search, Trash2, X } from 'lucide-react';
import { GlassToolbar } from '../components/glass';
import ThemeToggle from '../components/ThemeToggle';
import { Button } from '@/components/ui/button';
import { useSession } from '../hooks/useSession';
import { splitPinned, usePinnedChats } from '../hooks/usePinnedChats';
import { relativeTime } from '../utils/format';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import type { ConversationSummary } from '../types';

export default function AllChatsPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const navigate = useNavigate();
  const { user } = useSession();
  const { pinned, togglePin } = usePinnedChats(user?.id);
  const [query, setQuery] = useState('');
  const conversations = useMemo(() => outlet?.conversations ?? [], [outlet?.conversations]);

  // Make sure the list is fresh when the page opens.
  useEffect(() => {
    void outlet?.refreshSidebar();
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const q = query.trim().toLowerCase();
  const filtered = q ? conversations.filter((c) => (c.title || '').toLowerCase().includes(q)) : conversations;
  const { pinnedItems, others } = splitPinned(filtered, pinned);

  const openChat = (id: string) => navigate(`/chat?c=${id}`);

  const renderRow = (c: ConversationSummary, isPinned: boolean) => {
    const title = c.title || 'Untitled chat';
    return (
      <li key={c.id} className="ws-allchats__row">
        <button type="button" className="ws-allchats__open" onClick={() => openChat(c.id)} title={title}>
          <span className="ws-allchats__icon" aria-hidden="true">
            {isPinned ? <Pin size={14} /> : <MessageSquare size={14} />}
          </span>
          <span className="ws-allchats__text">
            <span className="ws-allchats__title">{title}</span>
            <span className="ws-allchats__meta">
              {c.updated_at ? `Last message ${relativeTime(c.updated_at)}` : 'No messages yet'}
              {typeof c.message_count === 'number' &&
                ` · ${c.message_count} ${c.message_count === 1 ? 'message' : 'messages'}`}
            </span>
          </span>
        </button>
        <div className="ws-allchats__actions">
          <button
            type="button"
            className="ws-allchats__action"
            aria-label={isPinned ? `Unpin ${title}` : `Pin ${title}`}
            title={isPinned ? 'Unpin' : 'Pin to top'}
            onClick={() => togglePin(c.id)}
          >
            {isPinned ? <PinOff size={15} /> : <Pin size={15} />}
          </button>
          <button
            type="button"
            className="ws-allchats__action ws-allchats__action--danger"
            aria-label={`Delete ${title}`}
            title="Delete"
            onClick={() => outlet?.requestDeleteConversation?.(c.id)}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </li>
    );
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <GlassToolbar
        className="top-0 rounded-none border-x-0 border-t-0 bg-card/95 px-4 shadow-none sm:px-6 lg:px-8"
        left={
          <>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8 rounded-lg"
              aria-label="Toggle sidebar"
              onClick={() => outlet?.toggleSidebar()}
            >
              <PanelLeft className="size-4" aria-hidden="true" />
            </Button>
            <div className="flex min-w-0 items-center gap-2.5">
              <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">All chats</h1>
              <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                {conversations.length} {conversations.length === 1 ? 'chat' : 'chats'}
              </span>
            </div>
          </>
        }
        right={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg"
              onClick={() => navigate(`/chat?new=${Date.now()}`)}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>New chat</span>
            </Button>
            <ThemeToggle />
          </>
        }
      />

      <div className="ws-allchats">
        <label className="ws-allchats__search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search your chats"
            aria-label="Search your chats"
            autoFocus
          />
          {query && (
            <button type="button" className="ws-allchats__clear" aria-label="Clear search" onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
        </label>

        {q && (
          <p className="ws-allchats__hint" aria-live="polite">
            {filtered.length} {filtered.length === 1 ? 'chat matches' : 'chats match'} “{query.trim()}”
          </p>
        )}

        {conversations.length === 0 ? (
          <div className="ws-allchats__empty">
            <MessageSquare size={22} aria-hidden="true" />
            <p>No chats yet. Start a new chat to ask about your documents.</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="ws-allchats__empty">
            <Search size={22} aria-hidden="true" />
            <p>No chats match your search.</p>
          </div>
        ) : (
          <>
            {pinnedItems.length > 0 && (
              <section aria-label="Pinned chats">
                <h2 className="ws-allchats__heading">Pinned</h2>
                <ul className="ws-allchats__list">{pinnedItems.map((c) => renderRow(c, true))}</ul>
              </section>
            )}
            {others.length > 0 && (
              <section aria-label={pinnedItems.length > 0 ? 'Other chats' : 'Chats'}>
                {pinnedItems.length > 0 && <h2 className="ws-allchats__heading">All other chats</h2>}
                <ul className="ws-allchats__list">{others.map((c) => renderRow(c, false))}</ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
