import { useEffect, useRef, useState, type ReactElement } from 'react';
import { HoverCard } from 'radix-ui';
import { FileText } from 'lucide-react';
import { getConversation } from '../services/chatService';
import { relativeTime } from '../utils/format';
import type { ConversationSummary } from '../types';

const MAX_FILES = 3;
// File names already looked up, so a chat is only asked for once until it changes.
const fileCache = new Map<string, string[]>();

interface ChatHoverCardProps {
  chat: ConversationSummary;
  /** Keep the card closed, for example while the chat's menu is open. */
  disabled?: boolean;
  children: ReactElement;
}

/** Card beside a chat in the sidebar: full title, last activity and the files it used. */
export default function ChatHoverCard({ chat, disabled = false, children }: ChatHoverCardProps) {
  const [hovered, setHovered] = useState(false);
  const cacheKey = `${chat.id}:${chat.updated_at}`;
  const [files, setFiles] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const open = hovered && !disabled;
  // Closing a pop-up puts the focus back on the row, which would open the card without the mouse.
  const mouseInside = useRef(false);

  const onOpenChange = (next: boolean) => {
    const popupOpen = document.querySelector('[role="alertdialog"], [role="dialog"]') !== null;
    setHovered(next && mouseInside.current && !popupOpen);
  };

  useEffect(() => {
    if (disabled) setHovered(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    setFailed(false);
    const cached = fileCache.get(cacheKey);
    setFiles(cached ?? null);
    if (cached) return;
    let cancelled = false;
    getConversation(chat.id)
      .then((detail) => {
        const names = [...new Set(detail.messages.flatMap((m) => (m.sources ?? []).map((s) => s.document_name)))];
        fileCache.set(cacheKey, names);
        if (!cancelled) setFiles(names);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, cacheKey, chat.id]);

  const count = chat.message_count;
  return (
    <HoverCard.Root open={open} onOpenChange={onOpenChange} openDelay={350} closeDelay={80}>
      <HoverCard.Trigger
        asChild
        onPointerEnter={() => {
          mouseInside.current = true;
        }}
        onPointerLeave={() => {
          mouseInside.current = false;
        }}
      >
        {children}
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content className="chat-hover" side="right" align="start" sideOffset={14} collisionPadding={10}>
          <p className="chat-hover__title">{chat.title || 'Untitled chat'}</p>
          <p className="chat-hover__meta">
            {relativeTime(chat.updated_at || chat.created_at)}
            {typeof count === 'number' && ` · ${count} ${count === 1 ? 'message' : 'messages'}`}
          </p>
          <div className="chat-hover__files">
            {failed ? (
              <span className="chat-hover__none">Could not load the files</span>
            ) : files === null ? (
              <span className="chat-hover__none">Looking for files…</span>
            ) : files.length === 0 ? (
              <span className="chat-hover__none">No files used yet</span>
            ) : (
              <>
                {files.slice(0, MAX_FILES).map((name) => (
                  <span key={name} className="chat-hover__file">
                    <FileText size={13} aria-hidden="true" />
                    <span>{name}</span>
                  </span>
                ))}
                {files.length > MAX_FILES && (
                  <span className="chat-hover__none">and {files.length - MAX_FILES} more</span>
                )}
              </>
            )}
          </div>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
