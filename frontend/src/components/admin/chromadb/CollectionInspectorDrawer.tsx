import { AlertTriangle, Database, Globe, Lock, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import { CopyButton } from './CopyButton';
import type { ChromaCollectionDetail, ChromaCollectionSummary } from '@/types';

interface CollectionInspectorDrawerProps {
  target: ChromaCollectionSummary | null;
  detail: ChromaCollectionDetail | null;
  loading: boolean;
  error: string;
  onClose: () => void;
  onRetry: (name: string) => void;
}

export function CollectionInspectorDrawer({
  target,
  detail,
  loading,
  error,
  onClose,
  onRetry,
}: CollectionInspectorDrawerProps) {
  const open = Boolean(target);

  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()} direction="right">
      <DrawerContent className="ml-auto flex h-full w-full max-w-xl flex-col rounded-none border-l border-border bg-card text-foreground shadow-2xl">
        <DrawerHeader className="border-b border-border px-6 py-4 text-left">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                {target?.kind === 'public' ? (
                  <Globe className="size-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
                ) : target?.kind === 'private' ? (
                  <Lock className="size-4 shrink-0 text-[var(--accent-text)]" aria-hidden="true" />
                ) : (
                  <Database className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
                <DrawerTitle className="truncate font-mono text-base font-semibold">
                  {target?.name ?? 'Collection'}
                </DrawerTitle>
                {target && <CopyButton value={target.name} label="collection name" />}
              </div>
              <DrawerDescription className="mt-1 text-xs text-muted-foreground">
                Inspect collection metadata, ownership stamp, and sample indexed chunks.
              </DrawerDescription>
            </div>
          </div>
        </DrawerHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {loading && (
            <div className="space-y-4">
              <ContentSkeleton className="h-20 w-full rounded-lg" />
              <ContentSkeleton className="h-44 w-full rounded-lg" />
            </div>
          )}

          {!loading && error && target && (
            <div className="flex flex-col items-start gap-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-4 text-sm text-[var(--danger)]">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                <span>{error}</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => onRetry(target.name)}>
                <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
                Retry
              </Button>
            </div>
          )}

          {!loading && !error && detail && (
            <div className="space-y-6">
              {/* Summary strip */}
              <div className="grid grid-cols-3 divide-x divide-border rounded-xl border border-border bg-muted/20">
                <div className="px-4 py-3">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Kind
                  </div>
                  <div className="mt-1 text-sm font-semibold capitalize text-foreground">
                    {detail.kind}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Vectors
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-foreground">
                    {detail.vector_count.toLocaleString()}
                  </div>
                </div>
                <div className="px-4 py-3">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Status
                  </div>
                  <div className="mt-1 text-sm font-semibold text-foreground">
                    {detail.is_expected ? 'Expected' : 'Unexpected'}
                  </div>
                </div>
              </div>

              {/* Owner */}
              {detail.owner_user_id && (
                <section className="space-y-1.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Owner ID
                  </h3>
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                    <code className="truncate font-mono text-xs text-foreground">{detail.owner_user_id}</code>
                    <CopyButton value={detail.owner_user_id} label="owner ID" />
                  </div>
                </section>
              )}

              {/* Collection metadata */}
              <section className="space-y-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Collection Metadata
                </h3>
                <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground">
                  {JSON.stringify(detail.metadata ?? {}, null, 2)}
                </pre>
              </section>

              {/* Sample chunks */}
              <section className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Sample Chunks
                  </h3>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {detail.sample_chunks.length} shown
                  </span>
                </div>
                {detail.text_redacted && (
                  <p className="rounded-lg border border-[var(--warn-border)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--warn)]">
                    Chunk text is redacted for private collections to protect user privacy.
                  </p>
                )}
                {detail.sample_chunks.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">
                    No sample chunks returned for this collection.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {detail.sample_chunks.map((sample) => (
                      <div
                        key={sample.chunk_id}
                        className="rounded-lg border border-border bg-muted/15 p-3 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
                          <code className="truncate font-mono text-[11px] font-medium text-muted-foreground">
                            {sample.chunk_id}
                          </code>
                          <CopyButton value={sample.chunk_id} label="chunk ID" className="size-6" />
                        </div>
                        {sample.document_id && (
                          <div className="mt-2 text-[11px] text-muted-foreground">
                            Document:{' '}
                            <code className="font-mono text-foreground">{sample.document_id}</code>
                          </div>
                        )}
                        {!detail.text_redacted && sample.preview && (
                          <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground/90">
                            {sample.preview}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>

        <DrawerFooter className="border-t border-border px-6 py-3">
          <DrawerClose asChild>
            <Button variant="outline" size="sm" onClick={onClose}>
              Close
            </Button>
          </DrawerClose>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
