import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, FileArchive, FileCode2, FileSpreadsheet, FileText } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ChromaExportFormat } from '@/types';

export interface ChromaExportFormatOption {
  id: ChromaExportFormat;
  label: string;
  bulkLabel?: string;
  extension: string;
  bulkExtension?: string;
  description: string;
  bulkDescription?: string;
  group: 'original' | 'structured';
}

export const CHROMA_EXPORT_FORMATS: readonly ChromaExportFormatOption[] = [
  {
    id: 'original',
    label: 'Original file',
    bulkLabel: 'Original files (ZIP)',
    extension: '',
    bulkExtension: '.zip',
    description: 'Stored source file',
    bulkDescription: 'Allowed files + manifest.json',
    group: 'original',
  },
  {
    id: 'csv',
    label: 'CSV',
    extension: '.csv',
    description: 'One row per chunk',
    group: 'structured',
  },
  {
    id: 'json',
    label: 'JSON',
    extension: '.json',
    description: 'Structured with metadata',
    group: 'structured',
  },
  {
    id: 'jsonl',
    label: 'JSONL',
    extension: '.jsonl',
    description: 'Newline-delimited',
    group: 'structured',
  },
  {
    id: 'markdown',
    label: 'Markdown',
    extension: '.md',
    description: 'Readable document',
    group: 'structured',
  },
  {
    id: 'xml',
    label: 'XML',
    extension: '.xml',
    description: 'Structured XML',
    group: 'structured',
  },
] as const;

export function getChromaExportFormatOption(format: ChromaExportFormat): ChromaExportFormatOption {
  return (
    CHROMA_EXPORT_FORMATS.find((item) => item.id === format) ??
    CHROMA_EXPORT_FORMATS.find((item) => item.id === 'json')!
  );
}

export function getChromaExportExtension(format: ChromaExportFormat, isBulk = false): string {
  const opt = getChromaExportFormatOption(format);
  if (isBulk && opt.bulkExtension) return opt.bulkExtension;
  return opt.extension || '.bin';
}

function formatIcon(format: ChromaExportFormat, isBulk: boolean) {
  if (format === 'original') {
    return isBulk ? (
      <FileArchive className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    ) : (
      <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    );
  }
  if (format === 'csv') {
    return <FileSpreadsheet className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
  if (format === 'markdown') {
    return <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
  return <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

export interface ChromaDownloadMenuProps {
  onSelectFormat: (format: ChromaExportFormat) => void;
  disabled?: boolean;
  disabledTitle?: string;
  variant?: 'icon' | 'button' | 'bulk';
  isBulk?: boolean;
  includeOriginal?: boolean;
  originalAvailable?: boolean;
  originalUnavailableReason?: string | null;
  ariaLabel: string;
  label?: string;
  align?: 'start' | 'end';
}

const MENU_WIDTH = 256;
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 6;

export default function ChromaDownloadMenu({
  onSelectFormat,
  disabled = false,
  disabledTitle,
  variant = 'icon',
  isBulk = false,
  includeOriginal = true,
  originalAvailable,
  originalUnavailableReason,
  ariaLabel,
  label,
  align = 'end',
}: ChromaDownloadMenuProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = menuRef.current?.offsetWidth || MENU_WIDTH;
    const menuHeight = menuRef.current?.offsetHeight || 310;

    let left = align === 'start' ? rect.left : rect.right - menuWidth;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - menuWidth - VIEWPORT_MARGIN);
    left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);

    const spaceBelow = window.innerHeight - rect.bottom - TRIGGER_GAP - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - TRIGGER_GAP - VIEWPORT_MARGIN;
    const top =
      spaceBelow < menuHeight && spaceAbove > spaceBelow
        ? Math.max(VIEWPORT_MARGIN, rect.top - TRIGGER_GAP - menuHeight)
        : Math.min(
            Math.max(VIEWPORT_MARGIN, rect.bottom + TRIGGER_GAP),
            Math.max(VIEWPORT_MARGIN, window.innerHeight - menuHeight - VIEWPORT_MARGIN),
          );

    setCoords({ top, left });
  }, [align]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    const handleReposition = () => updatePosition();

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const handleSelect = (format: ChromaExportFormat) => {
    setOpen(false);
    onSelectFormat(format);
  };

  const originalOptions = CHROMA_EXPORT_FORMATS.filter((item) => item.group === 'original');
  const structuredOptions = CHROMA_EXPORT_FORMATS.filter((item) => item.group === 'structured');

  const renderOption = (option: ChromaExportFormatOption) => {
    const isOriginal = option.id === 'original';
    const itemDisabled = isOriginal && !isBulk && originalAvailable === false;
    const itemLabel = isBulk && option.bulkLabel ? option.bulkLabel : option.label;
    const itemBadge = isBulk && option.bulkExtension ? option.bulkExtension : option.extension;
    const itemDescription = itemDisabled
      ? originalUnavailableReason || 'Original file unavailable'
      : isBulk && option.bulkDescription
        ? option.bulkDescription
        : option.description;

    return (
      <button
        key={option.id}
        type="button"
        role="menuitem"
        disabled={itemDisabled}
        aria-disabled={itemDisabled || undefined}
        onClick={() => {
          if (!itemDisabled) handleSelect(option.id);
        }}
        className={cn(
          'flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
          itemDisabled
            ? 'cursor-not-allowed opacity-55'
            : 'hover:bg-muted focus-visible:bg-muted focus-visible:outline-none',
        )}
      >
        <span className="mt-0.5">{formatIcon(option.id, isBulk)}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-foreground">{itemLabel}</span>
            {itemBadge && (
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                {itemBadge}
              </span>
            )}
          </span>
          <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
            {itemDescription}
          </span>
        </span>
      </button>
    );
  };

  const triggerButton =
    variant === 'icon' ? (
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="icon"
        className="size-8"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? disabledTitle : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Download size={13} aria-hidden="true" />
      </Button>
    ) : variant === 'bulk' ? (
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        className="h-8 text-xs"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? disabledTitle : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Download size={13} aria-hidden="true" />
        <span>{label ?? 'Download selected'}</span>
        <ChevronDown
          size={13}
          className={cn('transition-transform duration-150', open && 'rotate-180')}
          aria-hidden="true"
        />
      </Button>
    ) : (
      <Button
        ref={triggerRef}
        type="button"
        variant="outline"
        size="sm"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={disabled ? disabledTitle : undefined}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Download size={14} aria-hidden="true" />
        <span>{label ?? 'Download'}</span>
        <ChevronDown
          size={13}
          className={cn('transition-transform duration-150', open && 'rotate-180')}
          aria-hidden="true"
        />
      </Button>
    );

  return (
    <>
      {triggerButton}
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              top: coords?.top ?? 0,
              left: coords?.left ?? 0,
              width: MENU_WIDTH,
            }}
            className="z-[70] overflow-hidden rounded-xl border border-border bg-card p-1.5 text-card-foreground shadow-[var(--shadow-float)]"
          >
            {includeOriginal && (
              <>
                <div className="space-y-0.5">{originalOptions.map(renderOption)}</div>
                <div className="my-1.5 h-px bg-border" role="separator" />
              </>
            )}
            <div className="space-y-0.5">{structuredOptions.map(renderOption)}</div>
            <div className="mt-1.5 border-t border-border px-2.5 pt-2 pb-1 text-[11px] leading-snug text-muted-foreground">
              Structured exports omit raw vector embeddings.
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
