"use client"

import * as React from "react"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

export interface PopoverProps {
  triggerLabel?: string
  title?: string
  children: React.ReactNode
  className?: string
}

export function Popover({
  triggerLabel = "Open popover",
  title,
  children,
  className,
}: PopoverProps) {
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onDoc)
    window.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDoc)
      window.removeEventListener("keydown", onKey)
    }
  }, [])

  return (
    <div ref={ref} className={cn("relative inline-block", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-card-foreground transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted max-md:min-h-11"
      >
        {triggerLabel}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={title ?? triggerLabel}
          className="absolute start-0 top-full z-30 mt-2 w-72 rounded-xl border border-border bg-card p-4 text-start text-card-foreground shadow-lg"
        >
          {title && (
            <header className="mb-2 flex items-center justify-between gap-2">
              <p className="text-xs font-semibold">{title}</p>
              <button
                type="button"
                aria-label="Close popover"
                onClick={() => setOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </header>
          )}
          <div className="text-xs text-muted-foreground">{children}</div>
        </div>
      )}
    </div>
  )
}

export default Popover
