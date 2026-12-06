// Confirmation dialog for risky admin actions (AL-274).
// With `confirmText`, the confirm button stays disabled until that text is typed.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

  // Stable onClose: Modal's focus trap resets focus whenever onClose changes, which broke typing.
  const latest = useRef({ onCancel, busy });
  useLayoutEffect(() => {
    latest.current = { onCancel, busy };
  });
  const handleClose = useCallback(() => {
    if (!latest.current.busy) latest.current.onCancel();
  }, []);

  const matches = !confirmText || typed.trim().toLowerCase() === confirmText.trim().toLowerCase();

  return (
    <Modal
      open={open}
      tone={tone}
      title={title}
      icon={icon}
      onClose={handleClose}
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
