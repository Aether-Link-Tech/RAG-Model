"use client"

import * as React from "react"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

export interface BottomSheetProps {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  triggerLabel?: string
  title?: string
  description?: string
  children?: React.ReactNode
  className?: string
}

export function BottomSheet({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  triggerLabel = "Open bottom sheet",
  title = "Deployment Filters",
  description = "Drag or tap outside to dismiss.",
  children,
  className,
}: BottomSheetProps) {
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen)
  const isOpen = controlledOpen ?? internalOpen

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange]
  )

  React.useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [isOpen, setOpen])

  return (
    <div className={cn("inline-flex", className)}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg border border-border bg-card px-4 py-2 text-xs font-medium text-card-foreground transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted max-md:min-h-11"
      >
        {triggerLabel}
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-50 flex items-end justify-center bg-background/70 backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-t-2xl border border-b-0 border-border bg-card p-5 text-card-foreground shadow-2xl"
          >
            <div aria-hidden="true" className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-muted" />
            <header className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">{title}</h3>
                {description && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
                )}
              </div>
              <button
                type="button"
                aria-label="Close bottom sheet"
                onClick={() => setOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-foreground max-md:min-h-11 max-md:min-w-11"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </header>

            <div className="mt-4 max-h-72 overflow-y-auto text-xs text-muted-foreground">
              {children ?? (
                <p>
                  Bottom sheet content scrolls independently while keeping the backdrop locked.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default BottomSheet
