import { AlertTriangle, Trash2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import type { ChromaCollectionSummary } from '@/types';

interface DeleteCollectionDialogProps {
  target: ChromaCollectionSummary | null;
  deleting: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteCollectionDialog({
  target,
  deleting,
  error,
  onCancel,
  onConfirm,
}: DeleteCollectionDialogProps) {
  return (
    <AlertDialog open={Boolean(target)} onOpenChange={(next) => !next && !deleting && onCancel()}>
      <AlertDialogContent className="border-border bg-card text-foreground">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-base font-semibold">
            <AlertTriangle className="size-4 text-[var(--danger)]" aria-hidden="true" />
            Delete ChromaDB collection?
          </AlertDialogTitle>
          <AlertDialogDescription className="space-y-2 text-sm text-muted-foreground">
            <span className="block">
              This will permanently remove{' '}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                {target?.name}
              </code>{' '}
              and all{' '}
              <strong className="font-semibold tabular-nums text-foreground">
                {target?.vector_count.toLocaleString() ?? 0}
              </strong>{' '}
              indexed vectors. This action cannot be undone.
            </span>
            <span className="block text-xs">
              PostgreSQL document records and files on disk are not deleted.
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>

        {error && (
          <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger)]">
            {error}
          </div>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting} onClick={onCancel}>
            Cancel
          </AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={deleting}
            onClick={onConfirm}
            className="gap-1.5"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            {deleting ? 'Deleting…' : 'Delete collection'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
