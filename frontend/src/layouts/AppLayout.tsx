import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import WorkspaceSidebar from '../components/WorkspaceSidebar';
import AccountModal from '../components/AccountModal';
import { useToast } from '../components/Toast';
import { UploadManagerProvider } from '../components/UploadManager';
import UploadTray from '../components/UploadTray';
import NewChatButton from '../components/NewChatButton';
import DeleteChatDialog from '../components/DeleteChatDialog';
import { usePinnedChats } from '../hooks/usePinnedChats';
import { useChatOrganizer } from '../hooks/useChatOrganizer';
import { readSnowSetting, saveSnowSetting } from '../utils/snowSetting';
import { useSidebarPeek } from '../hooks/useSidebarPeek';
import { Snowfall } from '../components/ui/snowfall';
import { useSession } from '../hooks/useSession';
import { logout } from '../services/authService';
import { deleteConversation, listConversations } from '../services/chatService';
import { listCollections } from '../services/collectionService';
import { uploadCheck } from '../services/documentService';
import type { Collection, ConversationSummary, UploadCheckResponse } from '../types';

export interface WorkspaceContextValue {
  refreshSidebar: () => Promise<void>;
  openMobileSidebar: () => void;
  toggleSidebar: () => void;
  sidebarCollapsed: boolean;
  quota: UploadCheckResponse | null;
  setDocHealth: (counts: { busy: number; failed: number }) => void;
  /** Falling snow over the workspace; the choice is kept in this browser. */
  snowOn?: boolean;
  toggleSnow?: () => void;
  /** All of the user's chats, newest first (used by the All chats page). */
  conversations?: ConversationSummary[];
  /** Ask "Do you really want to delete?" and delete the chat if confirmed. */
  requestDeleteConversation?: (id: string) => void;
}

const SIDEBAR_KEY = 'aether.sidebar';

// Sidebar width in px: drag its right edge to change it (like Claude).
export const SIDEBAR_DEFAULT = 264;
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 440;
/** Length of the slide in and out (same as in workspace.css). */
const SIDEBAR_SLIDE_MS = 300;
// Dragging narrower than this hides the sidebar.
const SIDEBAR_HIDE_AT = 150;

function readSidebarSetting(): { width: number; collapsed: boolean } {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SIDEBAR_KEY) ?? 'null') as {
      width?: unknown;
      collapsed?: unknown;
    } | null;
    const width = typeof saved?.width === 'number' ? saved.width : SIDEBAR_DEFAULT;
    return {
      width: Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width)),
      collapsed: saved?.collapsed === true,
    };
  } catch {
    return { width: SIDEBAR_DEFAULT, collapsed: false };
  }
}

