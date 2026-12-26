import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import AuditLogPage from './audit-log';
import * as admin from '../services/adminService';
import type { AuditLogPage as Page } from '../types';

vi.mock('../services/adminService', async (original) => ({ ...(await original<typeof admin>()), fetchAuditLog: vi.fn() }));

const TOTALS: Record<string, number> = { '': 40, upload_rejected: 7, access_denied: 3, auth_login_rejected: 2 };

const entry = {
  id: 'a1',
  user_id: '12345678-aaaa',
  event_type: 'upload_rejected' as const,
  filename: 'bad.exe',
  reason: 'File type not allowed',
  ip_address: '10.0.0.4',
  created_at: '2026-12-20T10:00:00Z',
};

beforeEach(() => {
  vi.mocked(admin.fetchAuditLog).mockReset();
  vi.mocked(admin.fetchAuditLog).mockImplementation(async (query) => {
    return { items: [entry], total: TOTALS[query.eventType ?? ''] ?? 0 } as unknown as Page;
  });
});

const show = () => render(<MemoryRouter><AuditLogPage /></MemoryRouter>);

describe('audit log', () => {
  it('shows the totals and lists the events', async () => {
    show();
    expect(await screen.findByTestId('audit-row')).toHaveTextContent('Upload rejected');
    expect(screen.getByTestId('stat-All events')).toHaveTextContent('40');
    expect(screen.getByTestId('stat-Uploads rejected')).toHaveTextContent('7');
    expect(screen.getByTestId('stat-Sign-ins refused')).toHaveTextContent('2');
  });

  it('filters the list when a number card is clicked', async () => {
    show();
    await screen.findByTestId('audit-row');
    await userEvent.click(screen.getByRole('button', { name: /access denied/i }));
    expect(screen.getByLabelText('Event type')).toHaveValue('access_denied');
    expect(admin.fetchAuditLog).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'access_denied', limit: 25 }));
  });

  it('refresh loads the list and the totals again', async () => {
    show();
    await screen.findByTestId('audit-row');
    const before = vi.mocked(admin.fetchAuditLog).mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: /refresh/i }));
    expect(vi.mocked(admin.fetchAuditLog).mock.calls.length).toBe(before + 5);
  });
});
