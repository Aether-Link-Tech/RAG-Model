"use client"

import * as React from "react"
import { Check, Loader2, X } from "lucide-react"
import { cn } from "@/lib/utils"

export type ProgressRingCheckStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "cancelled"

export interface ProgressRingCheckProps {
  status?: ProgressRingCheckStatus
  progress?: number
  label?: React.ReactNode
  size?: number
  fontSize?: number
  strike?: boolean
  className?: string
  style?: React.CSSProperties
}

export function ProgressRingCheck({
  status = "pending",
  progress = 0,
  label,
  size = 20,
  fontSize = 13,
  strike = true,
  className,
  style,
}: ProgressRingCheckProps) {
  const clamped = Math.min(1, Math.max(0, progress))
  const r = 8
  const circ = 2 * Math.PI * r
  const offset = circ * (1 - clamped)

  return (
    <span
      className={cn("inline-flex items-center gap-2", className)}
      style={{ fontSize, ...style }}
    >
      <span
        className="relative inline-flex shrink-0 items-center justify-center"
        style={{ width: size, height: size }}
      >
        {status === "done" ? (
          <span className="inline-flex h-full w-full items-center justify-center rounded-full bg-[var(--success,oklch(0.58_0.17_152))]/15 text-[var(--success,oklch(0.58_0.17_152))]">
            <Check className="h-3 w-3" aria-hidden="true" />
          </span>
        ) : status === "failed" || status === "cancelled" ? (
          <span className="inline-flex h-full w-full items-center justify-center rounded-full bg-[var(--danger,var(--destructive))]/15 text-[var(--danger,var(--destructive))]">
            <X className="h-3 w-3" aria-hidden="true" />
          </span>
        ) : status === "running" && clamped > 0 ? (
          <svg viewBox="0 0 20 20" className="h-full w-full -rotate-90" aria-hidden="true">
            <circle
              cx="10"
              cy="10"
              r={r}
              fill="none"
              stroke="var(--muted)"
              strokeWidth="2.2"
            />
            <circle
              cx="10"
              cy="10"
              r={r}
              fill="none"
              stroke="var(--brand, var(--primary))"
              strokeWidth="2.2"
              strokeDasharray={circ}
              strokeDashoffset={offset}
              strokeLinecap="round"
            />
          </svg>
        ) : status === "running" ? (
          <Loader2
            className="h-4 w-4 animate-spin text-[var(--brand,var(--primary))] motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <span className="h-2.5 w-2.5 rounded-full border border-border bg-muted" />
        )}
      </span>

      {label !== undefined && label !== null && (
        <span
          className={cn(
            "truncate",
            strike && status === "done" && "line-through text-muted-foreground"
          )}
        >
          {label}
        </span>
      )}
    </span>
  )
}

export default ProgressRingCheck
