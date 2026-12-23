import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  Info,
  Loader2,
  Monitor,
  Moon,
  Settings,
  ShieldCheck,
  Sun,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTheme, type ThemePreference } from '../hooks/useTheme';
import { useToast } from './Toast';
import { deleteMyAccount, deletePrivateCollection, getMe } from '../services/authService';
import type { User } from '../types';

type TabId = 'account' | 'settings';

const TABS: { id: TabId; label: string; Icon: typeof UserIcon }[] = [
  { id: 'account', label: 'Account', Icon: UserIcon },
  { id: 'settings', label: 'Settings', Icon: Settings },
];

const THEME_OPTIONS: {
  id: ThemePreference;
  label: string;
  Icon: typeof Sun;
  previewClass: string;
  barClass: string;
  dotClass: string;
}[] = [
  {
    id: 'light',
    label: 'Light',
    Icon: Sun,
    previewClass: 'bg-zinc-100 border-black/10',
    barClass: 'bg-white border-black/10',
    dotClass: 'bg-zinc-900',
  },
  {
    id: 'dark',
    label: 'Dark',
    Icon: Moon,
    previewClass: 'bg-zinc-950 border-white/10',
    barClass: 'bg-zinc-900 border-white/10',
    dotClass: 'bg-zinc-100',
  },
  {
    id: 'system',
    label: 'System',
    Icon: Monitor,
    previewClass:
      'bg-[linear-gradient(135deg,#f4f4f5_50%,#09090b_50%)] border-black/10 dark:border-white/10',
    barClass:
      'bg-[linear-gradient(135deg,#ffffff_50%,#18181b_50%)] border-black/10 dark:border-white/10',
    dotClass: 'bg-zinc-500',
  },
];

function getInitials(fullName?: string | null, email?: string | null): string {
  const cleaned = fullName?.trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }
  const fallback = email?.trim();
  if (fallback) return fallback.slice(0, 2).toUpperCase();
  return 'U';
}

