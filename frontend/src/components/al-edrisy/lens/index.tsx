"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

export interface LensPosition {
  x: number
  y: number
}

export interface LensProps {
  children: React.ReactNode
  /** When false, renders children normally with no magnifier or crosshair cursor without unmounting them. */
  enabled?: boolean
  /** Optional custom content rendered inside the zoomed overlay (e.g. a canvas snapshot for PDFs). */
  overlayContent?: React.ReactNode
  zoomFactor?: number
  lensSize?: number
  position?: LensPosition
  defaultPosition?: LensPosition
  isStatic?: boolean
  duration?: number
  lensColor?: string
  ariaLabel?: string
  className?: string
}

export function Lens({
  children,
  enabled = true,
  overlayContent,
  zoomFactor = 2,
  lensSize = 180,
  isStatic = false,
  position = { x: 0, y: 0 },
  defaultPosition,
  duration = 0.12,
  lensColor = "black",
  ariaLabel = "Zoom Area",
  className,
}: LensProps) {
  const [isHovering, setIsHovering] = React.useState(false)
  const [mousePosition, setMousePosition] = React.useState<LensPosition>(position)

  const currentPosition = isStatic
    ? position
    : defaultPosition && !isHovering
      ? defaultPosition
      : mousePosition

  const visible = enabled && (isStatic || Boolean(defaultPosition) || isHovering)
  const radius = lensSize / 2
  const maskImage = `radial-gradient(circle ${radius}px at ${currentPosition.x}px ${currentPosition.y}px, ${lensColor} 99%, transparent 100%)`

  const updatePointer = React.useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    setMousePosition({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    })
  }, [])

  const handleKeyDown = React.useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Escape") setIsHovering(false)
  }, [])

  return (
    <div
      className={cn(
        "relative z-10 overflow-hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        enabled && "cursor-crosshair",
        className,
      )}
      onMouseEnter={
        enabled
          ? (e) => {
              updatePointer(e)
              setIsHovering(true)
            }
          : undefined
      }
      onMouseLeave={enabled ? () => setIsHovering(false) : undefined}
      onMouseMove={enabled ? updatePointer : undefined}
      onKeyDown={enabled ? handleKeyDown : undefined}
      role={enabled ? "region" : undefined}
      aria-label={enabled ? ariaLabel : undefined}
      tabIndex={enabled ? 0 : undefined}
    >
      {children}
      {visible && (
        <div
          data-testid="lens-overlay"
          className="pointer-events-none absolute inset-0 z-20 overflow-hidden transition-opacity ease-[var(--ease-out)]"
          style={{
            transitionDuration: `${Math.round(duration * 1000)}ms`,
            maskImage,
            WebkitMaskImage: maskImage,
          }}
        >
          <div
            className="absolute inset-0"
            style={{
              transform: `scale(${zoomFactor})`,
              transformOrigin: `${currentPosition.x}px ${currentPosition.y}px`,
            }}
          >
            {overlayContent ?? children}
          </div>
        </div>
      )}
      {visible && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute z-30 rounded-full border-2 border-white/90 shadow-[0_6px_24px_rgb(0_0_0/35%)] ring-1 ring-black/25"
          style={{
            width: lensSize,
            height: lensSize,
            left: currentPosition.x - radius,
            top: currentPosition.y - radius,
          }}
        />
      )}
    </div>
  )
}

export default Lens
