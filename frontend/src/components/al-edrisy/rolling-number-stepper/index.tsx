import * as React from "react"
import { Minus, Plus } from "lucide-react"
import { cn } from "@/lib/utils"

export interface RollingNumberStepperProps {
  value?: number
  defaultValue?: number
  min?: number
  max?: number
  step?: number
  label?: React.ReactNode
  onChange?: (value: number) => void
  disabled?: boolean
  compact?: boolean
  className?: string
}

export function RollingNumberStepper({
  value: controlledValue,
  defaultValue = 1,
  min = 0,
  max = 99,
  step = 1,
  label = "Count",
  onChange,
  disabled = false,
  compact = false,
  className,
}: RollingNumberStepperProps) {
  const clamp = React.useCallback(
    (n: number) => Math.min(max, Math.max(min, n)),
    [max, min]
  )
  const [internal, setInternal] = React.useState(() =>
    clamp(controlledValue ?? defaultValue)
  )
  const val = clamp(controlledValue ?? internal)

  const commit = (nextRaw: number) => {
    if (disabled) return
    const next = clamp(nextRaw)
    if (controlledValue === undefined) setInternal(next)
    onChange?.(next)
  }

  return (
    <div
      className={cn(
        "inline-flex items-center justify-between gap-2 rounded-lg border border-border bg-card text-card-foreground",
        compact ? "px-1.5 py-1" : "px-3 py-1.5",
        disabled && "opacity-50",
        className
      )}
    >
      {label !== "" && label !== null && label !== undefined && (
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
      )}

      <div className="inline-flex items-center gap-1" dir="ltr">
        <button
          type="button"
          aria-label="Decrease value"
          disabled={disabled || val <= min}
          onClick={() => commit(val - step)}
          className={cn(
            "inline-flex items-center justify-center rounded-md border border-border bg-background text-foreground transition-colors disabled:opacity-40 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted active:scale-[0.96] max-md:min-h-10 max-md:min-w-10",
            compact ? "h-7 w-7" : "h-8 w-8"
          )}
        >
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span
          aria-live="polite"
          className={cn(
            "text-center font-mono font-semibold tabular-nums text-foreground",
            compact ? "min-w-7 text-xs" : "min-w-9 text-sm"
          )}
        >
          {val}
        </span>

        <button
          type="button"
          aria-label="Increase value"
          disabled={disabled || val >= max}
          onClick={() => commit(val + step)}
          className={cn(
            "inline-flex items-center justify-center rounded-md border border-border bg-background text-foreground transition-colors disabled:opacity-40 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted active:scale-[0.96] max-md:min-h-10 max-md:min-w-10",
            compact ? "h-7 w-7" : "h-8 w-8"
          )}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

export default RollingNumberStepper
