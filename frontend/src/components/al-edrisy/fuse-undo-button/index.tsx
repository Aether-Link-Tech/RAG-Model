import * as React from "react"
import { Archive, RotateCcw } from "lucide-react"
import { cn } from "@/lib/utils"

export interface FuseUndoButtonProps {
  label?: React.ReactNode
  undoLabel?: React.ReactNode
  icon?: React.ReactNode
  durationMs?: number
  onConfirm?: () => void
  onUndo?: () => void
  disabled?: boolean
  className?: string
  size?: "sm" | "md"
  title?: string
}

export function FuseUndoButton({
  label = "Archive",
  undoLabel = "Undo",
  icon,
  durationMs = 5000,
  onConfirm,
  onUndo,
  disabled = false,
  className,
  size = "md",
  title,
}: FuseUndoButtonProps) {
  const [burning, setBurning] = React.useState(false)
  const timerRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const startFuse = () => {
    if (disabled) return
    setBurning(true)
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      setBurning(false)
      timerRef.current = null
      onConfirm?.()
    }, durationMs)
  }

  const cancelFuse = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setBurning(false)
    onUndo?.()
  }

  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={burning ? cancelFuse : startFuse}
      className={cn(
        "relative inline-flex items-center justify-center gap-1.5 overflow-hidden rounded-lg border font-medium transition-[color,background-color,border-color,transform] duration-150 disabled:opacity-45 active:scale-[0.97] max-md:min-h-10",
        size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-xs",
        burning
          ? "border-[var(--danger,var(--destructive))]/50 bg-[var(--danger,var(--destructive))]/10 text-[var(--danger,var(--destructive))]"
          : "border-border bg-card text-card-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted",
        className
      )}
    >
      {burning ? (
        <>
          <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{undoLabel}</span>
          <span
            aria-hidden="true"
            style={{
              animationDuration: `${durationMs}ms`,
            }}
            className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-[var(--danger,var(--destructive))] animate-pulse"
          />
        </>
      ) : (
        <>
          {icon ?? <Archive className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          <span>{label}</span>
        </>
      )}
    </button>
  )
}

export default FuseUndoButton
