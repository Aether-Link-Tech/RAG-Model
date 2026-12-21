import { useCallback, useEffect, useState } from 'react';
import { Outlet, useNavigate, useSearchParams } from 'react-router-dom';
import WorkspaceSidebar from '../components/WorkspaceSidebar';
import AccountModal from '../components/AccountModal';
import { useToast } from '../components/Toast';
import { UploadManagerProvider } from '../components/UploadManager';
import UploadTray from '../components/UploadTray';
import { useSession } from '../hooks/useSession';
import { logout } from '../services/authService';
import { deleteConversation, listConversations } from '../services/chatService';
import { listCollections } from '../services/collectionService';
import { uploadCheck } from '../services/documentService';
import type { Collection, ConversationSummary, UploadCheckResponse } from '../types';

export interface WorkspaceContextValue {
  refreshSidebar: () => Promise<void>;
  openMobileSidebar: () => void;
}

export default function AppLayout() {
  const { user } = useSession();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const toast = useToast();

  const [collections, setCollections] = useState<Collection[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [quota, setQuota] = useState<UploadCheckResponse | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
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

  // AL-365: one upload list for every page of this session (per user: it is dropped on sign-out).
  return (
    <UploadManagerProvider key={user?.id ?? 'none'} userId={user?.id ?? null}>
      <div className="ws-shell">
        <WorkspaceSidebar
          user={user}
          collections={collections}
          conversations={conversations}
          activeConversationId={activeConversationId}
          quota={quota}
          busyDocsCount={0}
          failedDocsCount={0}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          onNewChat={() => navigate(`/chat?new=${Date.now()}`)}
          onSelectConversation={(id) => navigate(`/chat?c=${id}`)}
          onDeleteConversation={(id) => void handleDeleteConversation(id)}
          onOpenAccount={(tab) => setAccountModal({ open: true, tab })}
          onLogout={() => void handleLogout()}
        />

        <main className="ws-main">
          <Outlet
            context={{
              refreshSidebar,
              openMobileSidebar: () => setMobileOpen(true),
            } satisfies WorkspaceContextValue}
          />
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
