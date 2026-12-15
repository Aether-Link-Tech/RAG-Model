import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, Trash2 } from 'lucide-react';
import Modal from './Modal';
import Button from './Button';
import ThemeSwitch from './ThemeSwitch';
import { useToast } from './Toast';
import { deleteMyAccount, deletePrivateCollection, getMe } from '../services/authService';
import type { User } from '../types';

interface AccountModalProps {
  open: boolean;
  initialTab: 'account' | 'settings';
  user: User | null;
  onClose: () => void;
}

export default function AccountModal({ open, initialTab, user, onClose }: AccountModalProps) {
  const toast = useToast();
  const navigate = useNavigate();
  const [tab, setTab] = useState<'account' | 'settings'>(initialTab);
  const [profile, setProfile] = useState<User | null>(user);
  const [busy, setBusy] = useState<'purge' | 'delete' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!open) {
      setConfirmDelete(false);
      return;
    }
    getMe().then(setProfile).catch(() => setProfile(user));
  }, [open, user]);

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
      onClose();
      navigate('/login', { replace: true });
    } catch {
      toast.error('Delete failed', 'Could not delete account.');
      setBusy(null);
    }
  }

  const active = profile ?? user;

  return (
    <Modal open={open} onClose={onClose} title={tab === 'account' ? 'Account & Security' : 'Settings'}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <Button variant={tab === 'account' ? 'primary' : 'ghost'} size="sm" onClick={() => setTab('account')}>
          Account
        </Button>
        <Button variant={tab === 'settings' ? 'primary' : 'ghost'} size="sm" onClick={() => setTab('settings')}>
          Settings
        </Button>
      </div>

      {tab === 'account' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ws-quota-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 14 }}>{active?.full_name || 'User'}</strong>
              <span className="badge badge--admin">
                <ShieldCheck size={12} /> {active?.role === 'admin' ? 'Admin' : 'Member'}
              </span>
            </div>
            <div style={{ fontSize: 13, color: 'var(--ws-text-secondary)' }}>{active?.email}</div>
            <div style={{ fontSize: 12, color: 'var(--ws-muted)' }}>
              Email verified: {active?.is_verified ? 'Yes' : 'Pending'} · Member since{' '}
              {active?.created_at ? new Date(active.created_at).toLocaleDateString() : '—'}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Button
              variant="glass"
              size="sm"
              loading={busy === 'purge'}
              onClick={handlePurgePrivate}
            >
              <Trash2 size={14} /> Clear private vector index
            </Button>

            {!confirmDelete ? (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)} style={{ color: 'var(--danger)' }}>
                Delete my account
              </Button>
            ) : (
              <div className="ws-quota-card" style={{ borderColor: 'var(--danger-border)' }}>
                <div style={{ fontSize: 12.5, color: 'var(--danger)' }}>
                  This permanently deletes your private documents and signs you out.
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button variant="danger" size="sm" loading={busy === 'delete'} onClick={handleDeleteAccount}>
                    Confirm delete
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="ws-quota-card">
            <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 6 }}>Appearance</div>
            <ThemeSwitch variant="segmented" />
          </div>
          <div style={{ fontSize: 12, color: 'var(--ws-muted)' }}>
            Password and email updates are not enabled on this server. Contact an administrator if you need account changes.
          </div>
        </div>
      )}
    </Modal>
  );
}
