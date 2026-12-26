import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import type { User, UserHealth, WipeSummary } from '../types';

vi.mock('../services/adminService', () => ({
  fetchUserHealth: vi.fn(),
  fetchAuditLog: vi.fn(),
  setShowcase: vi.fn(),
  wipeUser: vi.fn(),
  unquarantineUser: vi.fn(),
  setStorageLimit: vi.fn(),
}));
vi.mock('../services/documentService', () => ({
  listDocuments: vi.fn(async () => []),
  uploadCheck: vi.fn(async () => null),
}));

import * as admin from '../services/adminService';

const MB = 1024 * 1024;
const adminUser: User = { id: 'a', email: 'admin@example.com', role: 'admin', created_at: '', is_deleted: false };
const member: User = { id: 'm', email: 'member@example.com', role: 'user', created_at: '', is_deleted: false };

const row = (over: Partial<UserHealth>): UserHealth => ({
  id: 'x', email: 'x@example.com', full_name: null, role: 'user', status: 'active', quarantined: false,
  document_count: 0, storage_bytes: 0, storage_limit_bytes: 1024 * MB, storage_limit_is_default: true,
  last_activity: null, ...over,
});

const USERS = [
  row({ id: '1', email: 'alice@example.com', full_name: 'Alice', document_count: 5, storage_bytes: 12.5 * MB, last_activity: new Date().toISOString() }),
  row({ id: '2', email: 'bob@example.com', status: 'quarantined', quarantined: true, document_count: 2, storage_bytes: 3 * MB, storage_limit_bytes: 500 * MB, storage_limit_is_default: false }),
  row({ id: '3', email: 'carol@example.com', role: 'admin', document_count: 9, storage_bytes: 40 * MB }),
];

function renderAt(path: string) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

// Row actions are in the "..." menu at the end of the row.
async function choose(user: ReturnType<typeof userEvent.setup>, email: string, name: RegExp) {
  await user.click(await screen.findByRole('button', { name: `Actions for ${email}` }));
  await user.click(await screen.findByRole('menuitem', { name }));
}

const emails = () => screen.getAllByTestId('health-row').map((r) => within(r).getByText(/@example\.com/).textContent);

beforeEach(() => {
  vi.mocked(admin.fetchUserHealth).mockResolvedValue({ users: USERS.map((u) => ({ ...u })), metricsAvailable: true });
  session.start('tok', adminUser, 3600);
});

describe('access', () => {
  it('redirects non-admins and hides the nav link', async () => {
    session.start('tok', member, 3600);
    renderAt('/admin/users');
    expect(await screen.findByText(/ask your knowledge base|start asking questions/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /user health/i })).not.toBeInTheDocument();
    expect(admin.fetchUserHealth).not.toHaveBeenCalled();
  });

  it('shows the nav link to admins', async () => {
    renderAt('/admin/users');
    expect(await screen.findByRole('link', { name: /user health/i })).toBeInTheDocument();
  });
});

