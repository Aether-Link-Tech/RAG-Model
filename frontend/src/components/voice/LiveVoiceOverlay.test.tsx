import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as Notices from '../../services/liveVoiceErrors';
import type { UseLiveVoiceResult } from '../../hooks/useLiveVoice';

const live: UseLiveVoiceResult = {
  state: 'listening',
  youText: '',
  replyText: '',
  speakingSentence: '',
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

function renderOverlay(onClose = vi.fn()) {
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

describe('LiveVoiceOverlay notices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current = { ...live };
  });

  it('starts the session when opened and invites you to talk', () => {
    renderOverlay();
    expect(live.start).toHaveBeenCalled();
    expect(screen.getByText(/just start talking/i)).toBeInTheDocument();
  });

  it('a blocked microphone shows what to do, and Try again restarts', async () => {
    current = { ...live, state: 'error', notice: Notices.micProblem(Object.assign(new Error(), { name: 'NotAllowedError' })) };
    renderOverlay();
    expect(screen.getByRole('alert')).toHaveTextContent(/microphone access is blocked/i);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(live.retry).toHaveBeenCalled();
  });

  it('Type instead closes live voice', async () => {
    current = { ...live, state: 'error', notice: Notices.micDisconnected() };
    const onClose = renderOverlay();
    await userEvent.click(screen.getByRole('button', { name: 'Type instead' }));
    expect(onClose).toHaveBeenCalled();
    expect(live.stop).toHaveBeenCalled();
  });

  it('signed out offers Sign in again, which goes to the login page', async () => {
    current = { ...live, state: 'error', notice: Notices.sessionExpired() };
    renderOverlay();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
    expect(screen.getByText('login page')).toBeInTheDocument();
  });

  it('a non-fatal notice shows next to the conversation and can be dismissed', async () => {
    const notice = Notices.answerFailed(500, 'The AI assistant has reached its daily usage limit, so it cannot answer right now. Please try again later.');
    current = { ...live, youText: 'Tell me about Provenics', notice };
    renderOverlay();
    expect(screen.getByText(/Tell me about Provenics/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/daily limit/i);
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(live.dismissNotice).toHaveBeenCalled();
  });

  it('when the browser paused the sound, any click resumes it instead of closing', async () => {
    current = { ...live, notice: Notices.audioPaused() };
    const onClose = renderOverlay();
    await userEvent.click(screen.getByRole('dialog'));
    expect(live.resumeAudio).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('tells you when the microphone is off', () => {
    current = { ...live, muted: true };
    renderOverlay();
    expect(screen.getByText(/microphone is off/i)).toBeInTheDocument();
  });

  it('closes on a click outside the orb and the buttons, or anywhere else on the page', async () => {
    const onClose = renderOverlay();
    await userEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(live.stop).toHaveBeenCalled();
    await userEvent.click(document.body);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('stays open when you click the words or the microphone button', async () => {
    current = { ...live, youText: 'Tell me about leave', replyText: 'You have 20 days.' };
    const onClose = renderOverlay();
    await userEvent.click(screen.getByText(/Tell me about leave/));
    await userEvent.click(screen.getByText('You have 20 days.'));
    await userEvent.click(screen.getByRole('button', { name: 'Turn microphone off' }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('LiveVoiceOverlay closing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    current = { ...live };
  });

  it('a click outside the orb, the text and the buttons ends live voice', async () => {
    const onClose = renderOverlay();
    await userEvent.click(screen.getByText(/press any key to end/i));
    expect(live.stop).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('the buttons and the text keep it open', async () => {
    current = { ...live, youText: 'What is RAG?', replyText: 'Retrieval augmented generation.' };
    const onClose = renderOverlay();
    await userEvent.click(screen.getByRole('button', { name: 'Turn microphone off' }));
    await userEvent.click(screen.getByText(/What is RAG/));
    await userEvent.click(screen.getByText(/Retrieval augmented generation/));
    expect(live.toggleMute).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('a right click does not end it', () => {
    const onClose = renderOverlay();
    fireEvent.pointerDown(screen.getByText(/press any key to end/i), { button: 2 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('any key ends live voice', async () => {
    const onClose = renderOverlay();
    await userEvent.keyboard('k');
    expect(onClose).toHaveBeenCalled();
  });

  it('Tab and modifier keys do not end it', async () => {
    const onClose = renderOverlay();
    await userEvent.keyboard('{Tab}{Shift}{Control}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Enter on a focused button presses the button instead of ending', async () => {
    const onClose = renderOverlay();
    screen.getByRole('button', { name: 'Turn microphone off' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(live.toggleMute).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('LiveVoiceOverlay long replies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('highlights the sentence being spoken', () => {
    current = {
      ...live,
      state: 'speaking',
      replyText: 'First point is here. Second point follows now. Third point closes it.',
      speakingSentence: 'Second point follows now.',
    };
    const { container } = render(
      <MemoryRouter>
        <LiveVoiceOverlay open onClose={vi.fn()} ask={vi.fn()} />
      </MemoryRouter>,
    );
    const root = container.ownerDocument;
    expect(root.querySelector('.lv-reply__done')).toHaveTextContent('First point is here.');
    expect(root.querySelector('.lv-reply__now')).toHaveTextContent('Second point follows now.');
    expect(root.querySelector('.lv-reply__next')).toHaveTextContent('Third point closes it.');
  });

  it('a long reply gets the long-text layout and the orb steps back', () => {
    current = { ...live, state: 'speaking', replyText: 'word '.repeat(80).trim() };
    render(
      <MemoryRouter>
        <LiveVoiceOverlay open onClose={vi.fn()} ask={vi.fn()} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('dialog')).toHaveAttribute('data-has-reply', 'true');
    expect(document.querySelector('.lv-reply')).toHaveAttribute('data-long', 'true');
  });
});
