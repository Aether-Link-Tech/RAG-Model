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

interface DeleteChatDialogProps {
  /** Title of the chat to delete; null keeps the dialog closed. */
  title: string | null;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** Asks "Do you really want to delete this chat?" before a chat is removed. */
export default function DeleteChatDialog({ title, deleting, onCancel, onConfirm }: DeleteChatDialogProps) {
  return (
    <AlertDialog open={title !== null} onOpenChange={(nextOpen) => !nextOpen && !deleting && onCancel()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2 text-base font-semibold [overflow-wrap:anywhere]">
            <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>Delete this chat?</span>
          </AlertDialogTitle>
          <AlertDialogDescription className="[overflow-wrap:anywhere]">
            {title ? (
              <>
                <span className="font-medium text-foreground">“{title}”</span> and all its messages will be
                deleted. This cannot be undone.
              </>
            ) : (
              'This chat and all its messages will be deleted. This cannot be undone.'
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleting} onClick={onCancel}>
            Cancel
          </AlertDialogCancel>
          <Button type="button" variant="destructive" disabled={deleting} onClick={onConfirm} className="gap-1.5">
            <Trash2 className="size-3.5" aria-hidden="true" />
            {deleting ? 'Deleting…' : 'Delete chat'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
