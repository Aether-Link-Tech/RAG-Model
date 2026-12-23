// /admin/audit — security audit log viewer for admins (FR-069 / AL-168)
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/al-edrisy/table';
import { fetchAuditLog, type AuditQuery } from '../services/adminService';
import { getErrorMessage } from '../services/api';
import { formatDate, relativeTime } from '../utils/format';
import type { AuditEventType, AuditLogPage } from '../types';

const PAGE_SIZE = 25;

export const EVENT_LABELS: Record<AuditEventType, string> = {
  upload_rejected: 'Upload rejected',
  replace_rejected: 'Replacement rejected',
  access_denied: 'Access denied',
  download_blocked: 'Download blocked',
  document_published: 'Document published',
  ocr_image_skipped: 'OCR image skipped',
};

const EXTRA_EVENT_LABELS: Record<string, string> = {
  auth_login_succeeded: 'Signed in',
  auth_login_failed: 'Sign-in failed',
  auth_logout: 'Signed out',
  auth_signup_succeeded: 'Account created',
  account_deleted: 'Account deleted',
  user_quarantined: 'User quarantined',
  user_unquarantined: 'Quarantine lifted',
  user_wiped: 'User data wiped',
};

function formatEventLabel(eventType: string): string {
  if (eventType in EVENT_LABELS) return EVENT_LABELS[eventType as AuditEventType];
  if (eventType in EXTRA_EVENT_LABELS) return EXTRA_EVENT_LABELS[eventType];
  const cleaned = eventType.replace(/[_-]+/g, ' ').trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : 'Unknown event';
}

const EVENT_BADGE_CLASSES: Record<AuditEventType, string> = {
  upload_rejected:
    'inline-flex items-center rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 py-0.5 text-xs font-medium text-[var(--danger)]',
  replace_rejected:
    'inline-flex items-center rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 py-0.5 text-xs font-medium text-[var(--danger)]',
  access_denied:
    'inline-flex items-center rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 py-0.5 text-xs font-medium text-[var(--danger)]',
  download_blocked:
    'inline-flex items-center rounded-md border border-[var(--warn-border)] bg-[var(--warn-bg)] px-2 py-0.5 text-xs font-medium text-[var(--warn)]',
  document_published:
    'inline-flex items-center rounded-md border border-[var(--success-border)] bg-[var(--success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--success)]',
  ocr_image_skipped:
    'inline-flex items-center rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--accent-text)]',
};

export default function AuditLogPage() {
  const [filters, setFilters] = useState<AuditQuery>({ eventType: '', q: '', since: '', until: '' });
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<AuditLogPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setPage(await fetchAuditLog({ ...filters, limit: PAGE_SIZE, offset }));
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load the audit log.'));
    } finally {
      setLoading(false);
    }
  }, [filters, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  // Debounce free-text search
  useEffect(() => {
    const id = setTimeout(() => {
      setOffset(0);
      setFilters((f) => (f.q === search ? f : { ...f, q: search }));
    }, 350);
    return () => clearTimeout(id);
  }, [search]);

  function setFilter(patch: Partial<AuditQuery>) {
    setOffset(0);
    setFilters((f) => ({ ...f, ...patch }));
  }

  const total = page?.total ?? 0;
  const from = total ? offset + 1 : 0;
  const to = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="page space-y-5">
      <section className="page-hero fade-up">
        <div>
          <span className="eyebrow">
            <ShieldCheck size={14} aria-hidden="true" /> Administration
          </span>
          <h1 className="mt-1">Audit log</h1>
          <p className="muted mt-1">
            Rejected uploads, blocked downloads, and denied actions. Entries are kept for 90 days.
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden="true" /> Refresh
        </Button>
      </section>

      <section className="panel card-in space-y-4 p-4 sm:p-5" aria-label="Audit log">
        <div className="flex flex-wrap items-center gap-2.5 border-b border-border pb-3.5">
          <div className="relative min-w-[200px] flex-1 sm:max-w-sm">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              placeholder="Search file name or reason"
              aria-label="Search audit log"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 pl-9"
            />
          </div>
          <select
            aria-label="Event type"
            value={filters.eventType}
            onChange={(e) => setFilter({ eventType: e.target.value as AuditEventType | '' })}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <option value="">All events</option>
            {Object.entries(EVENT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <span>From</span>
              <Input
                type="date"
                aria-label="From date"
                value={filters.since}
                onChange={(e) => setFilter({ since: e.target.value })}
                className="h-9 w-auto tabular-nums"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <span>To</span>
              <Input
                type="date"
                aria-label="To date"
                value={filters.until}
                onChange={(e) => setFilter({ until: e.target.value })}
                className="h-9 w-auto tabular-nums"
              />
            </label>
          </div>
        </div>

        {error && (
          <div className="health-notice health-notice--error flex items-center gap-2 rounded-lg" role="alert">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {loading && !page ? (
          <div className="space-y-2.5" aria-busy="true">
            {Array.from({ length: 6 }, (_, i) => (
              <ContentSkeleton key={i} className="h-11 w-full rounded-md" />
            ))}
          </div>
        ) : page && page.items.length === 0 ? (
          <div className="empty-state">
            <span className="empty-state__icon">
              <ShieldCheck size={28} aria-hidden="true" />
            </span>
            <h3>No security events</h3>
            <p>Nothing matches these filters. Rejected uploads and denied actions appear here.</p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">When</TableHead>
                <TableHead scope="col">Event</TableHead>
                <TableHead scope="col">File</TableHead>
                <TableHead scope="col">Reason</TableHead>
                <TableHead scope="col">User</TableHead>
                <TableHead scope="col">IP address</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page?.items.map((entry) => (
                <TableRow key={entry.id} data-testid="audit-row">
                  <TableCell title={formatDate(entry.created_at)} className="whitespace-nowrap">
                    <span className="block text-xs font-medium text-foreground tabular-nums">
                      {relativeTime(entry.created_at)}
                    </span>
                    <small className="text-[11px] text-muted-foreground tabular-nums">
                      {formatDate(entry.created_at)}
                    </small>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <span
                      title={entry.event_type}
                      className={
                        EVENT_BADGE_CLASSES[entry.event_type] ??
                        'inline-flex items-center rounded-md border border-border bg-[var(--bg-subtle)] px-2 py-0.5 text-xs font-medium text-foreground'
                      }
                    >
                      {formatEventLabel(entry.event_type)}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-xs truncate font-medium text-foreground">
                    {entry.filename ?? <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="max-w-sm whitespace-normal text-xs leading-relaxed text-[var(--text-secondary)]">
                    {entry.reason}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {entry.user_id ? (
                      <code
                        className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums"
                        title={entry.user_id}
                      >
                        {entry.user_id.slice(0, 8)}
                      </code>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {entry.ip_address ? (
                      <code className="font-mono text-[11px] text-muted-foreground tabular-nums">
                        {entry.ip_address}
                      </code>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        <footer className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {from}–{to} of {total}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              aria-label="Previous page"
              disabled={offset === 0 || loading}
              onClick={() => setOffset((o) => Math.max(0, o - PAGE_SIZE))}
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8"
              aria-label="Next page"
              disabled={to >= total || loading}
              onClick={() => setOffset((o) => o + PAGE_SIZE)}
            >
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </div>
        </footer>
      </section>
    </div>
  );
}
