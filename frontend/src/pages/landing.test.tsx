import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import { themeStore } from '../services/theme';

function renderAt(path: string) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

beforeEach(() => {
  session.clear();
  localStorage.removeItem('aether.theme');
  themeStore.setPreference('system');
});

describe('landing page', () => {
  it('renders hero CTAs, removes public Q&A, and preserves section structure', () => {
    renderAt('/');

    expect(screen.getByRole('heading', { name: /ask your documents/i })).toBeInTheDocument();
    expect(screen.queryByText(/ask the public documents/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/ask a question/i)).not.toBeInTheDocument();

    const signInLinks = screen.getAllByRole('link', { name: /^sign in$/i });
    expect(signInLinks.length).toBeGreaterThanOrEqual(1);
    signInLinks.forEach((link) => expect(link).toHaveAttribute('href', '/login'));

    const signUpLinks = screen.getAllByRole('link', { name: /create account/i });
    expect(signUpLinks.length).toBeGreaterThanOrEqual(1);
    signUpLinks.forEach((link) => expect(link).toHaveAttribute('href', '/signup'));

    expect(screen.getByRole('link', { name: /explore architecture/i })).toHaveAttribute('href', '#capabilities');
  });

  it('displays the technology stack LogoLoop with genuine project technologies', () => {
    renderAt('/');

    const stackRegion = screen.getByRole('region', { name: /technologies powering aether link/i });
    expect(stackRegion).toBeInTheDocument();
    expect(within(stackRegion).getAllByText('FastAPI').length).toBeGreaterThanOrEqual(1);
    expect(within(stackRegion).getAllByText('PostgreSQL (RLS)').length).toBeGreaterThanOrEqual(1);
    expect(within(stackRegion).getAllByText('ChromaDB').length).toBeGreaterThanOrEqual(1);
    expect(within(stackRegion).getAllByText('Ollama').length).toBeGreaterThanOrEqual(1);
    expect(within(stackRegion).getAllByText('Qwen 2.5').length).toBeGreaterThanOrEqual(1);
    expect(within(stackRegion).getAllByText('Florence-2 OCR').length).toBeGreaterThanOrEqual(1);
    expect(within(stackRegion).queryByText(/next\.js/i)).not.toBeInTheDocument();
    expect(within(stackRegion).queryByText(/react bits/i)).not.toBeInTheDocument();
  });

  it('displays all 6 pipeline steps, all 6 team members, and functional footer links', () => {
    renderAt('/');

    expect(screen.getByRole('heading', { name: /how it works/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /01 — upload/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /02 — parse/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /03 — index/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /04 — retrieve/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /05 — answer/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /06 — verify/i })).toBeInTheDocument();

    ['Muhammad Ayyan', 'Muhammad Usman', 'Musaab Mohamed', 'Ahmed Sultan', 'Faisal Saleh', 'Muhammad Umair'].forEach(
      (name) => expect(screen.getByText(name)).toBeInTheDocument(),
    );

    const footerNav = screen.getByRole('navigation', { name: /footer/i });
    expect(within(footerNav).getByRole('link', { name: 'Architecture' })).toHaveAttribute('href', '#capabilities');
    expect(within(footerNav).getByRole('link', { name: 'Technology Stack' })).toHaveAttribute('href', '#stack');
    expect(within(footerNav).getByRole('link', { name: 'How It Works' })).toHaveAttribute('href', '#how');
    expect(within(footerNav).getByRole('link', { name: 'Team' })).toHaveAttribute('href', '#team');
  });

  it('links authenticated users directly to documents and chat workspaces', () => {
    session.start(
      'header.payload.signature',
      {
        id: 'u1',
        email: 'a@test.local',
        full_name: 'Tester',
        role: 'user',
        created_at: '2026-01-01T00:00:00Z',
        is_deleted: false,
      },
      3600,
    );

    renderAt('/');
    expect(screen.getByRole('link', { name: /open workspace/i })).toHaveAttribute('href', '/documents');
    expect(screen.getByRole('link', { name: /open documents/i })).toHaveAttribute('href', '/documents');
    expect(screen.getByRole('link', { name: /open q&a workspace/i })).toHaveAttribute('href', '/chat');
  });

  it('switches and persists Light, Dark, and System appearance modes', async () => {
    renderAt('/');

    await userEvent.click(screen.getByRole('radio', { name: /dark appearance/i }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('aether.theme')).toBe('dark');

    await userEvent.click(screen.getByRole('radio', { name: /light appearance/i }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('aether.theme')).toBe('light');

    await userEvent.click(screen.getByRole('radio', { name: /system appearance/i }));
    expect(localStorage.getItem('aether.theme')).toBe('system');
  });
});
