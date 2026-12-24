import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"

export interface CalendarRange {
  from?: number
  to?: number
}

export interface CalendarEvent {
  day: number
  label: string
}

export type CalendarSize = "sm" | "default"

export interface CalendarProps {
  monthLabel?: string
  daysInMonth?: number
  startOffset?: number
  events?: CalendarEvent[]
  defaultSelected?: number
  onSelectDay?: (day: number) => void
  size?: CalendarSize
  className?: string
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"]

export function Calendar({
  monthLabel = "December 2026",
  daysInMonth = 31,
  startOffset = 2,
  events = [],
  defaultSelected = 18,
  onSelectDay,
  className,
}: CalendarProps) {
  const [selected, setSelected] = React.useState(defaultSelected)
  const [monthShift, setMonthShift] = React.useState(0)

  const dayEvents = events.filter((e) => e.day === selected)

  return (
    <section
      aria-label="Calendar"
      dir="ltr"
      className={cn(
        "w-full max-w-xs rounded-xl border border-border bg-card p-4 text-card-foreground",
        className
      )}
    >
      <header className="flex items-center justify-between gap-2 pb-3">
        <button
          type="button"
          aria-label="Previous month"
          onClick={() => setMonthShift((m) => m - 1)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-foreground max-md:min-h-10 max-md:min-w-10"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>

        <span className="text-xs font-semibold text-foreground">
          {monthShift === 0 ? monthLabel : `${monthLabel} (${monthShift > 0 ? `+${monthShift}` : monthShift}m)`}
        </span>

        <button
          type="button"
          aria-label="Next month"
          onClick={() => setMonthShift((m) => m + 1)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-foreground max-md:min-h-10 max-md:min-w-10"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground">
        {WEEKDAYS.map((wd) => (
          <span key={wd} className="py-1 font-medium">
            {wd}
          </span>
        ))}

        {Array.from({ length: startOffset }, (_, i) => (
          <span key={`empty-${i}`} />
        ))}

        {Array.from({ length: daysInMonth }, (_, i) => {
          const day = i + 1
          const active = day === selected
          const hasEvent = events.some((e) => e.day === day)
          return (
            <button
              key={day}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setSelected(day)
                onSelectDay?.(day)
              }}
              className={cn(
                "relative flex h-8 flex-col items-center justify-center rounded-md font-mono text-xs tabular-nums transition-colors",
                active
                  ? "bg-[var(--brand,var(--primary))] font-semibold text-primary-foreground"
                  : "text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted"
              )}
            >
              <span>{day}</span>
              {hasEvent && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-1 w-1 rounded-full",
                    active ? "bg-primary-foreground" : "bg-[var(--brand,var(--primary))]"
                  )}
                />
              )}
            </button>
          )
        })}
      </div>

      {dayEvents.length > 0 && (
        <div className="mt-3 border-t border-border/80 pt-2.5 text-xs">
          {dayEvents.map((ev) => (
            <p key={ev.label} className="text-muted-foreground">
              <strong className="font-mono text-foreground">{selected}:</strong> {ev.label}
            </p>
          ))}
        </div>
      )}
    </section>
  )
}

export default Calendar
