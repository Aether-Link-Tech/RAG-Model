// /admin/audit — security audit log viewer for admins (FR-069 / AL-168)
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  PanelLeft,
  RefreshCw,
  FileX,
  ScrollText,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserX,
  X,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { GlassToolbar } from '../components/glass';
import AdminStats from '../components/AdminStats';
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
import { useRefresh } from '../hooks/useRefresh';
import { fetchAuditLog, type AuditQuery } from '../services/adminService';
import { getErrorMessage } from '../services/api';
import { formatDate, relativeTime } from '../utils/format';
import type { AuditEventType, AuditLogPage } from '../types';
import ThemeToggle from '../components/ThemeToggle';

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
  auth_login_rejected: 'Sign-in refused',
  auth_logout: 'Signed out',
  auth_signup_succeeded: 'Account created',
  account_deleted: 'Account deleted',
  user_quarantined: 'User quarantined',
  user_unquarantined: 'Quarantine lifted',
  user_wipe_completed: 'User data wiped',
  user_wipe_failed: 'User wipe failed',
  user_storage_limit_changed: 'Storage limit changed',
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

type Tone = 'danger' | 'warn' | 'success' | 'info' | 'normal';

const EVENT_TONES: Record<string, Tone> = {
  upload_rejected: 'danger',
  replace_rejected: 'danger',
  access_denied: 'danger',
  auth_login_rejected: 'danger',
  user_quarantined: 'danger',
  user_wipe_failed: 'danger',
  download_blocked: 'warn',
  user_wipe_completed: 'warn',
  document_published: 'success',
  auth_login_succeeded: 'success',
  auth_signup_succeeded: 'success',
  user_unquarantined: 'success',
  ocr_image_skipped: 'info',
  user_storage_limit_changed: 'info',
};

/** The number cards: every event, then the three kinds an admin checks first. */
const SUMMARY: { label: string; eventType: string; icon: ReactNode; tone: 'normal' | 'danger' | 'warn' }[] = [
  { label: 'All events', eventType: '', icon: <ScrollText size={19} />, tone: 'normal' },
  { label: 'Uploads rejected', eventType: 'upload_rejected', icon: <FileX size={19} />, tone: 'danger' },
  { label: 'Access denied', eventType: 'access_denied', icon: <ShieldAlert size={19} />, tone: 'warn' },
  { label: 'Sign-ins refused', eventType: 'auth_login_rejected', icon: <UserX size={19} />, tone: 'danger' },
];

const EMPTY_FILTERS: AuditQuery = { eventType: '', q: '', since: '', until: '' };

export default function AuditLogPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const [filters, setFilters] = useState<AuditQuery>(EMPTY_FILTERS);
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<AuditLogPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [counts, setCounts] = useState<(number | null)[]>(() => SUMMARY.map(() => null));

  // Each number is the total the server reports for that kind of event.
  const loadCounts = useCallback(async () => {
    const results = await Promise.allSettled(
      SUMMARY.map(({ eventType }) =>
        fetchAuditLog({ ...EMPTY_FILTERS, eventType: eventType as AuditEventType | '', limit: 1, offset: 0 }),
      ),
    );
    setCounts(results.map((result) => (result.status === 'fulfilled' ? result.value.total : null)));
  }, []);

  useEffect(() => {
    void loadCounts();
  }, [loadCounts]);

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

  const refreshAll = useCallback(() => Promise.all([load(), loadCounts()]), [load, loadCounts]);
  const [refreshing, refresh] = useRefresh(refreshAll);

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
              data-sidebar-toggle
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
              onClick={refresh}
              disabled={loading || refreshing}
            >
              <RefreshCw className={loading || refreshing ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden="true" />
              <span className="max-sm:sr-only">{refreshing ? 'Refreshing…' : 'Refresh'}</span>
            </Button>
            <ThemeToggle />
          </>
        }
      />

      <div data-snow-soft className="mx-auto w-full max-w-6xl space-y-5 px-5 py-5 pb-24 sm:px-8">
        <AdminStats
          label="Summary"
          stats={SUMMARY.map(({ label, eventType, icon, tone }, index) => ({
            label,
            icon,
            tone: counts[index] ? tone : 'normal',
            value: counts[index]?.toLocaleString() ?? '–',
            active: filters.eventType === eventType,
            onClick: () => setFilter({ eventType: eventType as AuditEventType | '' }),
          }))}
        />

        <section
          className="admin-panel"
          aria-label="Audit log"
        >
          <div className="admin-panel__tools">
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
                  className="admin-date h-9 w-[142px] tabular-nums dark:[color-scheme:dark]"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <span>To</span>
                <Input
                  type="date"
                  aria-label="To date"
                  value={filters.until}
                  onChange={(e) => setFilter({ until: e.target.value })}
                  className="admin-date h-9 w-[142px] tabular-nums dark:[color-scheme:dark]"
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
              className="m-4 mb-0 flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
              role="alert"
            >
              <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {refreshing || (loading && !page) ? (
            <div className="space-y-2.5 p-4" aria-busy="true">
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
            <div className={`admin-panel__body${loading ? ' is-loading' : ''}`}>
              <Table className="admin-table admin-table--audit">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" className="w-[155px]">
                      When
                    </TableHead>
                    <TableHead scope="col" className="w-[170px]">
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
                          className={`admin-status admin-status--${EVENT_TONES[entry.event_type] ?? 'normal'}`}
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

          <footer className="admin-panel__foot">
            <span className="tabular-nums">
              {from}–{to} of {total} · kept for 90 days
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