describe('user health page', () => {
  it('lists users with storage in MB and totals', async () => {
    renderAt('/admin/users');
    expect(await screen.findAllByTestId('health-row')).toHaveLength(3);
    expect(screen.getByText('12.5 MB')).toBeInTheDocument();
    expect(screen.getByTestId('stat-Users')).toHaveTextContent('3');
    expect(screen.getByTestId('stat-Quarantined')).toHaveTextContent('1');
    expect(screen.getByTestId('stat-Documents')).toHaveTextContent('16');
    expect(screen.getByTestId('stat-Storage used')).toHaveTextContent('55.5 MB');
  });

  it('highlights quarantined users and lists them first', async () => {
    renderAt('/admin/users');
    const rows = await screen.findAllByTestId('health-row');
    expect(rows[0]).toHaveClass('is-quarantined');
    expect(within(rows[0]).getByText('Quarantined')).toBeInTheDocument();
    expect(rows[1]).not.toHaveClass('is-quarantined');
  });

  it('filters by search, status and role', async () => {
    renderAt('/admin/users');
    await screen.findAllByTestId('health-row');

    await userEvent.type(screen.getByLabelText('Search users'), 'alice');
    expect(emails()).toEqual(['alice@example.com']);
    await userEvent.clear(screen.getByLabelText('Search users'));

    await userEvent.selectOptions(screen.getByLabelText('Status'), 'quarantined');
    expect(emails()).toEqual(['bob@example.com']);
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'all');

    await userEvent.selectOptions(screen.getByLabelText('Role'), 'admin');
    expect(emails()).toEqual(['carol@example.com']);

    await userEvent.type(screen.getByLabelText('Search users'), 'nobody');
    expect(screen.getByRole('heading', { name: /no matching users/i })).toBeInTheDocument();
  });

  it('sorts by column and toggles direction', async () => {
    renderAt('/admin/users');
    await screen.findAllByTestId('health-row');

    const storage = screen.getByRole('button', { name: /^storage$/i });
    await userEvent.click(storage);
    expect(emails()).toEqual(['carol@example.com', 'alice@example.com', 'bob@example.com']);
    expect(storage.closest('th')).toHaveAttribute('aria-sort', 'descending');

    await userEvent.click(storage);
    expect(emails()).toEqual(['bob@example.com', 'alice@example.com', 'carol@example.com']);

    await userEvent.click(screen.getByRole('button', { name: /^user/i }));
    expect(emails()).toEqual(['alice@example.com', 'bob@example.com', 'carol@example.com']);
  });

  it('explains when only account data is available', async () => {
    vi.mocked(admin.fetchUserHealth).mockResolvedValue({
      users: [row({ id: '1', email: 'alice@example.com', status: null, document_count: null, storage_bytes: null })],
      metricsAvailable: false,
    });
    renderAt('/admin/users');
    expect(await screen.findByText(/showing accounts only/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Status')).toBeDisabled();
    expect(screen.getByTestId('stat-Quarantined')).toHaveTextContent('–');
  });

  it('shows an error and retries on refresh', async () => {
    vi.mocked(admin.fetchUserHealth).mockRejectedValueOnce(new Error('Service unavailable'));
    renderAt('/admin/users');
    expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
    await userEvent.click(screen.getByRole('button', { name: /refresh/i }));
    expect(await screen.findAllByTestId('health-row')).toHaveLength(3);
  });
});

describe('admin actions (AL-274)', () => {
  const wipe = (over: Partial<WipeSummary>): WipeSummary => ({
    target_user_id: '1', documents_deleted: 0, collections_deleted: 0, conversations_deleted: 0,
    public_files_deleted: 0, public_vectors_deleted: 0, private_collection_deleted: false,
    private_storage_deleted: false, already_clean: false, is_retry: false, ...over,
  });

  const rowFor = async (email: string) =>
    (await screen.findAllByTestId('health-row')).find((r) => within(r).queryByText(email))!;

  beforeEach(() => {
    vi.mocked(admin.wipeUser).mockReset();
    vi.mocked(admin.unquarantineUser).mockReset();
  });

  it('only enables wipe after the user\'s email is typed, then shows the summary', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.wipeUser).mockResolvedValue(wipe({ documents_deleted: 5, conversations_deleted: 1, private_storage_deleted: true }));
    renderAt('/admin/users');

    await choose(user, 'alice@example.com', /wipe data/i);
    const dialog = screen.getByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: /wipe permanently/i });
    expect(confirm).toBeDisabled();

    await user.type(within(dialog).getByLabelText(/confirmation text/i), 'bob@example.com');
    expect(confirm).toBeDisabled();

    await user.clear(within(dialog).getByLabelText(/confirmation text/i));
    await user.type(within(dialog).getByLabelText(/confirmation text/i), 'Alice@Example.com');
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    expect(admin.wipeUser).toHaveBeenCalledWith('1');
    const result = await screen.findByTestId('action-result');
    expect(result).toHaveTextContent('Wiped all data for alice@example.com');
    expect(result).toHaveTextContent('Removed 5 documents');
    expect(result).toHaveTextContent('Removed 1 conversation');
    expect(result).toHaveTextContent('Removed private file storage');
    expect(result).not.toHaveTextContent('collection');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(admin.fetchUserHealth).toHaveBeenCalledTimes(2));
  });

  it('says so when the user had nothing to remove', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.wipeUser).mockResolvedValue(wipe({ already_clean: true }));
    renderAt('/admin/users');

    await choose(user, 'alice@example.com', /wipe data/i);
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/confirmation text/i), 'alice@example.com');
    await user.click(within(dialog).getByRole('button', { name: /wipe permanently/i }));

    expect(await screen.findByTestId('action-result')).toHaveTextContent('Nothing to remove');
  });

  it('does nothing when the admin cancels', async () => {
    const user = userEvent.setup();
    renderAt('/admin/users');

    await choose(user, 'alice@example.com', /wipe data/i);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^cancel$/i }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(admin.wipeUser).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and shows the server error when the wipe fails', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.wipeUser).mockRejectedValue(new Error('Wipe is already running for this user.'));
    renderAt('/admin/users');

    await choose(user, 'alice@example.com', /wipe data/i);
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(/confirmation text/i), 'alice@example.com');
    await user.click(within(dialog).getByRole('button', { name: /wipe permanently/i }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Wipe is already running for this user.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('action-result')).not.toBeInTheDocument();
  });

  it('offers un-quarantine only for quarantined users and confirms before lifting it', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.unquarantineUser).mockResolvedValue();
    renderAt('/admin/users');

    await user.click(await screen.findByRole('button', { name: 'Actions for alice@example.com' }));
    expect(screen.queryByRole('menuitem', { name: /un-quarantine/i })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await choose(user, 'bob@example.com', /un-quarantine/i);
    expect(admin.unquarantineUser).not.toHaveBeenCalled();

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^un-quarantine$/i }));

    expect(admin.unquarantineUser).toHaveBeenCalledWith('2');
    expect(await screen.findByTestId('action-result')).toHaveTextContent('Quarantine lifted for bob@example.com');
  });

  it('never offers to wipe the signed-in admin', async () => {
    vi.mocked(admin.fetchUserHealth).mockResolvedValue({
      users: [...USERS, row({ id: adminUser.id, email: 'admin@example.com', role: 'admin' })],
      metricsAvailable: true,
    });
    renderAt('/admin/users');

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Actions for alice@example.com' }));
    expect(screen.getByRole('menuitem', { name: /wipe data/i })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const own = screen.queryByRole('button', { name: 'Actions for admin@example.com' });
    if (own) await user.click(own);
    expect(screen.queryByRole('menuitem', { name: /wipe data/i })).not.toBeInTheDocument();
  });
});

