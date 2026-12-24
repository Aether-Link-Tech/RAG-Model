// Accessible modal dialog: Escape closes, focus trapped inside, focus restored on close.
import { useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from './ui/button';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  tone?: 'default' | 'danger';
  size?: 'md' | 'lg';
  icon?: ReactNode;
  closable?: boolean;
}

export default function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  tone = 'default',
  size = 'md',
  icon,
  closable = true,
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useFocusTrap(dialogRef, open, onClose, closable);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-[var(--backdrop)] p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && closable && onClose()}
    >
      <div
        ref={dialogRef}
        className={`relative flex max-h-[85vh] w-full flex-col overflow-hidden rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-[var(--shadow-float)] outline-none ${
          size === 'lg' ? 'max-w-2xl' : 'max-w-md'
        } ${tone === 'danger' ? 'border-t-2 border-t-destructive' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="mb-3 flex shrink-0 items-start gap-3">
          {icon && (
            <span
              className={`grid size-9 shrink-0 place-items-center rounded-full ${
                tone === 'danger'
                  ? 'bg-destructive/10 text-destructive'
                  : 'bg-muted text-foreground'
              }`}
              aria-hidden="true"
            >
              {icon}
            </span>
          )}
          <h3
            id={titleId}
            className="min-w-0 flex-1 break-words pt-1 text-base font-semibold leading-snug text-foreground [overflow-wrap:anywhere]"
          >
            {title}
          </h3>
          {closable && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
              aria-label="Close"
              onClick={onClose}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden break-words pr-1 text-sm leading-relaxed text-muted-foreground">
          {children}
        </div>
        {footer && (
          <div className="mt-6 flex shrink-0 flex-wrap items-center justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
