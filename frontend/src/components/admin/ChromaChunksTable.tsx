import { useMemo, useState } from 'react';
import { Check, Copy, Trash2 } from 'lucide-react';
import ChromaDownloadMenu from '@/components/admin/ChromaDownloadMenu';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/al-edrisy/table';
import type { ChromaExportFormat } from '@/types';

export interface ChromaChunkRow {
  chunk_id: string;
  document_id: string;
  collection_name: string | null;
  filename: string | null;
  chunk_index: number | null;
  content: string;
  metadata: Record<string, unknown>;
  relevance?: number;
  matched_terms?: string[];
  page?: number | null;
  section?: string | null;
}

export interface ChromaChunksTableProps {
  rows: ChromaChunkRow[];
  showDocumentColumn?: boolean;
  selectedChunkIds: Set<string>;
  onToggleSelectAll: (checked: boolean) => void;
  onToggleRow: (chunkId: string, checked: boolean) => void;
  onCopyChunk: (row: ChromaChunkRow) => void;
  copiedChunkId: string | null;
  onExportChunk: (row: ChromaChunkRow, format: ChromaExportFormat) => void;
  onDeleteChunk: (row: ChromaChunkRow) => void;
  onOpenDocument?: (row: ChromaChunkRow) => void;
  downloading?: boolean;
}

const CONTENT_CLAMP_CHARS = 280;
const CONTENT_CLAMP_LINES = 4;

function isLongContent(text: string): boolean {
  if (text.length > CONTENT_CLAMP_CHARS) return true;
  let newlines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      newlines += 1;
      if (newlines >= CONTENT_CLAMP_LINES) return true;
    }
  }
  return false;
}

function formatChunkLabel(row: ChromaChunkRow, index: number): string {
  return row.chunk_index !== null && row.chunk_index !== undefined
    ? `#${row.chunk_index}`
    : `#${index}`;
}

