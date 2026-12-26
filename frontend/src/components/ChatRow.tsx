import { useState } from 'react';
import { Pin } from 'lucide-react';
import ChatHoverCard from './ChatHoverCard';
import ChatMenu from './ChatMenu';
import type { ConversationSummary } from '../types';

interface ChatRowProps {
  chat: ConversationSummary;
  userId: string | null | undefined;
  active: boolean;
  pinned: boolean;
  unread: boolean;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}

/** One chat in the sidebar history, with its hover card and "..." menu. */
export default function ChatRow({ chat, userId, active, pinned, unread, onOpen, onDelete }: ChatRowProps) {
  const [menuBusy, setMenuBusy] = useState(false);
  return (
    <ChatHoverCard chat={chat} disabled={menuBusy}>
      <div
        className={`ws-thread-row${active ? ' ws-thread-row--active' : ''}${unread ? ' ws-thread-row--unread' : ''}${menuBusy ? ' is-menu-open' : ''}`}
      >
        <button type="button" className="ws-thread-row__btn" onClick={() => onOpen(chat.id)}>
          {pinned && <Pin size={11} className="ws-thread-row__pin-mark" aria-hidden="true" />}
          <span className="ws-thread-row__title">{chat.title || 'Untitled chat'}</span>
          {unread && <span className="chat-unread-dot" role="img" aria-label="Unread" />}
        </button>
        <ChatMenu chat={chat} userId={userId} onDelete={onDelete} onBusyChange={setMenuBusy} />
      </div>
    </ChatHoverCard>
  );
}
