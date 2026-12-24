import * as React from 'react'
import { Plus } from 'lucide-react'

import { cn } from '@/lib/utils'

export interface LiquidFabAction {
  id: string
  label: string
  icon: React.ReactNode
  onClick?: () => void
}

export interface LiquidFabProps extends React.HTMLAttributes<HTMLDivElement> {
  actions: LiquidFabAction[]
}

function LiquidFab({ actions, className, ...props }: LiquidFabProps) {
  const [open, setOpen] = React.useState(false)

  return (
    <div
      data-slot="liquid-fab"
      className={cn('relative inline-flex flex-col items-end gap-2', className)}
      {...props}
    >
      {open && (
        <div className="flex flex-col items-end gap-2 animate-in fade-in-0 slide-in-from-bottom-2 duration-200 motion-reduce:animate-none">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => {
                action.onClick?.()
                setOpen(false)
              }}
              className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground shadow-sm hover:bg-muted"
            >
              <span>{action.label}</span>
              <span className="[&_svg]:h-3.5 [&_svg]:w-3.5">{action.icon}</span>
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? 'Close actions' : 'Open actions'}
        onClick={() => setOpen((v) => !v)}
        className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md transition-transform duration-200 hover:scale-105 active:scale-95 motion-reduce:transition-none"
      >
        <Plus className={cn('h-5 w-5 transition-transform duration-200', open && 'rotate-45')} />
      </button>
    </div>
  )
}

export { LiquidFab }
