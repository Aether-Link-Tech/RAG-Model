// /admin/users — per-user health dashboard for admins (FR-076 / AL-273)
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  HardDrive,
  Info,
  PanelLeft,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { GlassToolbar } from '../components/glass';
import ConfirmActionDialog from '../components/ConfirmActionDialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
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
import { useSession } from '../hooks/useSession';
import { fetchUserHealth, setStorageLimit, unquarantineUser, wipeUser } from '../services/adminService';
import { getErrorMessage } from '../services/api';
import { formatBytes, formatDate, formatMegabytes, relativeTime } from '../utils/format';
import type { AdminUserAction, UserHealth, UserHealthReport, WipeSummary } from '../types';
import ThemeToggle from '../components/ThemeToggle';

const PAGE_SIZE = 25;
const MB = 1024 * 1024;
// Same range the backend accepts for a per-user storage limit (AL-351): 1 MB to 1 TB.
const LIMIT_MIN_MB = 1;
const LIMIT_MAX_MB = 1024 * 1024;

type WipeCount =
  | 'documents_deleted'
  | 'collections_deleted'
  | 'conversations_deleted'
  | 'public_files_deleted'
  | 'public_vectors_deleted';

// One readable line per non-zero count, e.g. "12 documents".
const WIPE_LINES: { key: WipeCount; one: string; many: string }[] = [
  { key: 'documents_deleted', one: 'document', many: 'documents' },
  { key: 'collections_deleted', one: 'collection', many: 'collections' },
  { key: 'conversations_deleted', one: 'conversation', many: 'conversations' },
  { key: 'public_files_deleted', one: 'public file', many: 'public files' },
  { key: 'public_vectors_deleted', one: 'public search entry', many: 'public search entries' },
];

function describeWipe(summary: WipeSummary): string[] {
  const lines = WIPE_LINES.flatMap(({ key, one, many }) => {
    const count = summary[key];
    return count > 0 ? [`${count.toLocaleString()} ${count === 1 ? one : many}`] : [];
  });
  if (summary.private_storage_deleted) lines.push('private file storage');
  if (summary.private_collection_deleted) lines.push('private search index');
  return lines;
}

type ActionResult =
  | { action: 'wipe'; email: string; summary: WipeSummary }
  | { action: 'unquarantine'; email: string }
  | { action: 'storage-limit'; email: string; limitBytes: number; isDefault: boolean };

type SortKey = 'user' | 'status' | 'documents' | 'storage' | 'activity';
type SortDir = 'asc' | 'desc';
type StatusFilter = 'all' | 'active' | 'quarantined';
type RoleFilter = 'all' | 'admin' | 'user';

// Two letters for the avatar: from the name when known, otherwise from the email's letters.
function initialsOf(user: UserHealth): string {
  const words = (user.full_name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (user.full_name ?? user.email).replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase() || '?';
}

const COLUMNS: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: 'user', label: 'User' },
  { key: 'status', label: 'Status' },
  { key: 'documents', label: 'Documents', numeric: true },
  { key: 'storage', label: 'Storage', numeric: true },
  { key: 'activity', label: 'Last activity' },
];

// Value each column sorts by; null means "no data" and always sorts last.
function sortValue(row: UserHealth, key: SortKey): string | number | null {
  switch (key) {
    case 'user':
      return row.email.toLowerCase();
    case 'status':
      if (row.quarantined) return 0;
      return row.status === 'active' ? 1 : null;
    case 'documents':
      return row.document_count;
    case 'storage':
      return row.storage_bytes;
    case 'activity':
      return row.last_activity ? new Date(row.last_activity).getTime() : null;
  }
}

function compareRows(a: UserHealth, b: UserHealth, key: SortKey, dir: SortDir): number {
  const va = sortValue(a, key);
  const vb = sortValue(b, key);
  if (va === null || vb === null) {
    if (va !== vb) return va === null ? 1 : -1;
  } else if (va !== vb) {
    const order = va < vb ? -1 : 1;
    return dir === 'asc' ? order : -order;
  }
  return a.email.localeCompare(b.email);
}

