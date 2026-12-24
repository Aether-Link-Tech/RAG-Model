import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { splitPinned, usePinnedChats } from '../hooks/usePinnedChats';
import AetherMark from './AetherMark';
import {
  Activity,
  Bell,
  ChevronDown,
  ChevronRight,
  Database,
  FileText,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  ShieldAlert,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import LiveSearchResults from './LiveSearchResults';
import { LIVE_SEARCH_MIN_CHARS, useLiveSearch } from '../hooks/useLiveSearch';
import type { Collection, ConversationSummary, UploadCheckResponse, User } from '../types';
import { formatBytes } from '../utils/format';

const LIVE_RESULTS_ID = 'live-search-results';

const RING_COLORS = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ef4444'];

interface WorkspaceSidebarProps {
  user: User | null;
  collections: Collection[];
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  quota: UploadCheckResponse | null;
  busyDocsCount: number;
  failedDocsCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  onOpenAccount: (tab: 'account' | 'settings') => void;
  onLogout: () => void;
  /** Hide the sidebar (desktop) or close it (mobile). */
  onCollapse?: () => void;
  /** Snow is on: the logo wears a little snow too. */
  snowOn?: boolean;
}

export default function WorkspaceSidebar({
  user,
  collections,
  conversations,
  activeConversationId,
  quota,
  busyDocsCount,
  failedDocsCount,
  mobileOpen,
  onCloseMobile,
  onNewChat,
  onSelectConversation,
  onDeleteConversation,
  onOpenAccount,
  onLogout,
  onCollapse,
  snowOn = false,
}: WorkspaceSidebarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const isChatRoute = location.pathname.startsWith('/chat');
  const isDocsRoute = location.pathname.startsWith('/documents');
  const isAdminRoute = location.pathname.startsWith('/admin');
  const [historyOpen, setHistoryOpen] = useState(isChatRoute);
  const [collectionsOpen, setCollectionsOpen] = useState(isDocsRoute);
  const [menuOpen, setMenuOpen] = useState(false);
  const footerRef = useRef<HTMLDivElement>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);

  // Close the account menu on a click outside it, or with Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (footerRef.current && !footerRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // Close it when the page changes too.
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    setAvatarFailed(false);
  }, [user?.avatar_url]);

  // Adapt expanded sidebar sections to the active page context.
  useEffect(() => {
    if (isAdminRoute) {
      setHistoryOpen(false);
      setCollectionsOpen(false);
    } else if (isChatRoute) {
      setHistoryOpen(true);
      setCollectionsOpen(false);
    } else if (isDocsRoute) {
      setCollectionsOpen(true);
      setHistoryOpen(false);
    }
  }, [isAdminRoute, isChatRoute, isDocsRoute]);
  // FR-097: the same box also searches inside the user's own and public documents.
  const live = useLiveSearch(query);
  const showLive = query.trim().length >= LIVE_SEARCH_MIN_CHARS;

  // `/` shortcut focuses sidebar search when not typing in another input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const q = query.trim().toLowerCase();
  const filteredConversations = q
    ? conversations.filter((c) => c.title.toLowerCase().includes(q))
    : conversations;
  const { pinned, togglePin } = usePinnedChats(user?.id);
  const { pinnedItems, others } = splitPinned(filteredConversations, pinned);
  // The sidebar shows the latest chats; "View all chats" opens the full list.
  const SIDEBAR_CHAT_LIMIT = 30;
  const recentItems = others.slice(0, SIDEBAR_CHAT_LIMIT);

  const renderChat = (c: ConversationSummary, isPinned: boolean) => {
    const active = location.pathname === '/chat' && activeConversationId === c.id;
    const title = c.title || 'Untitled chat';
    return (
      <div
        key={c.id}
        className={`ws-thread-row${active ? ' ws-thread-row--active' : ''}${isPinned ? ' ws-thread-row--pinned' : ''}`}
      >
        <button
          type="button"
          className="ws-thread-row__btn"
          title={title}
          onClick={() => {
            onSelectConversation(c.id);
            onCloseMobile();
          }}
        >
          {isPinned && <Pin size={11} className="ws-thread-row__pin-mark" aria-hidden="true" />}
          <span className="ws-thread-row__title">{title}</span>
        </button>
        <button
          type="button"
          className="ws-thread-row__action"
          aria-label={isPinned ? `Unpin ${title}` : `Pin ${title}`}
          title={isPinned ? 'Unpin' : 'Pin to top'}
          onClick={(e) => {
            e.stopPropagation();
            togglePin(c.id);
          }}
        >
          {isPinned ? <PinOff size={13} /> : <Pin size={13} />}
        </button>
        <button
          type="button"
          className="ws-thread-row__action ws-thread-row__del"
          aria-label={`Delete ${title}`}
          title="Delete"
          onClick={(e) => {
            e.stopPropagation();
            onDeleteConversation(c.id);
          }}
        >
          <Trash2 size={13} />
        </button>
      </div>
    );
  };
  const filteredCollections = q
    ? collections.filter((c) => c.name.toLowerCase().includes(q))
    : collections;

  const initials = (user?.full_name?.trim() || user?.email || '?').slice(0, 2).toUpperCase();
  const displayName = user?.full_name?.trim() || user?.email || 'Account';
  const avatar = (size: 'sm' | 'lg') =>
    user?.avatar_url && !avatarFailed ? (
      <img
        src={user.avatar_url}
        alt=""
        className={`ws-avatar ws-avatar--img${size === 'lg' ? ' ws-avatar--lg' : ''}`}
        referrerPolicy="no-referrer"
        onError={() => setAvatarFailed(true)}
      />
    ) : (
      <span className={`ws-avatar${size === 'lg' ? ' ws-avatar--lg' : ''}`} aria-hidden="true">
        {initials}
      </span>
    );
  const rawStoragePct =
    quota && quota.storage_limit > 0
      ? Math.min(100, Math.max(0, (quota.storage_used / quota.storage_limit) * 100))
      : 0;
  const storagePct = Math.round(rawStoragePct);
  const storageBarWidth =
    quota && quota.storage_used > 0 ? Math.max(2, rawStoragePct) : 0;
  const storagePctLabel =
    quota && quota.storage_used > 0 && rawStoragePct < 1 ? '<1%' : `${storagePct}%`;
  const storageTone =
    storagePct >= 90 ? 'danger' : storagePct >= 75 ? 'warn' : 'normal';

  return (
    <>
      {mobileOpen && <div className="ws-backdrop" onClick={onCloseMobile} aria-hidden="true" />}
      <aside className={`ws-sidebar${mobileOpen ? ' ws-sidebar--open' : ''}`} aria-label="Workspace navigation">
        {/* Header */}
        <div className="ws-sidebar__header">
          <Link to="/chat" className="ws-sidebar__brand" onClick={onCloseMobile}>
            <AetherMark size={30} snowing={snowOn} />
            <span>Aether Link</span>
          </Link>
          <button
            type="button"
            className="ws-icon-btn"
            title={
              failedDocsCount > 0
                ? `${failedDocsCount} document(s) failed`
                : busyDocsCount > 0
                  ? `${busyDocsCount} document(s) processing`
                  : 'All documents healthy'
            }
            onClick={() => {
              navigate('/documents');
              onCloseMobile();
            }}
          >
            <Bell size={16} aria-hidden="true" />
            {(busyDocsCount > 0 || failedDocsCount > 0) && <span className="ws-icon-btn__dot" />}
          </button>
          {onCollapse && (
            <button
              type="button"
              className="ws-icon-btn"
              aria-label="Hide sidebar"
              title="Hide sidebar"
              onClick={onCollapse}
            >
              <PanelLeftClose size={16} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Search */}
        <label className="ws-search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && showLive) {
                const first = document.querySelector<HTMLButtonElement>(`#${LIVE_RESULTS_ID} button`);
                if (first) {
                  e.preventDefault();
                  first.focus();
                }
              } else if (e.key === 'Escape' && query) {
                e.preventDefault();
                setQuery('');
              }
            }}
            placeholder="Search documents & chats..."
            aria-label="Search in documents and chats"
            aria-controls={showLive ? LIVE_RESULTS_ID : undefined}
          />
          <kbd>/</kbd>
        </label>

        {/* Scrollable Navigation */}
        <div className="ws-sidebar__scroll">
          {showLive && (
            <LiveSearchResults
              id={LIVE_RESULTS_ID}
              search={live}
              onExitTop={() => searchRef.current?.focus()}
              onEscape={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              onOpened={onCloseMobile}
            />
          )}
          <div className="ws-nav-group">
            <div className="ws-nav-label">Workspace</div>

            <button
              type="button"
              className="ws-nav-item ws-nav-item--accent"
              onClick={() => {
                onNewChat();
                onCloseMobile();
              }}
            >
              <span className="ws-nav-item__left">
                <Plus size={16} aria-hidden="true" />
                <span className="ws-nav-item__text">New Chat</span>
              </span>
            </button>

            <Link
              to="/documents"
              className={`ws-nav-item${isDocsRoute ? ' ws-nav-item--active' : ''}`}
              onClick={() => {
                onCloseMobile();
              }}
            >
              <span className="ws-nav-item__left">
                <FileText size={16} aria-hidden="true" />
                <span className="ws-nav-item__text">My Documents</span>
              </span>
            </Link>

            <button
              type="button"
              className="ws-nav-item"
              onClick={() => setHistoryOpen((v) => !v)}
              aria-expanded={historyOpen}
            >
              <span className="ws-nav-item__left">
                <MessageSquare size={16} aria-hidden="true" />
                <span className="ws-nav-item__text">Chat History</span>
              </span>
              {historyOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>

            {historyOpen && (
              <div className="ws-history">
                {filteredConversations.length === 0 ? (
                  <div className="ws-history__empty">{q ? 'No matching chats' : 'No past conversations'}</div>
                ) : (
                  <div className="ws-history__scroll">
                    {pinnedItems.length > 0 && (
                      <>
                        <div className="ws-history__label">Pinned</div>
                        {pinnedItems.map((c) => renderChat(c, true))}
                        {recentItems.length > 0 && <div className="ws-history__label">Recent</div>}
                      </>
                    )}
                    {recentItems.map((c) => renderChat(c, false))}
                  </div>
                )}
                {conversations.length > 0 && (
                  <Link
                    to="/chats"
                    className={`ws-history__all${location.pathname === '/chats' ? ' is-active' : ''}`}
                    onClick={onCloseMobile}
                  >
                    View all chats
                    <span className="ws-history__count">{conversations.length}</span>
                  </Link>
                )}
              </div>
            )}
          </div>

          {/* Admin Section (separated from Workspace, visible only to admins) */}
          {user?.role === 'admin' && (
            <div className="ws-nav-group">
              <div className="ws-nav-label">Admin</div>
              <Link
                to="/admin/users"
                className={`ws-nav-item${location.pathname === '/admin/users' ? ' ws-nav-item--active' : ''}`}
                onClick={onCloseMobile}
              >
                <span className="ws-nav-item__left">
                  <Activity size={16} aria-hidden="true" />
                  <span className="ws-nav-item__text">User Health</span>
                </span>
              </Link>
              <Link
                to="/admin/audit"
                className={`ws-nav-item${location.pathname === '/admin/audit' ? ' ws-nav-item--active' : ''}`}
                onClick={onCloseMobile}
              >
                <span className="ws-nav-item__left">
                  <ShieldAlert size={16} aria-hidden="true" />
                  <span className="ws-nav-item__text">Audit Log</span>
                </span>
              </Link>
              <Link
                to="/admin/chromadb"
                className={`ws-nav-item${location.pathname === '/admin/chromadb' ? ' ws-nav-item--active' : ''}`}
                onClick={onCloseMobile}
              >
                <span className="ws-nav-item__left">
                  <Database size={16} aria-hidden="true" />
                  <span className="ws-nav-item__text">ChromaDB</span>
                </span>
              </Link>
            </div>
          )}

          {/* Collections (Folders) */}
          {collections.length > 0 && (
            <div className="ws-nav-group">
              <button
                type="button"
                className="ws-nav-label"
                onClick={() => setCollectionsOpen((v) => !v)}
                aria-expanded={collectionsOpen}
              >
                <span>Collections</span>
                {collectionsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              {collectionsOpen &&
                filteredCollections.map((col, idx) => (
                  <button
                    key={col.id ?? 'uncategorized'}
                    type="button"
                    className="ws-nav-item"
                    onClick={() => {
                      const target = col.id ? `/documents?collection=${col.id}` : '/documents?collection=uncategorized';
                      navigate(target);
                      onCloseMobile();
                    }}
                  >
                    <span className="ws-nav-item__left">
                      <span
                        className="ws-ring"
                        style={{ color: RING_COLORS[idx % RING_COLORS.length] }}
                        aria-hidden="true"
                      />
                      <span className="ws-nav-item__text">{col.name}</span>
                    </span>
                    <span className="ws-nav-item__meta">{col.document_count}</span>
                  </button>
                ))}
            </div>
          )}
        </div>

        {/* Real Storage & Upload Quota Card (from POST /api/v1/documents/upload-check) */}
        {quota && (
          <div className="ws-quota-card">
            <div className="ws-quota-card__head">
              <span
                className={`ws-quota-card__title${
                  storageTone === 'danger'
                    ? ' ws-quota-card__title--danger'
                    : storageTone === 'warn'
                      ? ' ws-quota-card__title--warn'
                      : ''
                }`}
              >
                Storage
              </span>
              {quota.storage_limit > 0 && (
                <span className="ws-quota-card__pct tabular-nums">{storagePctLabel}</span>
              )}
            </div>
            <div className="ws-quota-card__desc tabular-nums">
              {quota.storage_limit > 0
                ? `${formatBytes(quota.storage_used)} of ${formatBytes(quota.storage_limit)} used`
                : `${formatBytes(quota.storage_used)} used`}
              {quota.uploads_left !== null ? ` · ${quota.uploads_left} uploads left` : ''}
            </div>
            {quota.storage_limit > 0 && (
              <div
                className="ws-quota-bar"
                role="progressbar"
                aria-label="Storage used"
                aria-valuenow={storagePct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className={`ws-quota-bar__fill${
                    storageTone === 'danger'
                      ? ' ws-quota-bar__fill--danger'
                      : storageTone === 'warn'
                        ? ' ws-quota-bar__fill--warn'
                        : ''
                  }`}
                  style={{ width: `${storageBarWidth}%` }}
                />
              </div>
            )}
          </div>
        )}

        {/* User Footer */}
        <div className="ws-user-footer" style={{ position: 'relative' }} ref={footerRef}>
          <button
            type="button"
            className="ws-user-footer__btn"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            {avatar('sm')}
            <span className="ws-user-meta">
              <span className="ws-user-name">{user?.full_name?.trim() || user?.email}</span>
              <span className="ws-user-role">
                <span className="ws-user-role__dot" aria-hidden="true" />
                <span>{user?.role === 'admin' ? 'Admin' : 'Member'}</span>
              </span>
            </span>
          </button>
          <button
            type="button"
            className="ws-icon-btn"
            aria-label="Account menu"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <MoreHorizontal size={16} />
          </button>
          {menuOpen && (
            <div
              role="menu"
              style={{
                position: 'absolute',
                bottom: '48px',
                right: '4px',
                background: 'var(--ws-surface)',
                border: '1px solid var(--ws-border-strong)',
                borderRadius: 10,
                padding: 4,
                minWidth: 220,
                maxWidth: 'min(280px, calc(100vw - 24px))',
                boxShadow: 'var(--shadow-float)',
                zIndex: 50,
              }}
            >
              <div className="ws-account-card">
                {avatar('lg')}
                <span className="ws-account-card__text">
                  <span className="ws-account-card__name" title={displayName}>
                    {displayName}
                  </span>
                  {user?.email && (
                    <span className="ws-account-card__email" title={user.email}>
                      {user.email}
                    </span>
                  )}
                </span>
              </div>
              <div
                style={{
                  height: 1,
                  background: 'var(--ws-border)',
                  margin: '4px 6px',
                }}
              />
              <button
                type="button"
                role="menuitem"
                className="ws-nav-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenAccount('account');
                }}
              >
                <span className="ws-nav-item__left">
                  <UserIcon size={14} />
                  <span>Account</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ws-nav-item"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenAccount('settings');
                }}
              >
                <span className="ws-nav-item__left">
                  <Settings size={14} />
                  <span>Settings</span>
                </span>
              </button>
              {user?.role === 'admin' && (
                <button
                  type="button"
                  role="menuitem"
                  className="ws-nav-item"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate('/admin/users');
                    onCloseMobile();
                  }}
                >
                  <span className="ws-nav-item__left">
                    <Activity size={14} />
                    <span>Admin Dashboard</span>
                  </span>
                </button>
              )}
              <div
                style={{
                  height: 1,
                  background: 'var(--ws-border)',
                  margin: '4px 6px',
                }}
              />
              <button
                type="button"
                role="menuitem"
                className="ws-nav-item"
                style={{ color: 'var(--ws-red)' }}
                onClick={() => {
                  setMenuOpen(false);
                  onLogout();
                }}
              >
                <span className="ws-nav-item__left">
                  <LogOut size={14} />
                  <span>Log out</span>
                </span>
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
