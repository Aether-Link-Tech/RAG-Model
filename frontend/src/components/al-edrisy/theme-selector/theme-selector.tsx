'use client'

import * as React from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'

import { cn } from '@/lib/utils'

export type ThemeMode = 'light' | 'dark' | 'system'

export interface ThemeSelectorProps extends React.HTMLAttributes<HTMLDivElement> {
  value?: ThemeMode
  onValueChange?: (mode: ThemeMode) => void
  optionAriaLabel?: (option: { value: ThemeMode; label: string }) => string
}

const OPTIONS: Array<{ value: ThemeMode; label: string; icon: React.ReactNode }> = [
  { value: 'light', label: 'Light', icon: <Sun className="h-3.5 w-3.5" /> },
  { value: 'dark', label: 'Dark', icon: <Moon className="h-3.5 w-3.5" /> },
  { value: 'system', label: 'System', icon: <Monitor className="h-3.5 w-3.5" /> },
]

function ThemeSelector({ value: controlled, onValueChange, optionAriaLabel, className, ...props }: ThemeSelectorProps) {
  const [internal, setInternal] = React.useState<ThemeMode>('system')
  const active = controlled ?? internal

  return (
    <div
      data-slot="theme-selector"
      role="radiogroup"
      aria-label="Theme"
      className={cn('inline-flex rounded-lg border border-border bg-muted/40 p-1', className)}
      {...props}
    >
      {OPTIONS.map((opt) => {
        const selected = opt.value === active
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={optionAriaLabel?.({ value: opt.value, label: opt.label })}
            title={optionAriaLabel ? `${opt.label} mode` : undefined}
            onClick={() => {
              setInternal(opt.value)
              onValueChange?.(opt.value)
            }}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              selected ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export { ThemeSelector }