export default function AppLayout() {
  const { user } = useSession();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // The chat page has its own ways to start a chat, and an open file needs the space.
  const showNewChat = pathname !== '/chat' && !pathname.endsWith('/view');
  const [searchParams] = useSearchParams();
  const toast = useToast();

  const [collections, setCollections] = useState<Collection[]>([]);
  const [savedConversations, setConversations] = useState<ConversationSummary[]>([]);
  const { titles, setUnread, forgetChat } = useChatOrganizer(user?.id);
  // Show the user's own chat names everywhere the list is used.
  const conversations = useMemo(
    () => savedConversations.map((c) => (titles[c.id] ? { ...c, title: titles[c.id] } : c)),
    [savedConversations, titles],
  );
  const [quota, setQuota] = useState<UploadCheckResponse | null>(null);
  const [docHealth, setDocHealthState] = useState<{ busy: number; failed: number }>({ busy: 0, failed: 0 });
  const setDocHealth = useCallback((counts: { busy: number; failed: number }) => {
    setDocHealthState((prev) =>
      prev.busy === counts.busy && prev.failed === counts.failed ? prev : counts,
    );
  }, []);
  const openMobileSidebar = useCallback(() => setMobileOpen(true), []);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarSetting().collapsed);
  const [sidebarWidth, setSidebarWidth] = useState(() => readSidebarSetting().width);
  const [resizing, setResizing] = useState(false);
  // True for a moment after the drag hides or shows the sidebar, so it slides instead of jumping.
  const [snapping, setSnapping] = useState(false);
  const snapTimer = useRef<number | undefined>(undefined);
  const peek = useSidebarPeek(sidebarCollapsed);
  // Once it is out of view it takes the shape it has on hover: below the top bar, so the button
  // that opens it is never covered.
  const [away, setAway] = useState(sidebarCollapsed);
  useEffect(() => {
    if (!sidebarCollapsed) {
      setAway(false);
      return;
    }
    const timer = window.setTimeout(() => setAway(true), SIDEBAR_SLIDE_MS);
    return () => window.clearTimeout(timer);
  }, [sidebarCollapsed]);
  const dragStart = useRef<{ x: number; width: number; collapsed: boolean } | null>(null);

  // Keyboard shortcut for a new chat from anywhere: Cmd+Shift+O (Mac) or Ctrl+Shift+O.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.shiftKey || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== 'o') return;
      event.preventDefault();
      navigate(`/chat?new=${Date.now()}`);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  // Remember the width and whether the sidebar is hidden.
  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ width: sidebarWidth, collapsed: sidebarCollapsed }));
    } catch {
      // Storage can be blocked; the layout then resets on the next visit.
    }
  }, [sidebarWidth, sidebarCollapsed]);

  // Drag the sidebar edge. The move and release are followed on the whole window,
  // so the resize cursor always goes back to normal when the mouse is let go,
  // even if it is let go outside the edge or outside the browser.
  const stopResize = useRef<(() => void) | null>(null);

  const onResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      stopResize.current?.();
      dragStart.current = { x: event.clientX, width: sidebarCollapsed ? 0 : sidebarWidth, collapsed: sidebarCollapsed };
      setResizing(true);

      let hidden = sidebarCollapsed;
      const snap = (hide: boolean) => {
        if (hide === hidden) return;
        hidden = hide;
        setSidebarCollapsed(hide);
        setSnapping(true);
        window.clearTimeout(snapTimer.current);
        snapTimer.current = window.setTimeout(() => setSnapping(false), SIDEBAR_SLIDE_MS);
      };

      const onMove = (moveEvent: PointerEvent) => {
        const start = dragStart.current;
        if (!start) return;
        const next = start.width + (moveEvent.clientX - start.x);
        if (next < SIDEBAR_HIDE_AT) {
          snap(true);
        } else {
          snap(false);
          setSidebarWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(next))));
        }
      };
      const onUp = () => stop();
      const stop = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        window.removeEventListener('blur', onUp);
        dragStart.current = null;
        stopResize.current = null;
        setResizing(false);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      window.addEventListener('blur', onUp);
      stopResize.current = stop;
    },
    [sidebarCollapsed, sidebarWidth],
  );

  // Never leave the page stuck in "resizing" if the layout goes away mid-drag.
  useEffect(
    () => () => {
      stopResize.current?.();
      window.clearTimeout(snapTimer.current);
    },
    [],
  );

  const onResizeKey = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = event.key === 'ArrowRight' ? 16 : -16;
        if (sidebarCollapsed) {
          if (step > 0) setSidebarCollapsed(false);
          return;
        }
        const next = sidebarWidth + step;
        if (next < SIDEBAR_MIN) setSidebarCollapsed(true);
        else setSidebarWidth(Math.min(SIDEBAR_MAX, next));
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setSidebarCollapsed((c) => !c);
      }
    },
    [sidebarCollapsed, sidebarWidth],
  );

  // Double-click the edge to go back to the normal width.
  const onResizeReset = useCallback(() => {
    setSidebarCollapsed(false);
    setSidebarWidth(SIDEBAR_DEFAULT);
  }, []);
  const [snowOn, setSnowOn] = useState(readSnowSetting);
  const toggleSnow = useCallback(() => {
    setSnowOn((on) => {
      const next = !on;
      saveSnowSetting(next);
      return next;
    });
  }, []);
  const toggleSidebar = useCallback(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 960px)').matches) {
      setMobileOpen((prev) => !prev);
    } else {
      setSidebarCollapsed((prev) => !prev);
    }
  }, []);
  const [accountModal, setAccountModal] = useState<{ open: boolean; tab: 'account' | 'settings' }>({
    open: false,
    tab: 'account',
  });

  const activeConversationId = searchParams.get('c');

  // Opening a chat marks it as read.
  useEffect(() => {
    if (activeConversationId) setUnread(activeConversationId, false);
  }, [activeConversationId, setUnread]);

  const refreshSidebar = useCallback(async () => {
    const [cols, convs, check] = await Promise.allSettled([
      listCollections(),
      listConversations(),
      typeof uploadCheck === 'function' ? uploadCheck([]) : Promise.resolve(null),
    ]);
    if (cols.status === 'fulfilled') setCollections(cols.value);
    if (convs.status === 'fulfilled') setConversations(convs.value);
    if (check.status === 'fulfilled') setQuota(check.value);
  }, []);

  useEffect(() => {
    void refreshSidebar();
  }, [refreshSidebar]);

  async function handleLogout() {
    await logout();
    toast.info('Signed out', 'Your session has ended.');
    navigate('/login', { replace: true });
  }

  const { unpin } = usePinnedChats(user?.id);
  const [pendingDelete, setPendingDelete] = useState<ConversationSummary | null>(null);
  const [deletingChat, setDeletingChat] = useState(false);

  // The bin icon only asks first; the chat is deleted after "Delete chat" is pressed.
  const requestDeleteConversation = useCallback(
    (id: string) => {
      const chat = conversations.find((c) => c.id === id);
      if (chat) setPendingDelete(chat);
    },
    [conversations],
  );

  async function handleDeleteConversation(id: string) {
    setDeletingChat(true);
    try {
      await deleteConversation(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      unpin(id);
      forgetChat(id);
      if (activeConversationId === id) {
        navigate('/chat', { replace: true });
      }
      setPendingDelete(null);
    } catch {
      toast.error('Delete failed', 'Could not delete conversation.');
    } finally {
      setDeletingChat(false);
    }
  }

  const outletContext = useMemo<WorkspaceContextValue>(
    () => ({
      refreshSidebar,
      openMobileSidebar,
      toggleSidebar,
      sidebarCollapsed,
      quota,
      setDocHealth,
      snowOn,
      toggleSnow,
      conversations,
      requestDeleteConversation,
    }),
    [
      refreshSidebar,
      openMobileSidebar,
      toggleSidebar,
      sidebarCollapsed,
      quota,
      setDocHealth,
      snowOn,
      toggleSnow,
      conversations,
      requestDeleteConversation,
    ],
  );

  // AL-365: one upload list for every page of this session (per user: it is dropped on sign-out).
  return (
    <UploadManagerProvider key={user?.id ?? 'none'} userId={user?.id ?? null}>
      <div
        className={`ws-shell${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}${resizing ? ' is-resizing' : ''}${snapping ? ' is-snapping' : ''}${away ? ' is-sidebar-away' : ''}${peek ? ' is-sidebar-peek' : ''}`}
        style={{ '--ws-sidebar-w': `${sidebarWidth}px` } as CSSProperties}
      >
        <WorkspaceSidebar
          user={user}
          collections={collections}
          conversations={conversations}
          activeConversationId={activeConversationId}
          quota={quota}
          busyDocsCount={docHealth.busy}
          failedDocsCount={docHealth.failed}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          onNewChat={() => navigate(`/chat?new=${Date.now()}`)}
          onSelectConversation={(id) => navigate(`/chat?c=${id}`)}
          onDeleteConversation={requestDeleteConversation}
          onOpenAccount={(tab) => setAccountModal({ open: true, tab })}
          onLogout={() => void handleLogout()}
          onCollapse={toggleSidebar}
          snowOn={snowOn}
        />

        <div
          className="ws-sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          aria-valuemin={0}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={sidebarCollapsed ? 0 : sidebarWidth}
          tabIndex={0}
          title="Drag to resize. Double-click to reset."
          onPointerDown={onResizeStart}
          onDoubleClick={onResizeReset}
          onKeyDown={onResizeKey}
        />

        <main className="ws-main">
          <div className="ws-main__page relative z-10 flex min-h-0 flex-1 flex-col">
            <Outlet context={outletContext} />
            {showNewChat && <NewChatButton snowOn={snowOn} />}
          </div>
          {/* Flakes fall behind the page; only the snow cap and snowballs are in front.
              Neither takes clicks. Around text the flakes are blurry and faint. */}
          {snowOn && (
            <Snowfall
              backClassName="pointer-events-none absolute inset-0 z-0"
              className="snow-front pointer-events-none absolute inset-0 z-30"
            />
          )}
        </main>

        <AccountModal
          open={accountModal.open}
          initialTab={accountModal.tab}
          user={user}
          onClose={() => setAccountModal((prev) => ({ ...prev, open: false }))}
        />

        <UploadTray />

        <DeleteChatDialog
          title={pendingDelete ? pendingDelete.title || 'Untitled chat' : null}
          deleting={deletingChat}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => pendingDelete && void handleDeleteConversation(pendingDelete.id)}
        />
      </div>
    </UploadManagerProvider>
  );
}
