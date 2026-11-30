// Signed-in shell: crisp top navigation bar + workspace container (FR-003 UI).
import { useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Activity, FileText, LogOut, MessageSquareText, ShieldAlert, ShieldCheck } from 'lucide-react';
import Logo from '../components/Logo';
import PillNav, { type PillNavItem } from '../components/PillNav';
import ThemeSwitch from '../components/ThemeSwitch';
import { useToast } from '../components/Toast';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useSession } from '../hooks/useSession';
import { logout } from '../services/authService';

export default function AppLayout() {
  const { user } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const isMobile = useMediaQuery('(max-width: 640px)');
  const [leaving, setLeaving] = useState(false);

  async function handleLogout() {
    setLeaving(true);
    await logout();
    toast.info('Signed out', 'Your session has ended.');
    navigate('/login', { replace: true });
  }

  const initials = (user?.full_name?.trim() || user?.email || '?').slice(0, 2).toUpperCase();
  const isWorkspace = location.pathname === '/chat';

  const navItems: PillNavItem[] = [
    { id: 'documents', label: 'Documents', href: '/documents', icon: <FileText size={15} aria-hidden="true" />, isRoute: true },
    { id: 'chat', label: 'Ask', href: '/chat', icon: <MessageSquareText size={15} aria-hidden="true" />, isRoute: true },
    ...(user?.role === 'admin'
      ? [
          { id: 'user-health', label: 'User health', href: '/admin/users', icon: <Activity size={15} aria-hidden="true" />, isRoute: true },
          { id: 'audit', label: 'Audit log', href: '/admin/audit', icon: <ShieldAlert size={15} aria-hidden="true" />, isRoute: true },
        ]
      : []),
  ];

  const activeNavId = location.pathname.startsWith('/chat')
    ? 'chat'
    : location.pathname.startsWith('/admin/users')
      ? 'user-health'
      : location.pathname.startsWith('/admin/audit')
        ? 'audit'
        : 'documents';

  return (
    <div className={`app-shell${isWorkspace ? ' app-shell--workspace' : ''}`}>
      <header className="app-bar">
        <div className="app-bar__inner">
          <Link to="/documents" className="app-bar__brand" aria-label="Aether Link documents">
            <Logo />
          </Link>
          <div className="app-nav">
            <PillNav items={navItems} activeId={activeNavId} ariaLabel="Main" className="app-pill-nav" />
          </div>
          <div className="app-user">
            <ThemeSwitch variant={isMobile ? 'menu' : 'segmented'} />
            {user?.role === 'admin' && (
              <span className="badge badge--admin">
                <ShieldCheck size={12} aria-hidden="true" /> Admin
              </span>
            )}
            <span className="app-user__avatar" aria-hidden="true">
              {initials}
            </span>
            <span className="app-user__email" title={user?.email}>
              {user?.email}
            </span>
            <button
              type="button"
              className="button button--ghost button--sm app-user__logout"
              onClick={handleLogout}
              disabled={leaving}
            >
              {leaving ? <span className="spinner" aria-hidden="true" /> : <LogOut size={15} aria-hidden="true" />}
              <span>Log out</span>
            </button>
          </div>
        </div>
      </header>
      <main className={isWorkspace ? 'app-main app-main--workspace' : 'app-main'}>
        <Outlet />
      </main>
    </div>
  );
}
