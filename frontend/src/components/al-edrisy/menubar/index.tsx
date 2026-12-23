"use client"

import * as React from "react"
import { Check } from "lucide-react"
import { cn } from "@/lib/utils"

export type MenubarItemKind = "item" | "checkbox" | "separator"
export type MenubarSize = "sm" | "default"

export interface MenubarItem {
  id: string
  label?: string
  shortcut?: string
  kind?: MenubarItemKind
  checked?: boolean
  onSelect?: () => void
}

export interface MenubarMenu {
  id: string
  label: string
  items: MenubarItem[]
}

export interface MenubarProps {
  menus: MenubarMenu[]
  size?: MenubarSize
  className?: string
}

export function Menubar({ menus, className }: MenubarProps) {
  const [openMenuId, setOpenMenuId] = React.useState<string | null>(null)
  const containerRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpenMenuId(null)
      }
    }
    document.addEventListener("mousedown", onDocClick)
    return () => document.removeEventListener("mousedown", onDocClick)
  }, [])

  return (
    <div
      ref={containerRef}
      role="menubar"
      className={cn(
        "inline-flex items-center gap-1 rounded-xl border border-border bg-card p-1 text-card-foreground",
        className
      )}
    >
      {menus.map((menu) => {
        const open = openMenuId === menu.id
        return (
          <div key={menu.id} className="relative">
            <button
              type="button"
              role="menuitem"
              aria-expanded={open}
              onClick={() => setOpenMenuId(open ? null : menu.id)}
              onMouseEnter={() => {
                if (openMenuId !== null) setOpenMenuId(menu.id)
              }}
              className={cn(
                "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors duration-150 max-md:min-h-10",
                open
                  ? "bg-muted text-foreground"
                  : "text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted/60"
              )}
            >
              {menu.label}
            </button>

            {open && (
              <div
                role="menu"
                className="absolute start-0 top-full z-30 mt-1.5 min-w-48 overflow-hidden rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg"
              >
                {menu.items.map((item) => {
                  if (item.kind === "separator") {
                    return <div key={item.id} className="my-1 h-px bg-border" />
                  }
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        item.onSelect?.()
                        setOpenMenuId(null)
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-start text-xs text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted max-md:min-h-10"
                    >
                      <span className="flex items-center gap-2">
                        {item.kind === "checkbox" && (
                          <Check
                            className={cn(
                              "h-3.5 w-3.5",
                              item.checked ? "opacity-100" : "opacity-0"
                            )}
                            aria-hidden="true"
                          />
                        )}
                        <span>{item.label}</span>
                      </span>
                      {item.shortcut && (
                        <kbd
                          dir="ltr"
                          className="font-mono text-xs text-muted-foreground"
                        >
                          {item.shortcut}
                        </kbd>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export default Menubar
