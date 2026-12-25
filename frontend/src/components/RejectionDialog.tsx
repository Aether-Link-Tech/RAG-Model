// FR-068 Malware rejection UX: explains why a file was refused and offers a retry.
import { RotateCcw, ShieldAlert, TriangleAlert } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import type { UploadRejection } from '../utils/uploadErrors';

interface Props {
  rejection: (UploadRejection & { filename: string }) | null;
  onClose: () => void;
  onRetry: () => void;
  onChooseAnother: () => void;
}

export default function RejectionDialog({ rejection, onClose, onRetry, onChooseAnother }: Props) {
  if (!rejection) return null;
  const Icon = rejection.security ? ShieldAlert : TriangleAlert;

  return (
    <Dialog open onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <DialogContent className="border-t-2 border-t-destructive sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3 pe-6">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-destructive/10 text-destructive">
              <Icon className="size-5" aria-hidden="true" />
            </span>
            <div className="min-w-0 space-y-1 text-start">
              <DialogTitle className="text-base font-semibold leading-snug text-foreground">
                {rejection.title}
              </DialogTitle>
              <DialogDescription className="truncate text-xs text-muted-foreground" title={rejection.filename}>
                {rejection.filename}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          <div
            className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-xs leading-relaxed text-[var(--danger)] [overflow-wrap:anywhere]"
            data-testid="rejection-reason"
          >
            <strong className="font-semibold">Reason:</strong> {rejection.reason}
          </div>
          {rejection.security && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {rejection.note ??
                'Files are checked for viruses, disguised file types and hidden extensions before they are stored. Nothing from this file was saved.'}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onChooseAnother}>
            Choose another file
          </Button>
          {rejection.retryable && (
            <Button type="button" variant="brand" onClick={onRetry}>
              <RotateCcw className="size-4" aria-hidden="true" /> Retry upload
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