export default function UserHealthPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const [report, setReport] = useState<UserHealthReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadedAt, setLoadedAt] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  // Quarantined accounts come first by default so they're seen straight away.
  const [sort, setSort] = useState<{ key: SortKey; dir: SortDir }>({ key: 'status', dir: 'asc' });
  const [page, setPage] = useState(0);

  // AL-274: action waiting for confirmation.
  const { user: me } = useSession();
  const [pending, setPending] = useState<{ action: AdminUserAction; user: UserHealth } | null>(null);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  // AL-351: storage limit form, in whole MB.
  const [limitMb, setLimitMb] = useState('');
  const [useDefaultLimit, setUseDefaultLimit] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setReport(await fetchUserHealth());
      setLoadedAt(new Date().toISOString());
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load user health.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Any change to the filters or sort starts again from the first page.
  useEffect(() => setPage(0), [search, statusFilter, roleFilter, sort]);

  const users = report?.users ?? [];
  const metrics = report?.metricsAvailable ?? true;

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return users
      .filter((u) => !term || u.email.toLowerCase().includes(term) || (u.full_name ?? '').toLowerCase().includes(term))
      .filter((u) => statusFilter === 'all' || (statusFilter === 'quarantined' ? u.quarantined : !u.quarantined && u.status === 'active'))
      .filter((u) => roleFilter === 'all' || u.role === roleFilter)
      .sort((a, b) => compareRows(a, b, sort.key, sort.dir));
  }, [users, search, statusFilter, roleFilter, sort]);

  const totals = useMemo(
    () => ({
      quarantined: users.filter((u) => u.quarantined).length,
      documents: users.reduce((sum, u) => sum + (u.document_count ?? 0), 0),
      storage: users.reduce((sum, u) => sum + (u.storage_bytes ?? 0), 0),
    }),
    [users],
  );

  function openAction(action: AdminUserAction, user: UserHealth) {
    setActionError('');
    if (action === 'storage-limit') {
      setUseDefaultLimit(user.storage_limit_is_default ?? true);
      setLimitMb(user.storage_limit_bytes ? String(Math.round(user.storage_limit_bytes / MB)) : '');
    }
    setPending({ action, user });
  }

  function closeAction() {
    if (!acting) setPending(null);
  }

  async function confirmAction() {
    if (!pending) return;
    const limitBytes = useDefaultLimit ? null : Number(limitMb) * MB;
    if (pending.action === 'storage-limit' && !useDefaultLimit) {
      const mb = Number(limitMb);
      if (!Number.isInteger(mb) || mb < LIMIT_MIN_MB || mb > LIMIT_MAX_MB) {
        setActionError(`Enter a whole number of MB from ${LIMIT_MIN_MB} to ${LIMIT_MAX_MB.toLocaleString()}.`);
        return;
      }
    }
    setActing(true);
    setActionError('');
    try {
      const { email } = pending.user;
      if (pending.action === 'wipe') {
        const summary = await wipeUser(pending.user.id);
        setResult({ action: 'wipe', email, summary });
      } else if (pending.action === 'storage-limit') {
        const saved = await setStorageLimit(pending.user.id, limitBytes);
        setResult({
          action: 'storage-limit',
          email,
          limitBytes: saved.storage_limit_bytes,
          isDefault: saved.storage_limit_is_default,
        });
      } else {
        await unquarantineUser(pending.user.id);
        setResult({ action: 'unquarantine', email });
      }
      setPending(null);
      await load();
    } catch (err) {
      const fallback = {
        wipe: 'Could not wipe this user.',
        unquarantine: 'Could not lift the quarantine.',
        'storage-limit': 'Could not change the storage limit.',
      }[pending.action];
      setActionError(getErrorMessage(err, fallback));
    } finally {
      setActing(false);
    }
  }

  function toggleSort(key: SortKey, numeric?: boolean) {
    setSort((current) =>
      current.key === key
        ? { key, dir: current.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: numeric || key === 'activity' ? 'desc' : 'asc' },
    );
  }

  function clearAllFilters() {
    setSearch('');
    setStatusFilter('all');
    setRoleFilter('all');
  }

  const total = visible.length;
  const from = total ? page * PAGE_SIZE + 1 : 0;
  const to = Math.min((page + 1) * PAGE_SIZE, total);
  const rows = visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const filtered = Boolean(search.trim()) || statusFilter !== 'all' || roleFilter !== 'all';
  const hasQuarantined = metrics && totals.quarantined > 0;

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
                User health
              </h1>
              {report && (
                <span className="inline-flex items-center rounded-full border border-border bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                  {users.length} {users.length === 1 ? 'user' : 'users'}
                </span>
              )}
            </div>
          </>
        }
        right={
          <>
            {loadedAt && !loading && (
              <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
                Updated {relativeTime(loadedAt)}
              </span>
            )}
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
            <ThemeToggle />
          </>
        }
      />

      <div data-snow-soft className="mx-auto w-full max-w-6xl space-y-5 px-5 py-5 sm:px-8">
        <p className="text-sm text-muted-foreground fade-up">
          Account status, documents, and storage for every user. Quarantined accounts are highlighted.
        </p>

        <section className="rounded-xl border border-border bg-card" aria-label="Summary">
          <div className="grid grid-cols-2 divide-y divide-border md:grid-cols-4 md:divide-x md:divide-y-0">
            <div className="flex flex-col justify-center gap-1 px-5 py-3.5">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Users
              </span>
              <strong
                className="text-xl font-semibold tracking-tight text-foreground tabular-nums"
                data-testid="stat-Users"
              >
                {report ? users.length.toLocaleString() : '–'}
              </strong>
            </div>

            <div className="flex flex-col justify-center gap-1 border-l border-border px-5 py-3.5 md:border-l-0">
              <span className="flex items-center gap-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                <span
                  className={`size-2 rounded-full ${
                    hasQuarantined ? 'bg-[var(--danger-solid)]' : 'bg-muted-foreground/35'
                  }`}
                  aria-hidden="true"
                />
                Quarantined
              </span>
              <strong
                className={`text-xl font-semibold tracking-tight tabular-nums ${
                  hasQuarantined ? 'text-[var(--danger)]' : 'text-foreground'
                }`}
                data-testid="stat-Quarantined"
              >
                {report ? (metrics ? totals.quarantined.toLocaleString() : '–') : '–'}
              </strong>
            </div>

            <div className="flex flex-col justify-center gap-1 px-5 py-3.5">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Documents
              </span>
              <strong
                className="text-xl font-semibold tracking-tight text-foreground tabular-nums"
                data-testid="stat-Documents"
              >
                {report ? (metrics ? totals.documents.toLocaleString() : '–') : '–'}
              </strong>
            </div>

            <div className="flex flex-col justify-center gap-1 border-l border-border px-5 py-3.5 md:border-l-0">
              <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                Storage used
              </span>
              <strong
                className="text-xl font-semibold tracking-tight text-foreground tabular-nums"
                data-testid="stat-Storage used"
              >
                {report ? (metrics ? formatMegabytes(totals.storage) : '–') : '–'}
              </strong>
            </div>
          </div>
        </section>

        <section
          className="panel card-in space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5"
          aria-label="User health"
        >
          <div className="flex flex-wrap items-center gap-2.5 border-b border-border pb-3.5">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                type="search"
                placeholder="Search by email or name"
                aria-label="Search users"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 pl-9"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:ml-auto">
              <div className="relative inline-flex items-center">
                <select
                  aria-label="Status"
                  value={statusFilter}
                  disabled={!metrics}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="h-9 appearance-none rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
                >
                  <option value="all" className="bg-card text-foreground">
                    All statuses
                  </option>
                  <option value="active" className="bg-card text-foreground">
                    Active
                  </option>
                  <option value="quarantined" className="bg-card text-foreground">
                    Quarantined
                  </option>
                </select>
                <ChevronDown
                  size={14}
                  className="pointer-events-none absolute right-2.5 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>

              <div className="relative inline-flex items-center">
                <select
                  aria-label="Role"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value as RoleFilter)}
                  className="h-9 appearance-none rounded-md border border-input bg-transparent py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                >
                  <option value="all" className="bg-card text-foreground">
                    All roles
                  </option>
                  <option value="admin" className="bg-card text-foreground">
                    Admins
                  </option>
                  <option value="user" className="bg-card text-foreground">
                    Users
                  </option>
                </select>
                <ChevronDown
                  size={14}
                  className="pointer-events-none absolute right-2.5 text-muted-foreground"
                  aria-hidden="true"
                />
              </div>

              {filtered && (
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

          {!metrics && (
            <div
              className="flex items-start gap-2.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
              role="status"
            >
              <Info className="mt-0.5 size-4 shrink-0 text-[var(--accent-text)]" aria-hidden="true" />
              <span>
                Showing accounts only. Status, documents, storage and activity appear once the health endpoint
                (<code>GET /admin/users/health</code>, AL-272) is available.
              </span>
            </div>
          )}

          {result && (
            <div
              className="flex items-start justify-between gap-3 rounded-lg border border-[var(--success-border)] bg-[var(--success-bg)] px-3.5 py-2.5 text-sm text-[var(--success)]"
              role="status"
              data-testid="action-result"
            >
              <div className="flex items-start gap-2">
                <CircleCheck size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <div>
                  {result.action === 'wipe' ? (
                    <>
                      <strong>Wiped all data for {result.email}.</strong>
                      {result.summary.is_retry && <span> An earlier wipe had stopped; it is now complete.</span>}
                      {!result.summary.already_clean && describeWipe(result.summary).length > 0 ? (
                        <ul className="mt-1 list-disc pl-5 text-xs">
                          {describeWipe(result.summary).map((line) => (
                            <li key={line}>Removed {line}</li>
                          ))}
                        </ul>
                      ) : (
                        <span> Nothing to remove: this user had no stored data.</span>
                      )}
                    </>
                  ) : result.action === 'storage-limit' ? (
                    <strong>
                      Storage limit for {result.email} is now{' '}
                      {result.limitBytes > 0 ? formatBytes(result.limitBytes) : 'unlimited'}
                      {result.isDefault ? ' (the default)' : ''}.
                    </strong>
                  ) : (
                    <strong>Quarantine lifted for {result.email}. They can sign in again.</strong>
                  )}
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-[var(--success)] hover:bg-[var(--success-bg)] hover:text-[var(--success)]"
                aria-label="Dismiss"
                onClick={() => setResult(null)}
              >
                <X size={15} />
              </Button>
            </div>
          )}

          {error && (
            <div
              className="flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-sm text-[var(--danger)]"
              role="alert"
            >
              <TriangleAlert size={16} className="shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {loading && !report ? (
            <div className="space-y-2.5" aria-busy="true">
              {Array.from({ length: 6 }, (_, i) => (
                <ContentSkeleton key={i} className="h-11 w-full rounded-md" />
              ))}
            </div>
          ) : report && rows.length === 0 ? (
            <div className="empty-state">
              <span className="empty-state__icon">
                <ShieldCheck size={28} aria-hidden="true" />
              </span>
              <h3>{filtered ? 'No matching users' : 'No users yet'}</h3>
              <p>{filtered ? 'Try another search or clear the filters.' : 'Accounts appear here once people sign up.'}</p>
            </div>
          ) : report ? (
            <div className="-mx-1 overflow-x-auto px-1">
              <Table>
                <TableHeader>
                  <TableRow>
                    {COLUMNS.map(({ key, label, numeric }) => {
                      const active = sort.key === key;
                      const SortIcon = active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
                      return (
                        <TableHead
                          key={key}
                          scope="col"
                          numeric={numeric}
                          aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                          className={
                            key === 'user'
                              ? 'min-w-[230px]'
                              : key === 'status'
                                ? 'w-[130px]'
                                : key === 'documents'
                                  ? 'w-[115px]'
                                  : key === 'storage'
                                    ? 'w-[115px]'
                                    : 'w-[155px]'
                          }
                        >
                          <button
                            type="button"
                            onClick={() => toggleSort(key, numeric)}
                            className={`inline-flex items-center gap-1 rounded px-1 py-0.5 whitespace-nowrap transition-colors hover:text-foreground ${
                              active ? 'font-semibold text-[var(--accent-text)]' : 'text-muted-foreground'
                            }`}
                          >
                            {label} <SortIcon size={13} aria-hidden="true" />
                          </button>
                        </TableHead>
                      );
                    })}
                    <TableHead scope="col" className="w-[1%] whitespace-nowrap text-end">
                      Actions
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((user) => (
                    <TableRow
                      key={user.id}
                      data-testid="health-row"
                      className={user.quarantined ? 'is-quarantined bg-[var(--danger-bg)]/40' : undefined}
                    >
                      <TableCell className="max-w-[300px]">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Avatar className="size-8 shrink-0 border border-[var(--accent-border)]">
                            <AvatarFallback className="bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-text)]">
                              {initialsOf(user)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-foreground" title={user.email}>
                              {user.email}
                            </div>
                            <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span className="truncate">{user.full_name ?? 'No name'}</span>
                              {user.role === 'admin' ? (
                                <span className="inline-flex shrink-0 items-center rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-px text-[10px] font-medium leading-tight text-[var(--accent-text)]">
                                  Admin
                                </span>
                              ) : (
                                <span className="shrink-0">· User</span>
                              )}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {user.quarantined ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2 py-0.5 text-xs font-medium text-[var(--danger)]">
                            <ShieldAlert size={12} aria-hidden="true" /> Quarantined
                          </span>
                        ) : user.status === 'active' ? (
                          <span className="inline-flex items-center rounded-md border border-[var(--success-border)] bg-[var(--success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--success)]">
                            Active
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell numeric className="whitespace-nowrap tabular-nums text-foreground">
                        {user.document_count?.toLocaleString() ?? (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell numeric className="whitespace-nowrap">
                        {user.storage_bytes === null ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <span className="font-mono text-xs tabular-nums text-foreground">
                            {formatMegabytes(user.storage_bytes)}
                          </span>
                        )}
                        {user.storage_limit_bytes !== null && (
                          <small className="block text-[11px] text-muted-foreground tabular-nums" data-testid="storage-limit">
                            of {user.storage_limit_bytes > 0 ? formatBytes(user.storage_limit_bytes) : 'unlimited'}
                            {user.storage_limit_is_default === false ? ' · custom' : ''}
                          </small>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {user.last_activity ? (
                          <span title={formatDate(user.last_activity)}>
                            <span className="block text-xs font-medium text-foreground tabular-nums">
                              {relativeTime(user.last_activity)}
                            </span>
                            <small className="text-[11px] text-muted-foreground tabular-nums">
                              {formatDate(user.last_activity)}
                            </small>
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">{metrics ? 'Never' : '—'}</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          {user.storage_limit_bytes !== null && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 px-2.5 text-xs"
                              onClick={() => openAction('storage-limit', user)}
                              aria-label={`Change storage limit for ${user.email}`}
                            >
                              <HardDrive size={13} aria-hidden="true" /> Storage limit
                            </Button>
                          )}
                          {user.quarantined && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 px-2.5 text-xs"
                              onClick={() => openAction('unquarantine', user)}
                            >
                              <ShieldOff size={13} aria-hidden="true" /> Un-quarantine
                            </Button>
                          )}
                          {user.id !== me?.id && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 border-[var(--danger-border)] bg-transparent px-2.5 text-xs text-[var(--danger)] shadow-none hover:border-[var(--danger-solid)] hover:bg-[var(--danger-solid)] hover:text-white"
                              onClick={() => openAction('wipe', user)}
                              aria-label={`Wipe data for ${user.email}`}
                            >
                              <Trash2 size={13} aria-hidden="true" /> Wipe data
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}

          {report && total > 0 && (
            <footer className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {from}–{to} of {total} {total === 1 ? 'user' : 'users'}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-8"
                  aria-label="Previous page"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  <ChevronLeft size={16} aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-8"
                  aria-label="Next page"
                  disabled={to >= total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  <ChevronRight size={16} aria-hidden="true" />
                </Button>
              </div>
            </footer>
          )}
        </section>

        <ConfirmActionDialog
          open={pending?.action === 'wipe'}
          tone="danger"
          icon={<Trash2 size={20} />}
          title={`Wipe all data for ${pending?.user.email ?? ''}?`}
          confirmLabel="Wipe permanently"
          busyLabel="Wiping"
          confirmText={pending?.user.email}
          busy={acting}
          error={actionError}
          onConfirm={() => void confirmAction()}
          onCancel={closeAction}
        >
          <p>
            This deletes every document, file, search index entry and conversation this user owns. Other users are not
            affected. This cannot be undone.
          </p>
        </ConfirmActionDialog>

        <ConfirmActionDialog
          open={pending?.action === 'unquarantine'}
          icon={<ShieldOff size={20} />}
          title={`Lift quarantine for ${pending?.user.email ?? ''}?`}
          confirmLabel="Un-quarantine"
          busyLabel="Updating"
          busy={acting}
          error={actionError}
          onConfirm={() => void confirmAction()}
          onCancel={closeAction}
        >
          <p>The user will be able to sign in and upload again. Only do this after you have reviewed the account.</p>
        </ConfirmActionDialog>

        <ConfirmActionDialog
          open={pending?.action === 'storage-limit'}
          icon={<HardDrive size={20} />}
          title={`Storage limit for ${pending?.user.email ?? ''}`}
          confirmLabel="Save limit"
          busyLabel="Saving"
          busy={acting}
          error={actionError}
          onConfirm={() => void confirmAction()}
          onCancel={closeAction}
        >
          <p>
            Currently using {formatMegabytes(pending?.user.storage_bytes ?? 0)}. A lower limit never deletes files; the
            user just cannot upload more until they are under it.
          </p>
          <label className="my-3 flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={useDefaultLimit}
              onChange={(e) => setUseDefaultLimit(e.target.checked)}
            />
            Use the default limit
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted-foreground">Limit in MB</span>
            <Input
              type="number"
              inputMode="numeric"
              min={LIMIT_MIN_MB}
              max={LIMIT_MAX_MB}
              step={1}
              value={limitMb}
              disabled={useDefaultLimit}
              onChange={(e) => setLimitMb(e.target.value)}
              aria-label="Limit in MB"
              className="h-9"
            />
          </label>
        </ConfirmActionDialog>
      </div>
    </div>
  );
}
