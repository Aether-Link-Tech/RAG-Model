import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Notices from '../../services/liveVoiceErrors';
import type { UseLiveVoiceResult } from '../../hooks/useLiveVoice';

const live: UseLiveVoiceResult = {
  state: 'listening',
  youText: '',
  replyText: '',
  notice: null,
  muted: false,
  usingBrowserVoice: false,
  echoCancelled: true,
  levelRef: { current: 0 },
  debugLine: () => '',
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  retry: vi.fn(async () => {}),
  interrupt: vi.fn(),
  toggleMute: vi.fn(),
  dismissNotice: vi.fn(),
  resumeAudio: vi.fn(async () => {}),
};
let current: UseLiveVoiceResult = live;

vi.mock('../../hooks/useLiveVoice', () => ({
  useLiveVoice: () => current,
}));

// imported after the mock
const { LiveVoiceOverlay } = await import('./LiveVoiceOverlay');

function renderBar(onClose = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/chat']}>
      <Routes>
        <Route path="/chat" element={<LiveVoiceOverlay open onClose={onClose} ask={vi.fn()} />} />
        <Route path="/login" element={<p>login page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return onClose;
}

describe('LiveVoiceOverlay ambient bar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current = { ...live };
  });

  it('starts the session when opened and renders non-blockingly with a listening prompt', () => {
    renderBar();
    expect(live.start).toHaveBeenCalled();
    expect(screen.getByRole('region', { name: /live voice conversation/i })).toBeInTheDocument();
    expect(screen.getByText(/just start talking/i)).toBeInTheDocument();
  });

  it('a blocked microphone shows what to do, and Try again restarts', async () => {
    current = { ...live, state: 'error', notice: Notices.micProblem(Object.assign(new Error(), { name: 'NotAllowedError' })) };
    renderBar();
    expect(screen.getByRole('alert')).toHaveTextContent(/microphone access is blocked/i);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(live.retry).toHaveBeenCalled();
  });

  it('Type instead closes live voice', async () => {
    current = { ...live, state: 'error', notice: Notices.micDisconnected() };
    const onClose = renderBar();
    await userEvent.click(screen.getByRole('button', { name: 'Type instead' }));
    expect(onClose).toHaveBeenCalled();
    expect(live.stop).toHaveBeenCalled();
  });

  it('signed out offers Sign in again, which goes to the login page', async () => {
    current = { ...live, state: 'error', notice: Notices.sessionExpired() };
    renderBar();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(screen.getByText('login page')).toBeInTheDocument();
  });

  it('a non-fatal notice shows above the pill alongside the transcript and can be dismissed', async () => {
    const notice = Notices.answerFailed(500, 'The AI assistant has reached its daily usage limit, so it cannot answer right now. Please try again later.');
    current = { ...live, youText: 'Tell me about Provenics', notice };
    renderBar();
    expect(screen.getByText(/Tell me about Provenics/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/daily limit/i);
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(live.dismissNotice).toHaveBeenCalled();
  });

  it('when the browser paused the sound, clicking the bar resumes it', async () => {
    current = { ...live, notice: Notices.audioPaused() };
    renderBar();
    await userEvent.click(screen.getByRole('region', { name: /live voice conversation/i }));
    expect(live.resumeAudio).toHaveBeenCalled();
  });

  it('tells you when the microphone is off', () => {
    current = { ...live, muted: true };
    renderBar();
    expect(screen.getByText(/microphone is off/i)).toBeInTheDocument();
    expect(screen.getByText('Mic off')).toBeInTheDocument();
  });

  it('shows the Stop button only when busy', async () => {
    current = { ...live, state: 'listening' };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/chat']}>
        <LiveVoiceOverlay open onClose={vi.fn()} ask={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('button', { name: 'Stop the answer' })).not.toBeInTheDocument();

    current = { ...live, state: 'speaking', replyText: 'Here is the summary.' };
    rerender(
      <MemoryRouter initialEntries={['/chat']}>
        <LiveVoiceOverlay open onClose={vi.fn()} ask={vi.fn()} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Stop the answer' }));
    expect(live.interrupt).toHaveBeenCalled();
  });

  it('closes on Escape when no modal dialog is open', async () => {
    const onClose = renderBar();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
    expect(live.stop).toHaveBeenCalled();
  });

  it('does not close on Escape when an aria-modal dialog is open', async () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter initialEntries={['/chat']}>
        <div role="dialog" aria-modal="true" aria-label="Cited Sources" />
        <LiveVoiceOverlay open onClose={onClose} ask={vi.fn()} />
      </MemoryRouter>,
    );
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });
});
