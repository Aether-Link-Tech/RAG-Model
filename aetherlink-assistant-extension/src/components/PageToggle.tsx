interface PageToggleProps {
  // The page that goes out with each message, or null when none does.
  page: {title: string; url: string} | null
  unreadable: boolean
  onChange: (include: boolean) => void
}

export default function PageToggle({
  page,
  unreadable,
  onChange
}: PageToggleProps) {
  return (
    <div className="flex items-center gap-2 border-t px-3 pt-2 text-xs text-muted-foreground">
      <label className="flex shrink-0 items-center gap-2">
        <input
          type="checkbox"
          checked={page !== null}
          onChange={(e) => onChange(e.target.checked)}
          className="size-3.5 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        Include this page
      </label>
      <span role="status" className="truncate" title={page?.url}>
        {page && (page.title || page.url)}
        {unreadable && 'Could not read the page. Reload it and try again.'}
      </span>
    </div>
  )
}
