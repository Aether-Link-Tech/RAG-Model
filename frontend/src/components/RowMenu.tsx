import type { ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';
import { MoreHorizontal } from 'lucide-react';

export interface RowMenuItem {
  label: string;
  icon: ReactNode;
  danger?: boolean;
  onSelect: () => void;
}

/** The "..." menu at the end of a table row. */
export default function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  if (!items.length) return null;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="doc-card__btn" aria-label={label}>
          <MoreHorizontal size={17} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="chat-menu chat-menu--icons" align="end" sideOffset={6} collisionPadding={10}>
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              className={`chat-menu__item${item.danger ? ' chat-menu__item--danger' : ''}`}
              onSelect={item.onSelect}
            >
              {item.icon}
              <span>{item.label}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
