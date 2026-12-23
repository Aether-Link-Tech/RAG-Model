import * as React from "react"
import { cn } from "@/lib/utils"

export function Table({
  className,
  ...props
}: React.ComponentProps<"table">) {
  return (
    <div className="relative w-full overflow-x-auto rounded-xl border border-border bg-card text-card-foreground">
      <table
        className={cn("w-full caption-bottom border-collapse text-sm", className)}
        {...props}
      />
    </div>
  )
}

export function TableHeader({
  className,
  ...props
}: React.ComponentProps<"thead">) {
  return <thead className={cn("border-b border-border bg-muted/30", className)} {...props} />
}

export function TableBody({
  className,
  ...props
}: React.ComponentProps<"tbody">) {
  return <tbody className={cn("divide-y divide-border/70", className)} {...props} />
}

export function TableFooter({
  className,
  ...props
}: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      className={cn("border-t border-border bg-muted/30 font-medium", className)}
      {...props}
    />
  )
}

export function TableRow({
  className,
  ...props
}: React.ComponentProps<"tr">) {
  return (
    <tr
      className={cn(
        "transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted/25",
        className
      )}
      {...props}
    />
  )
}

export interface TableHeadProps extends React.ComponentProps<"th"> {
  numeric?: boolean
}

export function TableHead({ numeric, className, ...props }: TableHeadProps) {
  return (
    <th
      className={cn(
        "px-4 py-2.5 text-xs font-medium text-muted-foreground whitespace-nowrap",
        numeric ? "text-end font-mono tabular-nums" : "text-start",
        className
      )}
      {...props}
    />
  )
}

export interface TableCellProps extends React.ComponentProps<"td"> {
  numeric?: boolean
}

export function TableCell({ numeric, dir, className, ...props }: TableCellProps) {
  return (
    <td
      dir={dir ?? (numeric ? "ltr" : undefined)}
      className={cn(
        "px-4 py-3 text-xs sm:text-sm whitespace-nowrap",
        numeric && "text-end font-mono tabular-nums",
        className
      )}
      {...props}
    />
  )
}

export function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      className={cn("py-2.5 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

export default Table
