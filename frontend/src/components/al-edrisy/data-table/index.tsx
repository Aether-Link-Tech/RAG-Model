"use client"

import * as React from "react"
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Eye, Pencil, Search, Trash2 } from "lucide-react"
import { cn } from "@/lib/utils"

export type DataTableColumnType = "text" | "number" | "badge" | "avatar" | "actions"
export type DataTableAlign = "left" | "center" | "right"
export type DataTableTheme = "auto" | "light" | "dark"

export interface DataTableBadgeRule {
  tone?: "neutral" | "success" | "warning" | "danger" | "info"
}

export type DataTableActionIcon = "view" | "edit" | "delete"

export interface DataTableActionButton {
  id: string
  label: string
  icon?: DataTableActionIcon
  onClick?: (row: DataTableRow) => void
}

export interface DataTableColumn {
  key: string
  label: string
  type?: DataTableColumnType
  align?: DataTableAlign
  sortable?: boolean
  badgeMap?: Record<string, DataTableBadgeRule>
  actions?: DataTableActionButton[]
}

export type DataTableRow = Record<string, unknown> & {
  id: string
}

export interface DataTableProps {
  columns: DataTableColumn[]
  rows: DataTableRow[]
  title?: string
  statusKey?: string
  statusTabs?: string[]
  pageSize?: number
  selectable?: boolean
  searchable?: boolean
  theme?: DataTableTheme
  onSelectionChange?: (selectedIds: string[]) => void
  className?: string
}

const BADGE_TONES: Record<NonNullable<DataTableBadgeRule["tone"]>, string> = {
  neutral: "border-border bg-muted/60 text-foreground",
  success:
    "border-[var(--success,oklch(0.58_0.17_152))]/30 bg-[var(--success,oklch(0.58_0.17_152))]/12 text-[var(--success,oklch(0.58_0.17_152))]",
  warning:
    "border-[var(--warning,oklch(0.67_0.16_75))]/30 bg-[var(--warning,oklch(0.67_0.16_75))]/12 text-[var(--warning,oklch(0.67_0.16_75))]",
  danger:
    "border-[var(--danger,var(--destructive))]/30 bg-[var(--danger,var(--destructive))]/12 text-[var(--danger,var(--destructive))]",
  info: "border-[var(--info,oklch(0.56_0.16_250))]/30 bg-[var(--info,oklch(0.56_0.16_250))]/12 text-[var(--info,oklch(0.56_0.16_250))]",
}

function renderActionIcon(icon?: DataTableActionIcon) {
  if (icon === "edit") return <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
  if (icon === "delete") return <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
  return <Eye className="h-3.5 w-3.5" aria-hidden="true" />
}

