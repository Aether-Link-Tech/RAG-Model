import * as React from 'react'

import { cn } from '@/lib/utils'

export interface HighlighterProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: 'highlight' | 'underline' | 'box'
  color?: string
}

function Highlighter({
  variant = 'highlight',
  color = 'var(--primary)',
  className,
  children,
  ...props
}: HighlighterProps) {
  return (
    <span
      data-slot="highlighter"
      data-variant={variant}
      style={
        variant === 'highlight'
          ? { backgroundColor: `color-mix(in oklch, ${color} 18%, transparent)` }
          : variant === 'underline'
            ? { textDecorationColor: color }
            : { borderColor: color }
      }
      className={cn(
        'inline rounded px-1 py-0.5 font-medium text-foreground',
        variant === 'underline' && 'underline decoration-2 underline-offset-4',
        variant === 'box' && 'border',
        className
      )}
      {...props}
    >
      {children}
    </span>
  )
}

export { Highlighter }
