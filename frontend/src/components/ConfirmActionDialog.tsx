// Confirmation dialog for risky admin actions (AL-274).
// With `confirmText`, the confirm button stays disabled until that exact text is typed,
// so a destructive action can't be triggered by a stray click.
import { useEffect, useState, type ReactNode } from 'react';
import Modal from './Modal';
import Button from './Button';

interface ConfirmActionDialogProps {
  open: boolean;
  title: string;
  confirmLabel: string;
  busyLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
  tone?: 'default' | 'danger';
  icon?: ReactNode;
  /** Text the admin must type (case-insensitive) before the action is allowed. */
  confirmText?: string;
  busy?: boolean;
  error?: string;
}

export default function ConfirmActionDialog({
  open,
  title,
  confirmLabel,
  busyLabel,
  onConfirm,
  onCancel,
  children,
  tone = 'default',
  icon,
  confirmText,
  busy = false,
  error,
}: ConfirmActionDialogProps) {
  const [typed, setTyped] = useState('');

  // Start empty every time the dialog opens.
  useEffect(() => {
    if (open) setTyped('');
  }, [open]);

  const matches = !confirmText || typed.trim().toLowerCase() === confirmText.trim().toLowerCase();

  return (
    <Modal
      open={open}
      tone={tone}
      title={title}
      icon={icon}
      onClose={() => !busy && onCancel()}
      closable={!busy}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            disabled={!matches}
            loading={busy}
            loadingText={busyLabel}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      {confirmText && (
        <label className="field confirm-field">
          <span>
            Type <strong>{confirmText}</strong> to confirm
          </span>
          <div className="field__control">
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              aria-label="Confirmation text"
            />
          </div>
        </label>
      )}
      {error && (
        <p className="confirm-error" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
