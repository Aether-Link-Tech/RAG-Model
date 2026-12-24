'use client'

import * as React from 'react'
import { PanelLeft } from 'lucide-react'

import { cn } from '@/lib/utils'

export interface AppShellNavItem {
  id: string
  label: string
  icon?: React.ReactNode
  active?: boolean
}

export interface AppShellProps extends React.HTMLAttributes<HTMLDivElement> {
  brand: React.ReactNode
  navItems: AppShellNavItem[]
  headerActions?: React.ReactNode
  children: React.ReactNode
  onSelectNav?: (id: string) => void
}

function AppShell({
  brand,
  navItems,
  headerActions,
  children,
  onSelectNav,
  className,
  ...props
}: AppShellProps) {
  const [collapsed, setCollapsed] = React.useState(false)

  return (
    <div
      data-slot="app-shell"
      className={cn('flex min-h-[340px] w-full overflow-hidden rounded-xl border border-border bg-background text-foreground', className)}
      {...props}
    >
      <aside
        className={cn(
          'flex shrink-0 flex-col border-e border-border bg-card transition-all duration-200',
          collapsed ? 'w-14' : 'w-52'
        )}
      >
        <div className="flex h-12 items-center justify-between border-b border-border px-3">
          {!collapsed && <div className="truncate text-xs font-semibold">{brand}</div>}
          <button
            type="button"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
        </div>
        <nav aria-label="Sidebar navigation" className="flex-1 space-y-1 p-2">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectNav?.(item.id)}
              className={cn(
                'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                item.active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {item.icon && <span className="shrink-0 [&_svg]:h-4 [&_svg]:w-4">{item.icon}</span>}
              {!collapsed && <span className="truncate">{item.label}</span>}
            </button>
          ))}
        </nav>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 items-center justify-end gap-2 border-b border-border bg-card px-4">
          {headerActions}
        </header>
        <main className="flex-1 p-5">{children}</main>
      </div>
    </div>
  )
}

export { AppShell }
