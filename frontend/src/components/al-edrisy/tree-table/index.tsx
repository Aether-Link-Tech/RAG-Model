import * as React from "react"
import { ChevronRight, FileText, Folder } from "lucide-react"
import { cn } from "@/lib/utils"

export interface TreeRow {
  id: string
  name: string
  kind: "folder" | "file"
  sizeKb: number
  updated: string
  children?: TreeRow[]
}

export interface TreeColumn {
  key: "name" | "sizeKb" | "updated"
  label: string
}

export interface TreeTableProps {
  rows: TreeRow[]
  columns?: TreeColumn[]
  className?: string
}

function sumSize(row: TreeRow): number {
  if (!row.children || row.children.length === 0) return row.sizeKb
  return row.children.reduce((acc, c) => acc + sumSize(c), 0)
}

export function TreeTable({
  rows,
  className,
}: TreeTableProps) {
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {}
    rows.forEach((r) => {
      if (r.kind === "folder") init[r.id] = true
    })
    return init
  })

  const renderRows = (list: TreeRow[], depth = 0): React.ReactNode =>
    list.map((row) => {
      const isFolder = row.kind === "folder" && Boolean(row.children?.length)
      const isOpen = Boolean(expanded[row.id])
      const totalSize = sumSize(row)

      return (
        <React.Fragment key={row.id}>
          <tr className="border-b border-border/70 transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted/25">
            <td className="px-4 py-2.5">
              <div className="flex items-center gap-1.5" style={{ paddingInlineStart: `${depth * 18}px` }}>
                {isFolder ? (
                  <button
                    type="button"
                    aria-label={`Toggle ${row.name}`}
                    onClick={() =>
                      setExpanded((prev) => ({ ...prev, [row.id]: !isOpen }))
                    }
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground"
                  >
                    <ChevronRight
                      className={cn("h-3.5 w-3.5 transition-transform", isOpen && "rotate-90")}
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <span className="w-5" />
                )}
                {row.kind === "folder" ? (
                  <Folder className="h-3.5 w-3.5 text-[var(--brand,var(--primary))]" aria-hidden="true" />
                ) : (
                  <FileText className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                )}
                <span className="font-medium text-foreground">{row.name}</span>
              </div>
            </td>
            <td dir="ltr" className="px-4 py-2.5 text-end font-mono text-xs tabular-nums text-muted-foreground">
              {totalSize} KB
            </td>
            <td dir="ltr" className="px-4 py-2.5 text-end font-mono text-xs tabular-nums text-muted-foreground">
              {row.updated}
            </td>
          </tr>
          {isFolder && isOpen && renderRows(row.children!, depth + 1)}
        </React.Fragment>
      )
    })

  return (
    <div
      className={cn(
        "w-full overflow-x-auto rounded-xl border border-border bg-card text-card-foreground",
        className
      )}
    >
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/30 text-muted-foreground">
            <th className="px-4 py-2.5 text-start font-medium">Name</th>
            <th className="px-4 py-2.5 text-end font-medium">Size</th>
            <th className="px-4 py-2.5 text-end font-medium">Updated</th>
          </tr>
        </thead>
        <tbody>{renderRows(rows)}</tbody>
      </table>
    </div>
  )
}

export default TreeTable
