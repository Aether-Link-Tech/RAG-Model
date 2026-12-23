"use client";

import {
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  Music,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type AIAttachmentKind = "document" | "image" | "code" | "sheet" | "audio";

export interface AIAttachmentProps {
  /** File name displayed inside the card. */
  name: string;
  /** Formatted file size string, e.g. `248 KB`. */
  size?: string;
  /** Logical category controlling the icon. */
  kind?: AIAttachmentKind;
  /** Optional upload progress percentage between 0 and 100. */
  progress?: number;
  /** Optional error text if upload or parsing failed. */
  error?: string;
  /** Callback fired when clicking the attachment body to preview it. */
  onPreview?: () => void;
  /** Callback fired when clicking the remove button. */
  onRemove?: () => void;
  /** Optional additional class names. */
  className?: string;
}

const KIND_ICON: Record<AIAttachmentKind, typeof FileText> = {
  document: FileText,
  image: FileImage,
  code: FileCode2,
  sheet: FileSpreadsheet,
  audio: Music,
};

/**
 * Compact, accessible file attachment card for AI prompts and replies,
 * supporting type icons, upload progress, error states, and removal.
 */
export function AIAttachment({
  name,
  size,
  kind = "document",
  progress,
  error,
  onPreview,
  onRemove,
  className,
}: AIAttachmentProps) {
  const Icon = KIND_ICON[kind];
  const isUploading = progress !== undefined && progress >= 0 && progress < 100;

  return (
    <div
      className={cn(
        "group relative flex w-full max-w-xs items-center gap-2.5 rounded-xl border bg-card p-2.5 text-foreground transition-colors",
        error
          ? "border-[var(--danger,var(--destructive))]/45"
          : "border-border hover:border-border/90",
        className,
      )}
    >
      <button
        type="button"
        onClick={onPreview}
        disabled={!onPreview}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
      >
        <div
          className={cn(
            "flex size-9 shrink-0 items-center justify-center rounded-lg border",
            error
              ? "border-[var(--danger,var(--destructive))]/30 bg-[var(--danger,var(--destructive))]/10 text-[var(--danger,var(--destructive))]"
              : "border-border/70 bg-muted/40 text-muted-foreground",
          )}
        >
          <Icon className="size-4" />
        </div>

        <div className="min-w-0 flex-1">
          <p dir="ltr" className="truncate text-start font-mono text-xs font-medium">
            {name}
          </p>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
            {error ? (
              <span className="truncate text-[var(--danger,var(--destructive))]">
                {error}
              </span>
            ) : (
              <>
                {size && (
                  <span dir="ltr" className="font-mono tabular-nums">
                    {size}
                  </span>
                )}
                {isUploading && (
                  <span dir="ltr" className="font-mono tabular-nums text-primary">
                    {progress}%
                  </span>
                )}
              </>
            )}
          </div>
          {isUploading && (
            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
                style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
              />
            </div>
          )}
        </div>
      </button>

      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

export default AIAttachment;