describe('storage limit (AL-351)', () => {
  const rowFor = async (email: string) =>
    (await screen.findAllByTestId('health-row')).find((r) => within(r).queryByText(email))!;

  beforeEach(() => vi.mocked(admin.setStorageLimit).mockReset());

  it('shows each user\'s limit and marks custom ones', async () => {
    renderAt('/admin/users');

    expect(within(await rowFor('alice@example.com')).getByTestId('storage-limit')).toHaveTextContent('of 1.0 GB');
    expect(within(await rowFor('bob@example.com')).getByTestId('storage-limit')).toHaveTextContent('of 500 MB · custom');
  });

  it('sets a custom limit in MB', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.setStorageLimit).mockResolvedValue({
      storage_limit_bytes: 200 * MB, storage_limit_is_default: false, storage_used_bytes: 12.5 * MB,
    });
    renderAt('/admin/users');

    await choose(user, 'alice@example.com', /storage limit/i);
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: /use the default limit/i }));
    const input = within(dialog).getByLabelText(/limit in mb/i);
    await user.clear(input);
    await user.type(input, '200');
    await user.click(within(dialog).getByRole('button', { name: /save limit/i }));

    expect(admin.setStorageLimit).toHaveBeenCalledWith('1', 200 * MB);
    expect(await screen.findByTestId('action-result')).toHaveTextContent(
      'Storage limit for alice@example.com is now 200 MB.',
    );
  });

  it('puts a user back on the default', async () => {
    const user = userEvent.setup();
    vi.mocked(admin.setStorageLimit).mockResolvedValue({
      storage_limit_bytes: 1024 * MB, storage_limit_is_default: true, storage_used_bytes: 3 * MB,
    });
    renderAt('/admin/users');

    await choose(user, 'bob@example.com', /storage limit/i);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByLabelText(/limit in mb/i)).toHaveValue(500);
    await user.click(within(dialog).getByRole('checkbox', { name: /use the default limit/i }));
    await user.click(within(dialog).getByRole('button', { name: /save limit/i }));

    expect(admin.setStorageLimit).toHaveBeenCalledWith('2', null);
    expect(await screen.findByTestId('action-result')).toHaveTextContent('is now 1.0 GB (the default).');
  });

  it('refuses a limit that is not a whole number of MB in range', async () => {
    const user = userEvent.setup();
    renderAt('/admin/users');

    await choose(user, 'alice@example.com', /storage limit/i);
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('checkbox', { name: /use the default limit/i }));
    const input = within(dialog).getByLabelText(/limit in mb/i);
    await user.clear(input);
    await user.type(input, '0');
    await user.click(within(dialog).getByRole('button', { name: /save limit/i }));

    expect(admin.setStorageLimit).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(/whole number of mb/i)).toBeInTheDocument();
  });
});
