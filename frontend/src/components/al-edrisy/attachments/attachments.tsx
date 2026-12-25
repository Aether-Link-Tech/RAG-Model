import * as React from 'react'
import {
  File as FileIcon,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Globe,
  Paperclip,
  X,
} from 'lucide-react'

import { cn } from '@/lib/utils'

/** High-level media category inferred from an attachment descriptor. */
export type AttachmentMediaCategory =
  | 'image'
  | 'video'
  | 'audio'
  | 'code'
  | 'document'
  | 'source'
  | 'unknown'

/** Layout variant for an `Attachments` container. */
export type AttachmentsVariant = 'inline' | 'grid' | 'list'

/** Serializable attachment data accepted by `Attachment` and helper utilities. */
export interface AttachmentData {
  /** Stable unique identifier. */
  id: string
  /** Optional display filename or title. */
  filename?: string
  /** Optional MIME type (e.g., `image/png`, `application/pdf`). */
  mediaType?: string
  /** Optional preview or source URL. */
  url?: string
  /** Optional human-readable file size or metadata string. */
  size?: string
  /** Kind of attachment (`"file"` or `"source-document"`). */
  type?: 'file' | 'source-document'
}

/**
 * Infer a high-level media category from an attachment's MIME type, filename, or URL.
 */
export function getMediaCategory(data: AttachmentData): AttachmentMediaCategory {
  if (data.type === 'source-document') return 'source'
  const mime = (data.mediaType ?? '').toLowerCase()
  const name = (data.filename ?? data.url ?? '').toLowerCase()

  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|avif)$/.test(name)) {
    return 'image'
  }
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|mkv)$/.test(name)) {
    return 'video'
  }
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac)$/.test(name)) {
    return 'audio'
  }
  if (
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    /\.(ts|tsx|js|jsx|py|rs|go|css|html|sql|yml|yaml|json)$/.test(name)
  ) {
    return 'code'
  }
  if (
    mime.includes('pdf') ||
    mime.startsWith('text/') ||
    /\.(pdf|md|txt|doc|docx|csv|xlsx)$/.test(name)
  ) {
    return 'document'
  }
  return 'unknown'
}

/**
 * Derive a readable label for an attachment item.
 */
export function getAttachmentLabel(data: AttachmentData): string {
  if (data.filename && data.filename.trim().length > 0) return data.filename
  if (data.url) {
    try {
      const parsed = new URL(data.url)
      const tail = parsed.pathname.split('/').filter(Boolean).pop()
      return tail || parsed.hostname
    } catch {
      return data.url
    }
  }
  return data.type === 'source-document' ? 'Source' : 'Attachment'
}

const AttachmentsContext = React.createContext<{ variant: AttachmentsVariant }>({
  variant: 'inline',
})

const AttachmentItemContext = React.createContext<{
  data: AttachmentData
  onRemove?: () => void
} | null>(null)

const HoverCardContext = React.createContext<{
  open: boolean
  setOpen: (open: boolean) => void
} | null>(null)

export interface AttachmentsProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Arrangement mode (`"inline"`, `"grid"`, or `"list"`). */
  variant?: AttachmentsVariant
}

/**
 * Composable container for file and source attachments in prompts or messages.
 */
function Attachments({
  variant = 'inline',
  className,
  children,
  ...props
}: AttachmentsProps) {
  return (
    <AttachmentsContext.Provider value={{ variant }}>
      <div
        data-slot="attachments"
        data-variant={variant}
        className={cn(
          'flex w-full',
          variant === 'inline' && 'flex-wrap items-center gap-2',
          variant === 'grid' && 'grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4',
          variant === 'list' && 'flex-col gap-2',
          className
        )}
        {...props}
      >
        {children}
      </div>
    </AttachmentsContext.Provider>
  )
}

export interface AttachmentProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Attachment descriptor passed down to preview, info, and remove subcomponents. */
  data: AttachmentData
  /** Optional removal handler triggered by `AttachmentRemove`. */
  onRemove?: () => void
}

/**
 * Single attachment item providing context to its preview, info, and remove slots.
 */
function Attachment({ data, onRemove, className, children, ...props }: AttachmentProps) {
  const { variant } = React.useContext(AttachmentsContext)
  return (
    <AttachmentItemContext.Provider value={{ data, onRemove }}>
      <div
        data-slot="attachment"
        data-category={getMediaCategory(data)}
        className={cn(
          'group relative flex border border-border bg-card text-card-foreground transition-colors hover:border-primary/40 motion-reduce:transition-none',
          variant === 'inline' && 'items-center gap-2 rounded-lg py-1.5 pe-2 ps-2',
          variant === 'list' && 'w-full items-center gap-3 rounded-xl p-2.5',
          variant === 'grid' && 'flex-col overflow-hidden rounded-xl p-2',
          className
        )}
        {...props}
      >
        {children}
      </div>
    </AttachmentItemContext.Provider>
  )
}

export interface AttachmentPreviewProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Optional fallback icon override when no image thumbnail is available. */
  fallbackIcon?: React.ReactNode
}

/**
 * Thumbnail preview for images or a semantic category icon for other files.
 */
