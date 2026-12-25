import { useCallback, useEffect, useMemo, useState } from 'react';
import { Outlet, useNavigate, useSearchParams } from 'react-router-dom';
import WorkspaceSidebar from '../components/WorkspaceSidebar';
import AccountModal from '../components/AccountModal';
import { useToast } from '../components/Toast';
import { UploadManagerProvider } from '../components/UploadManager';
import UploadTray from '../components/UploadTray';
import { AuroraDots } from '../components/ui/aurora-dots';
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
}

export default function AppLayout() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const toast = useToast();

  const [collections, setCollections] = useState<Collection[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [quota, setQuota] = useState<UploadCheckResponse | null>(null);
  const [docHealth, setDocHealthState] = useState<{ busy: number; failed: number }>({ busy: 0, failed: 0 });
  const setDocHealth = useCallback((counts: { busy: number; failed: number }) => {
    setDocHealthState((prev) =>
      prev.busy === counts.busy && prev.failed === counts.failed ? prev : counts,
    );
  }, []);
  const openMobileSidebar = useCallback(() => setMobileOpen(true), []);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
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

  async function handleDeleteConversation(id: string) {
    try {
      await deleteConversation(id);
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeConversationId === id) {
        navigate('/chat', { replace: true });
      }
    } catch {
      toast.error('Delete failed', 'Could not delete conversation.');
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
    }),
    [refreshSidebar, openMobileSidebar, toggleSidebar, sidebarCollapsed, quota, setDocHealth],
  );

  // AL-365: one upload list for every page of this session (per user: it is dropped on sign-out).
  return (
    <UploadManagerProvider key={user?.id ?? 'none'} userId={user?.id ?? null}>
      <div className={sidebarCollapsed ? 'ws-shell is-sidebar-collapsed' : 'ws-shell'}>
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
          onDeleteConversation={(id) => void handleDeleteConversation(id)}
          onOpenAccount={(tab) => setAccountModal({ open: true, tab })}
          onLogout={() => void handleLogout()}
        />

        <main className="ws-main">
          <AuroraDots
            colors={['#4f46e5', '#6366f1', '#8b5cf6']}
            className="pointer-events-none absolute inset-0 z-0 opacity-60"
          />
          <div className="relative z-10 flex min-h-0 flex-1 flex-col">
            <Outlet context={outletContext} />
          </div>
        </main>

        <AccountModal
          open={accountModal.open}
          initialTab={accountModal.tab}
          user={user}
          onClose={() => setAccountModal((prev) => ({ ...prev, open: false }))}
        />

        <UploadTray />
      </div>
    </UploadManagerProvider>
  );
}