export function DataTable({
  columns,
  rows,
  title = "Records",
  statusKey = "status",
  statusTabs,
  pageSize = 5,
  selectable = true,
  searchable = true,
  onSelectionChange,
  className,
}: DataTableProps) {
  const [query, setQuery] = React.useState("")
  const [activeTab, setActiveTab] = React.useState<string>("All")
  const [sortKey, setSortKey] = React.useState<string | null>(null)
  const [sortDir, setSortDir] = React.useState<"asc" | "desc">("asc")
  const [page, setPage] = React.useState(1)
  const [selectedIds, setSelectedIds] = React.useState<string[]>([])

  const tabs = React.useMemo(() => {
    if (statusTabs && statusTabs.length > 0) return ["All", ...statusTabs]
    const values = Array.from(
      new Set(
        rows
          .map((r) => r[statusKey])
          .filter((v): v is string => typeof v === "string" && v.length > 0)
      )
    )
    return values.length > 1 ? ["All", ...values] : []
  }, [rows, statusKey, statusTabs])

  const filteredRows = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (activeTab !== "All" && String(row[statusKey] ?? "") !== activeTab) {
        return false
      }
      if (!q) return true
      return columns.some((col) => {
        const val = row[col.key]
        return val !== undefined && val !== null && String(val).toLowerCase().includes(q)
      })
    })
  }, [activeTab, columns, query, rows, statusKey])

  const sortedRows = React.useMemo(() => {
    if (!sortKey) return filteredRows
    const copy = [...filteredRows]
    copy.sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      if (typeof av === "number" && typeof bv === "number") {
        return sortDir === "asc" ? av - bv : bv - av
      }
      return sortDir === "asc"
        ? String(av ?? "").localeCompare(String(bv ?? ""))
        : String(bv ?? "").localeCompare(String(av ?? ""))
    })
    return copy
  }, [filteredRows, sortDir, sortKey])

  const totalPages = Math.max(1, Math.ceil(sortedRows.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pageRows = sortedRows.slice((safePage - 1) * pageSize, safePage * pageSize)

  React.useEffect(() => {
    setPage(1)
  }, [query, activeTab])

  const toggleSort = (key: string) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"))
    } else {
      setSortKey(key)
      setSortDir("asc")
    }
  }

  const toggleRow = (id: string) => {
    const next = selectedIds.includes(id)
      ? selectedIds.filter((item) => item !== id)
      : [...selectedIds, id]
    setSelectedIds(next)
    onSelectionChange?.(next)
  }

  const allPageSelected =
    pageRows.length > 0 && pageRows.every((r) => selectedIds.includes(r.id))

  const togglePageSelection = () => {
    const pageIds = pageRows.map((r) => r.id)
    const next = allPageSelected
      ? selectedIds.filter((id) => !pageIds.includes(id))
      : Array.from(new Set([...selectedIds, ...pageIds]))
    setSelectedIds(next)
    onSelectionChange?.(next)
  }

  return (
    <section
      aria-label={title}
      className={cn(
        "w-full rounded-xl border border-border bg-card text-card-foreground overflow-hidden",
        className
      )}
    >
      <div className="flex flex-col gap-3 border-b border-border/80 bg-muted/30 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{title}</h3>
          <span
            dir="ltr"
            className="rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs tabular-nums text-muted-foreground"
          >
            {sortedRows.length}
          </span>
          {selectedIds.length > 0 && (
            <span className="rounded-md bg-[var(--brand,var(--primary))]/12 px-2 py-0.5 text-xs font-medium text-[var(--brand,var(--primary))]">
              {selectedIds.length} selected
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tabs.length > 0 && (
            <div
              role="tablist"
              aria-label="Filter by status"
              className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background p-1"
            >
              {tabs.map((tab) => {
                const active = activeTab === tab
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab)}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-[color,background-color] duration-150",
                      active
                        ? "bg-muted text-foreground"
                        : "text-muted-foreground [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                    )}
                  >
                    {tab}
                  </button>
                )
              })}
            </div>
          )}

          {searchable && (
            <div className="relative w-full sm:w-52">
              <Search
                className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search rows..."
                aria-label="Search rows"
                className="h-9 w-full rounded-md border border-border bg-background pe-3 ps-8 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 max-md:min-h-11"
              />
            </div>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-start text-sm">
          <thead>
            <tr className="border-b border-border/80 bg-muted/20 text-xs text-muted-foreground">
              {selectable && (
                <th className="w-10 px-4 py-2.5">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={allPageSelected}
                    aria-label="Select all visible rows"
                    onClick={togglePageSelection}
                    className={cn(
                      "inline-flex h-4 w-4 items-center justify-center rounded border transition-[background-color,border-color] duration-150",
                      allPageSelected
                        ? "border-[var(--brand,var(--primary))] bg-[var(--brand,var(--primary))] text-primary-foreground"
                        : "border-border bg-background"
                    )}
                  >
                    {allPageSelected && <Check className="h-3 w-3" aria-hidden="true" />}
                  </button>
                </th>
              )}
              {columns.map((col) => {
                const isSorted = sortKey === col.key
                return (
                  <th
                    key={col.key}
                    className={cn(
                      "px-4 py-2.5 font-medium whitespace-nowrap",
                      col.align === "right" && "text-end",
                      col.align === "center" && "text-center"
                    )}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(col.key)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground"
                      >
                        {col.label}
                        {isSorted ? (
                          sortDir === "asc" ? (
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-60" aria-hidden="true" />
                        )}
                      </button>
                    ) : (
                      col.label
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>

          <tbody className="divide-y divide-border/70">
            {pageRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (selectable ? 1 : 0)}
                  className="px-4 py-8 text-center text-xs text-muted-foreground"
                >
                  No matching records found.
                </td>
              </tr>
            ) : (
              pageRows.map((row) => {
                const checked = selectedIds.includes(row.id)
                return (
                  <tr
                    key={row.id}
                    className={cn(
                      "transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted/30",
                      checked && "bg-[var(--brand,var(--primary))]/5"
                    )}
                  >
                    {selectable && (
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          aria-label={`Select row ${row.id}`}
                          onClick={() => toggleRow(row.id)}
                          className={cn(
                            "inline-flex h-4 w-4 items-center justify-center rounded border transition-[background-color,border-color] duration-150",
                            checked
                              ? "border-[var(--brand,var(--primary))] bg-[var(--brand,var(--primary))] text-primary-foreground"
                              : "border-border bg-background"
                          )}
                        >
                          {checked && <Check className="h-3 w-3" aria-hidden="true" />}
                        </button>
                      </td>
                    )}

                    {columns.map((col) => {
                      const raw = row[col.key]
                      const str = String(raw ?? "")

                      if (col.type === "badge") {
                        const tone = col.badgeMap?.[str]?.tone ?? "neutral"
                        return (
                          <td key={col.key} className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={cn(
                                "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium",
                                BADGE_TONES[tone]
                              )}
                            >
                              {str}
                            </span>
                          </td>
                        )
                      }

                      if (col.type === "avatar") {
                        const initials = str
                          .split(/\s+/)
                          .map((p) => p[0] ?? "")
                          .join("")
                          .slice(0, 2)
                          .toUpperCase()
                        return (
                          <td key={col.key} className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center gap-2.5">
                              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-semibold text-foreground">
                                {initials}
                              </span>
                              <span className="font-medium text-foreground">{str}</span>
                            </div>
                          </td>
                        )
                      }

                      if (col.type === "actions") {
                        return (
                          <td key={col.key} className="px-4 py-3 whitespace-nowrap text-end">
                            <div className="inline-flex items-center gap-1">
                              {(col.actions ?? []).map((act) => (
                                <button
                                  key={act.id}
                                  type="button"
                                  aria-label={`${act.label} ${row.id}`}
                                  onClick={() => act.onClick?.(row)}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-[color,background-color,transform] duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:border-border [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted [@media(hover:hover)_and_(pointer:fine)]:hover:text-foreground active:scale-[0.97] max-md:min-h-11 max-md:min-w-11"
                                >
                                  {renderActionIcon(act.icon)}
                                </button>
                              ))}
                            </div>
                          </td>
                        )
                      }

                      return (
                        <td
                          key={col.key}
                          dir={col.type === "number" ? "ltr" : undefined}
                          className={cn(
                            "px-4 py-3 whitespace-nowrap text-xs sm:text-sm",
                            col.type === "number" && "font-mono tabular-nums",
                            col.align === "right" && "text-end",
                            col.align === "center" && "text-center"
                          )}
                        >
                          {str}
                        </td>
                      )
                    })}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
        <span dir="ltr" className="font-mono tabular-nums">
          Page {safePage} of {totalPages}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-[background-color,transform] duration-150 disabled:opacity-45 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted active:scale-[0.97] max-md:min-h-11"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-[background-color,transform] duration-150 disabled:opacity-45 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-muted active:scale-[0.97] max-md:min-h-11"
          >
            Next
          </button>
        </div>
      </footer>
    </section>
  )
}

export default DataTable
