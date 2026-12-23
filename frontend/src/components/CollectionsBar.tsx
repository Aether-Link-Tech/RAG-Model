// Collections bar on the documents page (FR-012 / AL-148): pick, create, rename, delete.
// Collections are private folders for your own documents. Deleting one moves its
// documents to "Uncategorized"; nothing is deleted.
import { useState, type FormEvent } from 'react';
import { Check, Folder, FolderOpen, Inbox, Layers, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { useToast } from './Toast';
import { createCollection, deleteCollection, renameCollection } from '../services/collectionService';
import { getErrorMessage } from '../services/api';
import { cn } from '@/lib/utils';
import type { Collection } from '../types';

/** 'all' = every document, 'none' = my uncategorized documents, otherwise a collection id. */
export type CollectionFilter = 'all' | 'none' | string;

interface Props {
  collections: Collection[];
  active: CollectionFilter;
  uncategorizedCount: number;
  totalCount?: number;
  onSelect: (filter: CollectionFilter) => void;
  onChanged: () => void;
}

export default function CollectionsBar({
  collections,
  active,
  uncategorizedCount,
  totalCount,
  onSelect,
  onChanged,
}: Props) {
  const toast = useToast();
  const [mode, setMode] = useState<null | 'create' | 'rename'>(null);
  const [name, setName] = useState('');
  const [validationError, setValidationError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const activeCollection = collections.find((c) => c.id === active) ?? null;

  function open(nextMode: 'create' | 'rename') {
    setMode(nextMode);
    setValidationError('');
    setName(nextMode === 'rename' ? activeCollection?.name ?? '' : '');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setValidationError('Enter a collection name.');
      return;
    }
    const duplicate = collections.some(
      (c) => c.name.toLowerCase() === trimmed.toLowerCase() && (mode === 'create' || c.id !== activeCollection?.id),
    );
    if (duplicate) {
      setValidationError('A collection with this name already exists.');
      return;
    }

    setValidationError('');
    setBusy(true);
    try {
      if (mode === 'create') {
        const created = await createCollection(trimmed);
        toast.success('Collection created', created.name);
        onSelect(created.id);
      } else if (activeCollection) {
        await renameCollection(activeCollection.id, trimmed);
        toast.success('Collection renamed', trimmed);
      }
      setMode(null);
      onChanged();
    } catch (err) {
      toast.error('Could not save collection', getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!activeCollection) return;
    setBusy(true);
    try {
      await deleteCollection(activeCollection.id);
      toast.success('Collection deleted', 'Its documents moved to Uncategorized.');
      setConfirmDelete(false);
      onSelect('all');
      onChanged();
    } catch (err) {
      toast.error('Could not delete collection', getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const chip = (id: CollectionFilter, label: string, Icon: typeof Folder, count?: number) => {
    const isActive = active === id;
    return (
      <button
        key={id}
        type="button"
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium',
          'transition-[transform,background-color,color,border-color] duration-150 ease-[var(--ease-out)] active:scale-[0.97]',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
          isActive
            ? 'border-brand bg-brand text-brand-foreground shadow-xs'
            : 'border-border bg-card text-foreground hover:border-border-strong hover:bg-accent',
        )}
        aria-pressed={isActive}
        onClick={() => onSelect(id)}
        data-testid={`collection-${id}`}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="max-w-[160px] truncate">{label}</span>
        {count !== undefined && (
          <small
            className={cn(
              'rounded-full px-1.5 py-0.5 font-mono text-[11px] font-semibold leading-none tabular-nums',
              isActive
                ? 'bg-white/20 text-brand-foreground'
                : 'bg-muted text-muted-foreground',
            )}
          >
            {count}
          </small>
        )}
      </button>
    );
  };

  return (
    <div
      className="flex flex-col gap-2 border-b border-border pb-3.5"
      role="region"
      aria-label="Collections"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {chip('all', 'All documents', Layers, totalCount)}
          {chip('none', 'Uncategorized', Inbox, uncategorizedCount)}
          {collections.map((c) => chip(c.id, c.name, active === c.id ? FolderOpen : Folder, c.document_count))}

          {mode ? (
            <form
              className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-card p-1 shadow-xs"
              onSubmit={submit}
            >
              <Input
                autoFocus
                aria-label={mode === 'create' ? 'New collection name' : 'Collection name'}
                aria-invalid={Boolean(validationError)}
                placeholder="Collection name"
                maxLength={100}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (validationError) setValidationError('');
                }}
                onKeyDown={(e) => e.key === 'Escape' && setMode(null)}
                className="h-7 w-40 rounded-full border-border bg-background px-2.5 text-xs"
              />
              <Button
                type="submit"
                variant="brand"
                size="icon"
                className="size-7 rounded-full"
                aria-label="Save collection"
                disabled={busy || !name.trim()}
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Check className="size-3.5" aria-hidden="true" />
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="Cancel"
                onClick={() => setMode(null)}
                disabled={busy}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </form>
          ) : (
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-dashed border-border-strong bg-transparent px-3 py-1.5 text-xs font-medium text-muted-foreground transition-[transform,background-color,color,border-color] duration-150 ease-[var(--ease-out)] hover:border-brand/60 hover:bg-accent hover:text-foreground active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => open('create')}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>New collection</span>
            </button>
          )}
        </div>

        {activeCollection && !mode && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 rounded-full text-muted-foreground hover:text-foreground"
              aria-label="Rename collection"
              title="Rename collection"
              onClick={() => open('rename')}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 rounded-full text-destructive hover:bg-destructive/10 hover:text-destructive"
              aria-label="Delete collection"
              title="Delete collection"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>

      {mode && validationError && (
        <p className="text-xs font-medium text-destructive" role="alert">
          {validationError}
        </p>
      )}

      {activeCollection && (
        <Dialog open={confirmDelete} onOpenChange={(nextOpen) => !busy && setConfirmDelete(nextOpen)}>
          <DialogContent showCloseButton={!busy} className="sm:max-w-md">
            <DialogHeader>
              <div className="flex items-center gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-destructive/10 text-destructive">
                  <Trash2 className="size-5" aria-hidden="true" />
                </span>
                <DialogTitle>{`Delete “${activeCollection.name}”?`}</DialogTitle>
              </div>
              <DialogDescription className="pt-1">
                The {activeCollection.document_count} document{activeCollection.document_count === 1 ? '' : 's'} in it
                move to Uncategorized. No documents are deleted.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirmDelete(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" onClick={remove} disabled={busy}>
                {busy ? 'Deleting…' : 'Delete collection'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
