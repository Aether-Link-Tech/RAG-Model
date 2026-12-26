import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { session } from '../services/session';
import { themeStore } from '../services/theme';

vi.mock('../services/publicService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/publicService')>()),
  listShowcase: vi.fn(),
  getFreeQuestions: vi.fn(),
  askPublic: vi.fn(),
}));

import * as publicService from '../services/publicService';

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
  vi.clearAllMocks();
  session.clear();
  localStorage.removeItem('aether.theme');
  themeStore.setPreference('system');
  vi.mocked(publicService.listShowcase).mockResolvedValue(['library.txt']);
  vi.mocked(publicService.getFreeQuestions).mockResolvedValue({
    free_questions_left: 5,
    free_questions_limit: 5,
  });
});

describe('landing page', () => {
  it('renders the redesigned hero and public guest question box', async () => {
    renderAt('/');

    expect(screen.getByRole('heading', { name: /turn your documents into answers you can trust/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /ask the published documents/i })).toBeInTheDocument();
    expect(await screen.findByText('library.txt')).toBeInTheDocument();
    expect(await screen.findByTestId('free-questions')).toHaveTextContent('5 of 5 free questions left today');
    expect(screen.getByLabelText(/ask a question/i)).toBeEnabled();

    const signInLinks = screen.getAllByRole('link', { name: /^(sign in|continue with google|sign in with google)$/i });
    expect(signInLinks.length).toBeGreaterThanOrEqual(2);
    signInLinks.forEach((link) => expect(link).toHaveAttribute('href', '/login'));
    expect(screen.queryByRole('link', { name: /create account/i })).not.toBeInTheDocument();

    expect(screen.queryByText(/architecture/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /try guest q&a/i })).toHaveAttribute('href', '#guest-qa');
  });

  it('answers a guest question with highlighted source excerpts and no download option', async () => {
    vi.mocked(publicService.askPublic).mockResolvedValue({
      answer: 'The library opens at 10 am on weekends [1].',
      sources: [{
        marker: 1,
        document_name: 'library.txt',
        page: 2,
        section: 'Opening hours',
        source_type: 'text',
        score: 0.8,
        text: 'On weekends the library opens at 10 am.',
        highlight: 'the library opens at 10 am',
      }],
      insufficient: false,
      uncertain: false,
      uncertain_reason: null,
      free_questions_left: 4,
      free_questions_limit: 5,
    });

    renderAt('/');
    await screen.findByText('library.txt');
    await userEvent.type(screen.getByLabelText(/ask a question/i), 'When does the library open on weekends?');
    await userEvent.click(screen.getByRole('button', { name: /^ask/i }));

    const answer = await screen.findByTestId('public-answer');
    expect(publicService.askPublic).toHaveBeenCalledWith('When does the library open on weekends?');
    expect(within(answer).getByRole('button', { name: 'Source 1' })).toBeInTheDocument();
    expect(answer.querySelector('mark')).toHaveTextContent('the library opens at 10 am');
    expect(within(answer).getByText('library.txt')).toBeInTheDocument();
    expect(within(answer).getByText('Page 2')).toBeInTheDocument();
    expect(within(answer).getByText('Opening hours')).toBeInTheDocument();
    expect(within(answer).queryByRole('link', { name: /download/i })).not.toBeInTheDocument();
    expect(within(answer).queryByRole('button', { name: /download/i })).not.toBeInTheDocument();
    expect(within(answer).getByText(/cannot be downloaded/i)).toBeInTheDocument();
    expect(screen.getByTestId('free-questions')).toHaveTextContent('4 of 5 free questions left today');
  });

  it('prompts guests to sign in with Google when the free limit is reached', async () => {
    vi.mocked(publicService.getFreeQuestions).mockResolvedValue({
      free_questions_left: 0,
      free_questions_limit: 5,
    });
    renderAt('/');

    const prompt = await screen.findByTestId('sign-in-prompt');
    expect(within(prompt).getByRole('link', { name: /continue with google/i })).toHaveAttribute('href', '/login');
    expect(screen.getByLabelText(/ask a question/i)).toBeDisabled();
  });

  it('shows the free-limit prompt when the server rejects an over-quota question', async () => {
    vi.mocked(publicService.askPublic).mockRejectedValue(
      Object.assign(new Error('x'), {
        isAxiosError: true,
        response: {
          status: 429,
          data: { detail: 'You have used your 5 free questions for today. Sign in to keep asking.' },
        },
      }),
    );
    renderAt('/');
    await screen.findByText('library.txt');
    await userEvent.type(screen.getByLabelText(/ask a question/i), 'When does it open?');
    await userEvent.click(screen.getByRole('button', { name: /^ask/i }));

    expect(await screen.findByTestId('sign-in-prompt')).toBeInTheDocument();
    expect(screen.getByLabelText(/ask a question/i)).toBeDisabled();
  });

  it('shows the server message for a temporary burst limit without marking the daily quota used', async () => {
    vi.mocked(publicService.askPublic).mockRejectedValue(
      Object.assign(new Error('x'), {
        isAxiosError: true,
        response: {
          status: 429,
          data: { detail: 'You are asking very quickly. Please wait a moment, or sign in to keep asking.' },
        },
      }),
    );
    renderAt('/');
    await screen.findByText('library.txt');
    await userEvent.type(screen.getByLabelText(/ask a question/i), 'When does it open?');
    await userEvent.click(screen.getByRole('button', { name: /^ask/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/please wait a moment/i);
    expect(screen.queryByTestId('sign-in-prompt')).not.toBeInTheDocument();
    expect(screen.getByLabelText(/ask a question/i)).toBeEnabled();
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

  it('starts a question when a published document is clicked', async () => {
    renderAt('/');
    await userEvent.click(await screen.findByRole('button', { name: 'library.txt' }));
    expect(screen.getByLabelText(/ask a question/i)).toHaveValue('What is library.txt about?');
  });

  it('displays all 6 pipeline steps, all 6 team members, and functional footer links', () => {
    renderAt('/');

    expect(screen.getByRole('heading', { name: /how it works/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /^1\. upload$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /^2\. read$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /^3\. index$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /^4\. search$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /^5\. answer$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: /^6\. check$/i })).toBeInTheDocument();

    ['Muhammad Ayyan', 'Muhammad Usman', 'Musaab Mohamed', 'Ahmed Sultan', 'Faisal Saleh', 'Muhammad Umair'].forEach(
      (name) => expect(screen.getByText(name)).toBeInTheDocument(),
    );
    const umair = screen.getByRole('link', { name: /muhammad umair/i });
    expect(umair).toHaveAttribute('href', 'https://github.com/softwareengineerr0');
    expect(screen.queryByText(/backend|frontend/i)).not.toBeInTheDocument();

    const order = screen.getAllByRole('link').map((link) => link.getAttribute('href') ?? '');
    const people = ['Muhammad-Ayyan-aieng', 'softwareengineerr0', 'ahmed-alarousi-se', 'ranausman020000-code', 'musabjamal17-creator', 'faisalShangab'];
    expect(order.filter((href) => people.some((login) => href.endsWith(`/${login}`)))).toEqual(
      people.map((login) => `https://github.com/${login}`),
    );
    for (const link of screen.getAllByRole('link', { name: 'Final International University' })) {
      expect(link).toHaveAttribute('href', 'https://www.final.edu.tr');
    }

    // Without the GitHub picture the card shows initials.
    const picture = umair.querySelector('img');
    expect(picture).toHaveAttribute('src', expect.stringContaining('github.com/softwareengineerr0.png'));
    fireEvent.error(picture!);
    expect(within(umair).getByText('MU')).toBeInTheDocument();

    const footerNav = screen.getByRole('navigation', { name: /footer/i });
    expect(within(footerNav).getByRole('link', { name: 'Technologies' })).toHaveAttribute('href', '#stack');
    expect(within(footerNav).getByRole('link', { name: 'How it works' })).toHaveAttribute('href', '#how');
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

  it('keeps guest Q&A available in light and dark appearance modes', async () => {
    renderAt('/');
    await screen.findByText('library.txt');
    const askBox = document.querySelector('.landing-qa');
    expect(askBox).toBeInTheDocument();

    await userEvent.click(screen.getByRole('switch', { name: /dark mode/i }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('aether.theme')).toBe('dark');
    expect(askBox).toBeInTheDocument();

    await userEvent.click(screen.getByRole('switch', { name: /light mode/i }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('aether.theme')).toBe('light');
    expect(askBox).toBeInTheDocument();
  });
});