export default function ChromaChunksTable({
  rows,
  showDocumentColumn = false,
  selectedChunkIds,
  onToggleSelectAll,
  onToggleRow,
  onCopyChunk,
  copiedChunkId,
  onExportChunk,
  onDeleteChunk,
  onOpenDocument,
  downloading = false,
}: ChromaChunksTableProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const selectableRows = useMemo(
    () => rows.filter((row) => Boolean(row.collection_name)),
    [rows],
  );
  const allSelectableSelected =
    selectableRows.length > 0 &&
    selectableRows.every((row) => selectedChunkIds.has(row.chunk_id));

  function toggleExpand(chunkId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(chunkId)) next.delete(chunkId);
      else next.add(chunkId);
      return next;
    });
  }

  return (
    <Table className={showDocumentColumn ? 'min-w-[820px] table-fixed' : 'min-w-[680px] table-fixed'}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="w-10 px-3">
            <Checkbox
              checked={allSelectableSelected}
              disabled={selectableRows.length === 0}
              onCheckedChange={(checked) => onToggleSelectAll(Boolean(checked))}
              aria-label="Select all chunks"
            />
          </TableHead>
          <TableHead scope="col" className="w-[150px] px-3">
            Chunk
          </TableHead>
          {showDocumentColumn && (
            <TableHead scope="col" className="w-[210px] px-3">
              Document
            </TableHead>
          )}
          <TableHead scope="col" className="px-3">
            Content
          </TableHead>
          <TableHead scope="col" className="w-[160px] px-3">
            Metadata
          </TableHead>
          <TableHead scope="col" className="w-[128px] px-3 text-end">
            Actions
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row, idx) => {
          const chunkLabel = formatChunkLabel(row, idx);
          const hasCollection = Boolean(row.collection_name);
          const checked = selectedChunkIds.has(row.chunk_id);
          const expanded = expandedIds.has(row.chunk_id);
          const contentText = row.content || '—';
          const longContent = isLongContent(contentText);
          const metaKeys = Object.keys(row.metadata ?? {});
          const isCopied = copiedChunkId === row.chunk_id;
          const canOpenDocument = Boolean(
            onOpenDocument && row.collection_name && row.document_id,
          );

          return (
            <TableRow key={row.chunk_id} data-testid="chroma-chunk-row" className="align-top">
              <TableCell className="px-3 pt-3">
                <Checkbox
                  checked={checked}
                  disabled={!hasCollection}
                  onCheckedChange={(val) => onToggleRow(row.chunk_id, Boolean(val))}
                  aria-label={`Select chunk ${chunkLabel}`}
                />
              </TableCell>

              <TableCell className="min-w-0 px-3 pt-3">
                <div className="text-xs font-semibold text-foreground tabular-nums">
                  {chunkLabel}
                </div>
                <code
                  className="mt-0.5 block truncate text-[11px] text-muted-foreground tabular-nums"
                  title={row.chunk_id}
                >
                  {row.chunk_id}
                </code>
                {(row.page !== null && row.page !== undefined) || row.section ? (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {row.page !== null && row.page !== undefined && (
                      <span className="inline-flex items-center rounded border border-border bg-muted/60 px-1.5 py-px text-[10px] font-medium text-muted-foreground tabular-nums">
                        p. {row.page}
                      </span>
                    )}
                    {row.section && (
                      <span
                        className="inline-flex max-w-full items-center truncate rounded border border-border bg-muted/60 px-1.5 py-px text-[10px] font-medium text-muted-foreground"
                        title={row.section}
                      >
                        {row.section}
                      </span>
                    )}
                  </div>
                ) : null}
              </TableCell>

              {showDocumentColumn && (
                <TableCell className="min-w-0 px-3 pt-3">
                  <div className="min-w-0 space-y-1.5">
                    {canOpenDocument ? (
                      <button
                        type="button"
                        onClick={() => onOpenDocument?.(row)}
                        className="block w-full truncate text-left text-xs font-medium text-foreground underline-offset-2 hover:text-[var(--accent-text)] hover:underline"
                        title={row.filename ?? row.document_id}
                      >
                        {row.filename ?? row.document_id}
                      </button>
                    ) : (
                      <span
                        className="block truncate text-xs font-medium text-foreground"
                        title={row.filename ?? row.document_id}
                      >
                        {row.filename ?? (row.document_id || 'Unknown document')}
                      </span>
                    )}
                    <div className="flex flex-wrap items-center gap-1">
                      {typeof row.relevance === 'number' && Number.isFinite(row.relevance) && (
                        <span className="inline-flex items-center rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-medium text-[var(--accent-text)] tabular-nums">
                          {Math.round(row.relevance * 100)}%
                        </span>
                      )}
                      {row.matched_terms?.slice(0, 3).map((term) => (
                        <span
                          key={term}
                          className="inline-flex max-w-[100px] items-center truncate rounded border border-border bg-muted/50 px-1.5 py-px text-[10px] text-muted-foreground"
                          title={term}
                        >
                          {term}
                        </span>
                      ))}
                    </div>
                  </div>
                </TableCell>
              )}

              <TableCell className="min-w-0 px-3 pt-3 whitespace-normal">
                <p
                  className={
                    expanded || !longContent
                      ? 'whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground'
                      : 'line-clamp-4 whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground'
                  }
                >
                  {expanded || !longContent
                    ? contentText
                    : contentText.length > CONTENT_CLAMP_CHARS
                      ? `${contentText.slice(0, CONTENT_CLAMP_CHARS)}…`
                      : contentText}
                </p>
                {longContent && (
                  <button
                    type="button"
                    onClick={() => toggleExpand(row.chunk_id)}
                    className="mt-1 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
                  >
                    {expanded ? 'Show less' : 'Show more'}
                  </button>
                )}
              </TableCell>

              <TableCell className="min-w-0 px-3 pt-3 whitespace-normal">
                {metaKeys.length > 0 ? (
                  <details className="group">
                    <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground">
                      View JSON ({metaKeys.length} {metaKeys.length === 1 ? 'key' : 'keys'})
                    </summary>
                    <pre className="mt-1.5 max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-2 font-mono text-[10px] leading-snug text-foreground">
                      {JSON.stringify(row.metadata, null, 2)}
                    </pre>
                  </details>
                ) : (
                  <span className="text-xs text-muted-foreground">—</span>
                )}
              </TableCell>

              <TableCell className="px-3 pt-2.5 whitespace-nowrap">
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8"
                    aria-label={`Copy chunk ${chunkLabel}`}
                    title={isCopied ? 'Copied' : 'Copy chunk text'}
                    onClick={() => onCopyChunk(row)}
                  >
                    {isCopied ? (
                      <Check size={13} className="text-[var(--success)]" aria-hidden="true" />
                    ) : (
                      <Copy size={13} aria-hidden="true" />
                    )}
                  </Button>
                  <ChromaDownloadMenu
                    variant="icon"
                    includeOriginal={false}
                    ariaLabel={`Download chunk ${chunkLabel}`}
                    disabled={downloading || !hasCollection}
                    disabledTitle={
                      !hasCollection ? 'Collection unavailable for this chunk' : undefined
                    }
                    onSelectFormat={(format) => onExportChunk(row, format)}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="size-8 border-[var(--danger-border)] bg-transparent text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                    aria-label={`Delete chunk ${chunkLabel}`}
                    disabled={!hasCollection}
                    title={!hasCollection ? 'Collection unavailable for this chunk' : undefined}
                    onClick={() => onDeleteChunk(row)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
