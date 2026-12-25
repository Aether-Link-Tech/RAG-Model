import * as React from "react"
import { cn } from "@/lib/utils"

export interface HoverCardProps {
  trigger: React.ReactNode
  title: string
  description: string
  meta?: string
  className?: string
}

export function HoverCard({
  trigger,
  title,
  description,
  meta,
  className,
}: HoverCardProps) {
  const [open, setOpen] = React.useState(false)

  return (
    <div
      className={cn("relative inline-block", className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center rounded-md text-xs font-medium text-[var(--brand,var(--primary))] underline decoration-border underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {trigger}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={title}
          className="absolute start-0 top-full z-30 mt-2 w-64 rounded-xl border border-border bg-card p-3.5 text-start text-card-foreground shadow-lg"
        >
          <p className="text-xs font-semibold text-foreground">{title}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
          {meta && (
            <p dir="ltr" className="mt-2 font-mono text-xs text-muted-foreground">
              {meta}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export default HoverCard
