import { useEffect, useState, type KeyboardEvent } from 'react';
import { DropdownMenu } from 'radix-ui';
import { Check, ChevronRight, Delete, Eye, EyeOff, FolderInput, MoreHorizontal, Pencil, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import NameDialog from './NameDialog';
import { usePinnedChats } from '../hooks/usePinnedChats';
import { CHAT_NAME_MAX, SECTION_NAME_MAX, useChatOrganizer } from '../hooks/useChatOrganizer';
import type { ConversationSummary } from '../types';

interface ChatMenuProps {
  chat: ConversationSummary;
  userId: string | null | undefined;
  onDelete: (id: string) => void;
  /** True while the menu or one of its pop-ups is open. */
  onBusyChange?: (busy: boolean) => void;
  /** Beside the open chat's name: always visible, with an icon on every option. */
  inTitle?: boolean;
}

/** The "..." button of a chat: pin, unread, rename, move to section and delete. */
export default function ChatMenu({ chat, userId, onDelete, onBusyChange, inTitle = false }: ChatMenuProps) {
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<'rename' | 'section' | null>(null);
  const { pinned, togglePin } = usePinnedChats(userId);
  const { unread, sections, sectionOf, setUnread, renameChat, moveToSection, addSection } = useChatOrganizer(userId);

  const title = chat.title || 'Untitled chat';
  const isPinned = pinned.includes(chat.id);
  const isUnread = unread.includes(chat.id);
  const currentSection = sections.find((s) => s.id === sectionOf[chat.id]) ?? null;

  const busy = open || dialog !== null;
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const pin = () => togglePin(chat.id);
  const toggleUnread = () => setUnread(chat.id, !isUnread);
  const rename = () => setDialog('rename');
  const remove = () => onDelete(chat.id);

  // The letters shown on the right work while the menu is open.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // Keys pressed inside the section list also arrive here: leave those alone.
    if (!event.currentTarget.contains(event.target as Node)) return;
    const shortcuts: Record<string, () => void> = {
      p: pin,
      u: toggleUnread,
      r: rename,
      backspace: remove,
      delete: remove,
    };
    const run = shortcuts[event.key.toLowerCase()];
    if (!run) return;
    event.preventDefault();
    setOpen(false);
    run();
  };

  return (
    <>
      <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenu.Trigger asChild>
          <button type="button" className={`chat-menu__trigger${inTitle ? ' chat-menu__trigger--title' : ''}`} aria-label={`Options for ${title}`}>
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className={`chat-menu${inTitle ? ' chat-menu--icons' : ''}`}
            align={inTitle ? 'start' : 'end'}
            sideOffset={6}
            collisionPadding={10}
            onKeyDown={onKeyDown}
            onCloseAutoFocus={(event) => {
              // A pop-up is opening: let it take the focus.
              if (dialog) event.preventDefault();
            }}
          >
            <DropdownMenu.Item className="chat-menu__item" onSelect={pin}>
              {inTitle && (isPinned ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />)}
              <span>{isPinned ? 'Unpin' : 'Pin'}</span>
              <kbd>P</kbd>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="chat-menu__item" onSelect={toggleUnread}>
              {inTitle && (isUnread ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />)}
              <span>{isUnread ? 'Mark as read' : 'Mark as unread'}</span>
              <kbd>U</kbd>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="chat-menu__item" onSelect={rename}>
              {inTitle && <Pencil size={15} aria-hidden="true" />}
              <span>Rename</span>
              <kbd>R</kbd>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="chat-menu__line" />
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger className="chat-menu__item">
                {inTitle && <FolderInput size={15} aria-hidden="true" />}
                <span>Move to section</span>
                <ChevronRight size={14} aria-hidden="true" />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent className="chat-menu" sideOffset={6} collisionPadding={10}>
                  {sections.map((section) => (
                    <DropdownMenu.Item
                      key={section.id}
                      className="chat-menu__item"
                      onSelect={() => moveToSection(chat.id, section.id)}
                    >
                      <span className="chat-menu__name">{section.name}</span>
                      {currentSection?.id === section.id && <Check size={14} aria-label="Current section" />}
                    </DropdownMenu.Item>
                  ))}
                  {sections.length > 0 && <DropdownMenu.Separator className="chat-menu__line" />}
                  <DropdownMenu.Item className="chat-menu__item" onSelect={() => setDialog('section')}>
                    <span>New section</span>
                    <Plus size={14} aria-hidden="true" />
                  </DropdownMenu.Item>
                  {currentSection && (
                    <DropdownMenu.Item className="chat-menu__item" onSelect={() => moveToSection(chat.id, null)}>
                      <span>Remove from section</span>
                    </DropdownMenu.Item>
                  )}
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
            <DropdownMenu.Separator className="chat-menu__line" />
            <DropdownMenu.Item className="chat-menu__item chat-menu__item--danger" onSelect={remove}>
              {inTitle && <Trash2 size={15} aria-hidden="true" />}
              <span>Delete</span>
              <Delete size={14} aria-hidden="true" />
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <NameDialog
        open={dialog === 'rename'}
        title="Rename chat"
        description="Give this chat a name that is easy to find."
        label="Chat name"
        initialValue={title}
        maxLength={CHAT_NAME_MAX}
        onSave={(name) => renameChat(chat.id, name)}
        onClose={() => setDialog(null)}
      />
      <NameDialog
        open={dialog === 'section'}
        title="New section"
        description="This chat will be moved into the new section."
        label="Section name"
        maxLength={SECTION_NAME_MAX}
        saveLabel="Create"
        onSave={(name) => addSection(name, chat.id)}
        onClose={() => setDialog(null)}
      />
    </>
  );
}
