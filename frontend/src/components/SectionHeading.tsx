import { useState } from 'react';
import { DropdownMenu } from 'radix-ui';
import { MoreHorizontal } from 'lucide-react';
import NameDialog from './NameDialog';
import { SECTION_NAME_MAX, useChatOrganizer, type ChatSection } from '../hooks/useChatOrganizer';

/** Title of a chat section with its own small menu: rename or remove the section. */
export default function SectionHeading({ section, userId }: { section: ChatSection; userId: string | null | undefined }) {
  const [renaming, setRenaming] = useState(false);
  const { renameSection, removeSection } = useChatOrganizer(userId);

  return (
    <div className="ws-history__label chat-section">
      <span className="chat-menu__name">{section.name}</span>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <button type="button" className="chat-menu__trigger" aria-label={`Options for section ${section.name}`}>
            <MoreHorizontal size={14} aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="chat-menu"
            align="end"
            sideOffset={6}
            collisionPadding={10}
            onCloseAutoFocus={(event) => {
              if (renaming) event.preventDefault();
            }}
          >
            <DropdownMenu.Item className="chat-menu__item" onSelect={() => setRenaming(true)}>
              Rename section
            </DropdownMenu.Item>
            <DropdownMenu.Item className="chat-menu__item" onSelect={() => removeSection(section.id)}>
              Remove section, keep chats
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <NameDialog
        open={renaming}
        title="Rename section"
        description="The chats inside stay where they are."
        label="Section name"
        initialValue={section.name}
        maxLength={SECTION_NAME_MAX}
        onSave={(name) => renameSection(section.id, name)}
        onClose={() => setRenaming(false)}
      />
    </div>
  );
}