function formatMemberSince(createdAt?: string): string {
  if (!createdAt) return '—';
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

interface AccountModalProps {
  open: boolean;
  initialTab: TabId;
  user: User | null;
  onClose: () => void;
}

export default function AccountModal({ open, initialTab, user, onClose }: AccountModalProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const { preference, setTheme } = useTheme();
  const [tab, setTab] = useState<TabId>(initialTab);
  const [profile, setProfile] = useState<User | null>(user);
  const [busy, setBusy] = useState<'purge' | 'delete' | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
  const themeRefs = useRef<Partial<Record<ThemePreference, HTMLButtonElement | null>>>({});

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!open) {
      setConfirmDeleteOpen(false);
      return;
    }
    getMe().then(setProfile).catch(() => setProfile(user));
  }, [open, user]);

  function handleTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIndex = 0;
    else if (e.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextTab = TABS[nextIndex].id;
    setTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  }

  function handleThemeKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % THEME_OPTIONS.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextTheme = THEME_OPTIONS[nextIndex].id;
    setTheme(nextTheme);
    themeRefs.current[nextTheme]?.focus();
  }

  async function handlePurgePrivate() {
    setBusy('purge');
    try {
      await deletePrivateCollection();
      toast.success('Private vectors cleared', 'Your private search index was removed.');
    } catch {
      toast.error('Action failed', 'Could not clear private collection.');
    } finally {
      setBusy(null);
    }
  }

  async function handleDeleteAccount() {
    setBusy('delete');
    try {
      await deleteMyAccount();
      toast.info('Account deleted', 'Your account and private data have been removed.');
      setConfirmDeleteOpen(false);
      onClose();
      navigate('/login', { replace: true });
    } catch {
      toast.error('Delete failed', 'Could not delete account.');
      setBusy(null);
    }
  }

  const active = profile ?? user;
  const displayName = active?.full_name?.trim() || 'User';
  const initials = getInitials(active?.full_name, active?.email);
  const isAdmin = active?.role === 'admin';
  const memberSince = formatMemberSince(active?.created_at);

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent className="gap-0 overflow-hidden rounded-2xl border border-black/10 bg-white/95 p-0 text-zinc-950 shadow-[0_24px_60px_rgb(0,0,0,0.18)] backdrop-blur-xl sm:max-w-[460px] dark:border-white/10 dark:bg-zinc-950/95 dark:text-zinc-50">
          <DialogHeader className="px-6 pt-5 pb-0 pe-12 text-start">
            <DialogTitle className="text-base font-semibold tracking-tight text-zinc-950 dark:text-white">
              {tab === 'account' ? 'Account & Security' : 'Settings'}
            </DialogTitle>
            <DialogDescription className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              {tab === 'account'
                ? 'Manage your profile, private vector index, and account lifecycle.'
                : 'Customize appearance and workspace preferences.'}
            </DialogDescription>
          </DialogHeader>

          {/* Monochrome pill tab switcher */}
          <div className="px-6 pt-4">
            <div
              role="tablist"
              aria-label="Account sections"
              className="inline-flex items-center gap-1 rounded-full border border-black/[0.08] bg-black/[0.03] p-1 dark:border-white/[0.08] dark:bg-white/[0.04]"
            >
              {TABS.map(({ id, label, Icon }, index) => {
                const selected = tab === id;
                return (
                  <button
                    key={id}
                    ref={(el) => { tabRefs.current[id] = el; }}
                    id={`account-modal-tab-${id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`account-modal-panel-${id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setTab(id)}
                    onKeyDown={(e) => handleTabKeyDown(e, index)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-950 dark:focus-visible:outline-white',
                      selected
                        ? 'bg-zinc-950 text-white shadow-xs dark:bg-white dark:text-zinc-950'
                        : 'text-zinc-600 hover:bg-black/[0.04] hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-white'
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="px-6 py-5">
            {tab === 'account' ? (
              <div
                id="account-modal-panel-account"
                role="tabpanel"
                aria-labelledby="account-modal-tab-account"
                className="flex flex-col gap-5"
              >
                {/* Frosted Profile Card */}
                <section
                  aria-label="Profile details"
                  className="rounded-2xl border border-black/[0.08] bg-black/[0.02] p-4 dark:border-white/[0.08] dark:bg-white/[0.03]"
                >
                  <div className="flex items-center gap-3.5">
                    <Avatar className="size-11 shrink-0 border border-black/10 bg-black/[0.05] dark:border-white/10 dark:bg-white/10">
                      <AvatarFallback className="bg-transparent text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                        {initials}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="truncate text-sm font-semibold text-zinc-950 dark:text-white">
                          {displayName}
                        </strong>
                        <span
                          className={cn(
                            'inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-none',
                            isAdmin
                              ? 'border-black/10 bg-zinc-950 text-white dark:border-white/15 dark:bg-white dark:text-zinc-950'
                              : 'border-black/10 bg-black/[0.04] text-zinc-700 dark:border-white/10 dark:bg-white/[0.06] dark:text-zinc-300'
                          )}
                        >
                          {isAdmin && <ShieldCheck className="size-3" aria-hidden="true" />}
                          {isAdmin ? 'Admin' : 'Member'}
                        </span>
                      </div>
                      <div className="truncate text-xs text-zinc-600 dark:text-zinc-400">
                        {active?.email || '—'}
                      </div>
                    </div>
                  </div>
                  <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-black/[0.07] pt-2.5 text-[11px] text-zinc-500 dark:border-white/[0.08] dark:text-zinc-400">
                    <span>Signed in with Google</span>
                    <span className="tabular-nums">Member since {memberSince}</span>
                  </div>
                </section>

                {/* Danger Zone */}
                <section aria-labelledby="account-danger-zone-heading" className="space-y-2">
                  <div className="flex items-center gap-1.5 px-0.5">
                    <AlertTriangle
                      className="size-3.5 text-red-600 dark:text-red-400"
                      aria-hidden="true"
                    />
                    <h3
                      id="account-danger-zone-heading"
                      className="text-[11px] font-semibold uppercase tracking-wider text-red-600 dark:text-red-400"
                    >
                      Danger zone
                    </h3>
                  </div>

                  <div className="divide-y divide-red-500/15 rounded-2xl border border-red-500/20 bg-red-500/[0.04]">
                    <div className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-zinc-950 dark:text-white">
                          Clear private vector index
                        </div>
                        <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                          Remove private search embeddings. Your uploaded documents remain.
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="shrink-0 rounded-full border-black/15 bg-white/80 px-3.5 text-xs font-medium text-zinc-900 shadow-none hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-700 dark:border-white/15 dark:bg-white/[0.05] dark:text-zinc-100 dark:hover:border-red-400/40 dark:hover:bg-red-500/15 dark:hover:text-red-300"
                        disabled={busy !== null}
                        onClick={handlePurgePrivate}
                      >
                        {busy === 'purge' ? (
                          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        )}
                        Clear index
                      </Button>
                    </div>

                    <div className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-zinc-950 dark:text-white">
                          Delete my account
                        </div>
                        <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                          Permanently delete your account, private files, and vector index.
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        className="shrink-0 rounded-full border border-red-500/25 bg-red-600 px-3.5 text-xs font-medium text-white shadow-none hover:bg-red-700 focus-visible:ring-red-500/35 dark:border-red-500/30 dark:bg-red-600/90 dark:hover:bg-red-500"
                        disabled={busy !== null}
                        onClick={() => setConfirmDeleteOpen(true)}
                      >
                        Delete account
                      </Button>
                    </div>
                  </div>
                </section>
              </div>
            ) : (
              <div
                id="account-modal-panel-settings"
                role="tabpanel"
                aria-labelledby="account-modal-tab-settings"
                className="flex flex-col gap-4"
              >
                <section aria-labelledby="account-appearance-heading" className="space-y-2.5">
                  <div className="space-y-0.5">
                    <h3
                      id="account-appearance-heading"
                      className="text-xs font-semibold text-zinc-950 dark:text-white"
                    >
                      Appearance
                    </h3>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Choose how the workspace looks on this device.
                    </p>
                  </div>

                  <div
                    role="radiogroup"
                    aria-label="Appearance"
                    className="grid grid-cols-3 gap-2.5"
                  >
                    {THEME_OPTIONS.map((opt, index) => {
                      const selected = preference === opt.id;
                      const Icon = opt.Icon;
                      return (
                        <button
                          key={opt.id}
                          ref={(el) => { themeRefs.current[opt.id] = el; }}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={`${opt.label} appearance`}
                          tabIndex={selected ? 0 : -1}
                          onClick={() => setTheme(opt.id)}
                          onKeyDown={(e) => handleThemeKeyDown(e, index)}
                          className={cn(
                            'group relative flex flex-col gap-2 rounded-xl border p-2.5 text-start transition-all duration-150 ease-[var(--ease)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-950 dark:focus-visible:outline-white',
                            selected
                              ? 'border-zinc-950 bg-black/[0.04] ring-1 ring-zinc-950/20 dark:border-white dark:bg-white/[0.08] dark:ring-white/20'
                              : 'border-black/[0.08] bg-black/[0.02] hover:border-black/20 hover:bg-black/[0.04] dark:border-white/[0.08] dark:bg-white/[0.02] dark:hover:border-white/20 dark:hover:bg-white/[0.05]'
                          )}
                        >
                          <div
                            aria-hidden="true"
                            className={cn(
                              'flex h-10 w-full flex-col justify-between rounded-md border p-1.5',
                              opt.previewClass
                            )}
                          >
                            <div className="flex items-center gap-1">
                              <span className={cn('size-1.5 rounded-full', opt.dotClass)} />
                              <span className="h-1 w-6 rounded-full bg-current/15" />
                            </div>
                            <div
                              className={cn('h-2.5 w-full rounded-[3px] border', opt.barClass)}
                            />
                          </div>

                          <div className="flex items-center justify-between gap-1">
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 text-xs font-semibold leading-none',
                                selected
                                  ? 'text-zinc-950 dark:text-white'
                                  : 'text-zinc-600 dark:text-zinc-400'
                              )}
                            >
                              <Icon className="size-3" aria-hidden="true" />
                              {opt.label}
                            </span>
                            {selected && (
                              <span className="inline-flex size-4 items-center justify-center rounded-full bg-zinc-950 text-white dark:bg-white dark:text-zinc-950">
                                <Check className="size-2.5 stroke-[3]" aria-hidden="true" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <div className="flex items-start gap-2.5 rounded-xl border border-black/[0.08] bg-black/[0.02] p-3 dark:border-white/[0.08] dark:bg-white/[0.03]">
                  <Info
                    className="mt-0.5 size-3.5 shrink-0 text-zinc-500 dark:text-zinc-400"
                    aria-hidden="true"
                  />
                  <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                    Account authentication is managed through Google Sign-In. Contact an administrator if you need role or account changes.
                  </p>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDeleteOpen} onOpenChange={setConfirmDeleteOpen}>
        <AlertDialogContent className="rounded-2xl border border-black/10 bg-white/95 text-zinc-950 shadow-[0_24px_60px_rgb(0,0,0,0.18)] backdrop-blur-xl sm:max-w-sm dark:border-white/10 dark:bg-zinc-950/95 dark:text-zinc-50">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-base font-semibold text-zinc-950 dark:text-white">
              Delete account?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              <span className="block">
                This permanently deletes your account, private documents, and vector index, then signs you out.
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={busy === 'delete'}
              className="rounded-full border-black/15 bg-white/80 text-zinc-900 shadow-none hover:bg-black/[0.05] dark:border-white/15 dark:bg-white/[0.05] dark:text-zinc-100 dark:hover:bg-white/10"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy === 'delete'}
              onClick={(e) => {
                e.preventDefault();
                void handleDeleteAccount();
              }}
              className="rounded-full border border-red-500/25 bg-red-600 text-white shadow-none hover:bg-red-700 dark:border-red-500/30 dark:bg-red-600/90 dark:hover:bg-red-500"
            >
              {busy === 'delete' && (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              )}
              Confirm delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
