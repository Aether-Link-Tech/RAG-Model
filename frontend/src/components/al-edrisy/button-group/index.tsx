import * as React from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"

export type ButtonGroupSize = "sm" | "default" | "lg"

export interface ButtonGroupItem {
  id: string
  label: string
  icon?: React.ReactNode
  disabled?: boolean
}

export interface ButtonGroupProps {
  items: ButtonGroupItem[]
  value?: string
  defaultValue?: string
  onChange?: (id: string) => void
  size?: ButtonGroupSize
  className?: string
}

export function ButtonGroup({
  items,
  value: controlledValue,
  defaultValue,
  onChange,
  size = "default",
  className,
}: ButtonGroupProps) {
  const [internal, setInternal] = React.useState(defaultValue ?? items[0]?.id ?? "")
  const active = controlledValue ?? internal

  const pad =
    size === "sm" ? "px-2.5 py-1 text-xs" : size === "lg" ? "px-4 py-2 text-sm" : "px-3 py-1.5 text-xs"

  return (
    <div
      role="group"
      className={cn(
        "inline-flex items-center divide-x divide-border overflow-hidden rounded-lg border border-border bg-card text-card-foreground",
        className
      )}
    >
      {items.map((item) => {
        const isSelected = item.id === active
        return (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            aria-pressed={isSelected}
            onClick={() => {
              if (controlledValue === undefined) setInternal(item.id)
              onChange?.(item.id)
            }}
            className={cn(
              "inline-flex items-center gap-1.5 font-medium transition-colors duration-150 disabled:opacity-45 max-md:min-h-11",
              pad,
              isSelected
                ? "bg-[var(--brand,var(--primary))] text-primary-foreground"
                : "bg-card text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted"
            )}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export interface SplitButtonOption {
  id: string
  label: string
  onSelect?: () => void
}

export interface SplitButtonProps {
  label: string
  options: SplitButtonOption[]
  onPrimaryClick?: () => void
  className?: string
}

export function SplitButton({
  label,
  options,
  onPrimaryClick,
  className,
}: SplitButtonProps) {
  const [open, setOpen] = React.useState(false)

  return (
    <div className={cn("relative inline-flex", className)}>
      <div className="inline-flex divide-x divide-primary-foreground/20 overflow-hidden rounded-lg bg-[var(--brand,var(--primary))] text-primary-foreground">
        <button
          type="button"
          onClick={onPrimaryClick}
          className="px-3.5 py-2 text-xs font-medium transition-opacity [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-90 max-md:min-h-11"
        >
          {label}
        </button>
        <button
          type="button"
          aria-expanded={open}
          aria-label="More actions"
          onClick={() => setOpen((o) => !o)}
          className="px-2 py-2 transition-opacity [@media(hover:hover)_and_(pointer:fine)]:hover:opacity-90 max-md:min-h-11 max-md:min-w-11"
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {open && (
        <div
          role="menu"
          className="absolute end-0 top-full z-20 mt-1.5 min-w-44 overflow-hidden rounded-lg border border-border bg-card p-1 text-card-foreground shadow-md"
        >
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                opt.onSelect?.()
              }}
              className="flex w-full items-center rounded-md px-2.5 py-1.5 text-start text-xs text-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted max-md:min-h-10"
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default ButtonGroup
