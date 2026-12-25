// /admin/audit — security audit log viewer for admins (FR-069 / AL-168)
import { useCallback, useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { GlassToolbar } from '../components/glass';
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
import ThemeToggle from '../components/ThemeToggle';
import NewChatButton from '../components/NewChatButton';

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

const ALL_EVENT_FILTER_OPTIONS: Array<[string, string]> = [
  ...Object.entries(EVENT_LABELS),
  ...Object.entries(EXTRA_EVENT_LABELS),
];

const REASON_LABELS: Record<string, string> = {
  firebase_google_login: 'Google sign-in',
  firebase_google_signup: 'Google sign-up',
  firebase_token_invalid: 'Invalid authentication token',
  user_logout: 'User signed out',
  token_revoked: 'Session token revoked',
};

function formatEventLabel(eventType: string): string {
  if (eventType in EVENT_LABELS) return EVENT_LABELS[eventType as AuditEventType];
  if (eventType in EXTRA_EVENT_LABELS) return EXTRA_EVENT_LABELS[eventType];
  const cleaned = eventType.replace(/[_-]+/g, ' ').trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : 'Unknown event';
}

function formatReasonLabel(reason: string): string {
  const trimmed = reason.trim();
  if (!trimmed) return '—';
  if (trimmed in REASON_LABELS) return REASON_LABELS[trimmed];
  // Humanize raw snake_case identifiers while preserving normal sentences untouched.
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(trimmed)) {
    const words = trimmed.replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return trimmed;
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

const EMPTY_FILTERS: AuditQuery = { eventType: '', q: '', since: '', until: '' };

export default function AuditLogPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const [filters, setFilters] = useState<AuditQuery>(EMPTY_FILTERS);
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

  function clearAllFilters() {
    setSearch('');
    setOffset(0);
    setFilters(EMPTY_FILTERS);
  }

  const hasActiveFilters = Boolean(search || filters.eventType || filters.since || filters.until);
  const total = page?.total ?? 0;
  const from = total ? offset + 1 : 0;
  const to = Math.min(offset + PAGE_SIZE, total);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <GlassToolbar
        className="top-0 rounded-none border-x-0 border-t-0 bg-card/95 px-4 shadow-none sm:px-6 lg:px-8"
        left={
          <>
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-8 rounded-lg"
              aria-label="Toggle sidebar"
              onClick={() => outlet?.toggleSidebar()}
            >
              <PanelLeft className="size-4" aria-hidden="true" />
            </Button>
            <div className="flex min-w-0 items-center gap-2.5">
              <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
                Audit log
              </h1>
              {page && (
                <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                  {total} {total === 1 ? 'entry' : 'entries'}
                </span>
              )}
            </div>
          </>
        }
        right={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-lg"
              onClick={() => void load()}
              disabled={loading}
            >
              <RefreshCw className={loading ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <NewChatButton />
            <ThemeToggle />
          </>
        }
      />

      <div data-snow-soft className="mx-auto w-full max-w-6xl space-y-5 px-5 py-5 sm:px-8">
        <p className="text-sm text-muted-foreground fade-up">
          Rejected uploads, blocked downloads, sign-ins, and denied actions. Entries are kept for 90 days.
        </p>

        <section
          className="panel card-in space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5"
          aria-label="Audit log"
        >
          <div className="flex flex-wrap items-center gap-2.5 border-b border-border pb-3.5">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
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

            <div className="relative inline-flex items-center">
              <select
                aria-label="Event type"
                value={filters.eventType}
                onChange={(e) => setFilter({ eventType: e.target.value as AuditEventType | '' })}
                className="h-9 appearance-none rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
              >
                <option value="" className="bg-card text-foreground">
                  All events
                </option>
                {ALL_EVENT_FILTER_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value} className="bg-card text-foreground">
                    {label}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={14}
                className="pointer-events-none absolute right-2.5 text-muted-foreground"
                aria-hidden="true"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:ml-auto">
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <span>From</span>
                <Input
                  type="date"
                  aria-label="From date"
                  value={filters.since}
                  onChange={(e) => setFilter({ since: e.target.value })}
                  className="h-9 w-[142px] tabular-nums dark:[color-scheme:dark]"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <span>To</span>
                <Input
                  type="date"
                  aria-label="To date"
                  value={filters.until}
                  onChange={(e) => setFilter({ until: e.target.value })}
                  className="h-9 w-[142px] tabular-nums dark:[color-scheme:dark]"
                />
              </label>
              {hasActiveFilters && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={clearAllFilters}
                  className="h-9 px-2.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <X size={14} aria-hidden="true" />
                  <span>Clear</span>
                </Button>
              )}
            </div>
          </div>

          {error && (
            <div
              className="flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
              role="alert"
            >
              <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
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
            <div className="-mx-1 overflow-x-auto px-1">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" className="w-[155px]">
                      When
                    </TableHead>
                    <TableHead scope="col" className="w-[150px]">
                      Event
                    </TableHead>
                    <TableHead scope="col" className="w-[180px]">
                      File
                    </TableHead>
                    <TableHead scope="col">Reason</TableHead>
                    <TableHead scope="col" className="w-[100px]">
                      User
                    </TableHead>
                    <TableHead scope="col" className="w-[125px]">
                      IP address
                    </TableHead>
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
                      <TableCell
                        className="max-w-[180px] truncate font-medium text-foreground"
                        title={entry.filename ?? undefined}
                      >
                        {entry.filename ?? <span className="text-muted-foreground">—</span>}
                      </TableCell>
                      <TableCell
                        className="max-w-[280px] whitespace-normal text-xs leading-relaxed text-[var(--text-secondary)]"
                        title={entry.reason}
                      >
                        {formatReasonLabel(entry.reason)}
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
            </div>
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
    </div>
  );
}