function AttachmentPreview({ fallbackIcon, className, ...props }: AttachmentPreviewProps) {
  const ctx = React.useContext(AttachmentItemContext)
  const { variant } = React.useContext(AttachmentsContext)
  const category = ctx ? getMediaCategory(ctx.data) : 'unknown'
  const isImageUrl = Boolean(ctx?.data.url && category === 'image')

  const iconMap: Record<AttachmentMediaCategory, React.ReactNode> = {
    image: <FileImage className="h-4 w-4" aria-hidden="true" />,
    video: <FileVideo className="h-4 w-4" aria-hidden="true" />,
    audio: <FileAudio className="h-4 w-4" aria-hidden="true" />,
    code: <FileCode className="h-4 w-4" aria-hidden="true" />,
    document: <FileText className="h-4 w-4" aria-hidden="true" />,
    source: <Globe className="h-4 w-4" aria-hidden="true" />,
    unknown: <FileIcon className="h-4 w-4" aria-hidden="true" />,
  }

  return (
    <div
      data-slot="attachment-preview"
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground',
        variant === 'grid' ? 'aspect-square w-full' : 'h-8 w-8',
        className
      )}
      {...props}
    >
      {isImageUrl && ctx?.data.url ? (
        <img
          src={ctx.data.url}
          alt={getAttachmentLabel(ctx.data)}
          className="h-full w-full object-cover"
        />
      ) : (
        (fallbackIcon ?? iconMap[category])
      )}
    </div>
  )
}

export interface AttachmentInfoProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Whether to show the MIME type or file size underneath the label. */
  showMediaType?: boolean
}

/**
 * Displays the attachment label with optional media type / file size metadata.
 */
function AttachmentInfo({ showMediaType = false, className, ...props }: AttachmentInfoProps) {
  const ctx = React.useContext(AttachmentItemContext)
  if (!ctx) return null
  const label = getAttachmentLabel(ctx.data)
  const meta = ctx.data.size ?? ctx.data.mediaType

  return (
    <div
      data-slot="attachment-info"
      className={cn('min-w-0 flex-1 space-y-0.5 text-start', className)}
      {...props}
    >
      <p className="truncate text-xs font-medium text-foreground">{label}</p>
      {showMediaType && meta && (
        <p dir="ltr" className="truncate text-[11px] tabular-nums text-muted-foreground">
          {meta}
        </p>
      )}
    </div>
  )
}

export interface AttachmentRemoveProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible label for the remove button. */
  label?: string
}

/**
 * Dismiss button wired to the parent `Attachment` item's `onRemove` handler.
 */
function AttachmentRemove({
  label = 'Remove attachment',
  onClick,
  className,
  ...props
}: AttachmentRemoveProps) {
  const ctx = React.useContext(AttachmentItemContext)
  const { variant } = React.useContext(AttachmentsContext)

  return (
    <button
      type="button"
      data-slot="attachment-remove"
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation()
        onClick?.(event)
        ctx?.onRemove?.()
      }}
      className={cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none',
        variant === 'grid' && 'absolute end-1.5 top-1.5 border border-border bg-background/90 backdrop-blur-sm',
        className
      )}
      {...props}
    >
      <X className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  )
}

export interface AttachmentHoverCardProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Controlled open state. */
  open?: boolean
  /** Callback when hover/focus visibility changes. */
  onOpenChange?: (open: boolean) => void
}

/**
 * Lightweight hover/focus card wrapper for previewing attachment metadata.
 */
function AttachmentHoverCard({
  open: controlledOpen,
  onOpenChange,
  className,
  children,
  ...props
}: AttachmentHoverCardProps) {
  const [internalOpen, setInternalOpen] = React.useState(false)
  const open = controlledOpen ?? internalOpen

  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  return (
    <HoverCardContext.Provider value={{ open, setOpen }}>
      <div
        data-slot="attachment-hover-card"
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className={cn('relative inline-flex', className)}
        {...props}
      >
        {children}
      </div>
    </HoverCardContext.Provider>
  )
}

export interface AttachmentHoverCardTriggerProps extends React.HTMLAttributes<HTMLDivElement> {}

/** Trigger region that reveals `AttachmentHoverCardContent` on hover or focus. */
function AttachmentHoverCardTrigger({
  className,
  children,
  ...props
}: AttachmentHoverCardTriggerProps) {
  return (
    <div data-slot="attachment-hover-card-trigger" className={cn('inline-flex', className)} {...props}>
      {children}
    </div>
  )
}

export interface AttachmentHoverCardContentProps extends React.HTMLAttributes<HTMLDivElement> {}

/** Floating popover panel shown when `AttachmentHoverCard` is open. */
function AttachmentHoverCardContent({
  className,
  children,
  ...props
}: AttachmentHoverCardContentProps) {
  const ctx = React.useContext(HoverCardContext)
  if (!ctx?.open) return null

  return (
    <div
      data-slot="attachment-hover-card-content"
      role="tooltip"
      className={cn(
        'absolute bottom-full start-0 z-30 mb-2 w-60 rounded-xl border border-border bg-card p-3 text-xs text-card-foreground shadow-lg',
        className
      )}
      {...props}
    >
      {children}
    </div>
  )
}

export interface AttachmentEmptyProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Message displayed when there are no attachments. */
  label?: string
}

/** Empty state placeholder rendered when no files are attached. */
function AttachmentEmpty({
  label = 'No attachments yet',
  className,
  children,
  ...props
}: AttachmentEmptyProps) {
  return (
    <div
      data-slot="attachment-empty"
      className={cn(
        'flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-5 text-xs text-muted-foreground',
        className
      )}
      {...props}
    >
      <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{children ?? label}</span>
    </div>
  )
}

export {
  Attachment,
  AttachmentEmpty,
  AttachmentHoverCard,
  AttachmentHoverCardContent,
  AttachmentHoverCardTrigger,
  AttachmentInfo,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
}
