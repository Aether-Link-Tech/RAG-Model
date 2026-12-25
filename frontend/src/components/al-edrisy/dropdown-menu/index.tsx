import * as React from "react"
import { Check, ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"

export type DropdownMenuItemKind = "item" | "checkbox" | "separator"
export type DropdownMenuSize = "sm" | "default"

export interface DropdownMenuItem {
  id: string
  label?: string
  shortcut?: string
  kind?: DropdownMenuItemKind
  checked?: boolean
  danger?: boolean
  onSelect?: () => void
}

export interface DropdownMenuProps {
  triggerLabel?: string
  items: DropdownMenuItem[]
  size?: DropdownMenuSize
  className?: string
}

export function DropdownMenu({
  triggerLabel = "Actions",
  items,
  className,
}: DropdownMenuProps) {
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", onDocClick)
    return () => document.removeEventListener("mousedown", onDocClick)
  }, [])

  return (
    <div ref={ref} className={cn("relative inline-block", className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-medium text-card-foreground transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted max-md:min-h-11"
      >
        <span>{triggerLabel}</span>
        <ChevronDown
          className={cn("h-3.5 w-3.5 transition-transform duration-150", open && "rotate-180")}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute start-0 top-full z-30 mt-1.5 min-w-52 overflow-hidden rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg"
        >
          {items.map((item) => {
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
                  setOpen(false)
                }}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-start text-xs transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted max-md:min-h-10",
                  item.danger
                    ? "text-[var(--danger,var(--destructive))]"
                    : "text-foreground"
                )}
              >
                <span className="flex items-center gap-2">
                  {item.kind === "checkbox" && (
                    <Check
                      className={cn("h-3.5 w-3.5", item.checked ? "opacity-100" : "opacity-0")}
                      aria-hidden="true"
                    />
                  )}
                  <span>{item.label}</span>
                </span>
                {item.shortcut && (
                  <kbd dir="ltr" className="font-mono text-xs text-muted-foreground">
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
}

export default DropdownMenu
