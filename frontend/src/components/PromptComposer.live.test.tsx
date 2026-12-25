import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import PromptComposer from './PromptComposer';

describe('PromptComposer live voice button', () => {
  it('is hidden unless live voice is enabled', () => {
    render(<PromptComposer voiceEnabled />);
    expect(screen.queryByRole('button', { name: /start live voice/i })).toBeNull();
    expect(screen.getByRole('button', { name: /record voice message/i })).toBeInTheDocument();
  });

  it('shows Live next to the dictation mic and opens the live session on click', async () => {
    const onLiveStart = vi.fn();
    render(<PromptComposer voiceEnabled liveEnabled onLiveStart={onLiveStart} />);
    const live = screen.getByRole('button', { name: /start live voice/i });
    expect(live).toHaveTextContent('Live');
    await userEvent.click(live);
    expect(onLiveStart).toHaveBeenCalledTimes(1);
  });

  it('disables dictation and the Live button while a live session is open', () => {
    render(<PromptComposer voiceEnabled liveEnabled liveActive onLiveStart={vi.fn()} />);
    expect(screen.getByRole('button', { name: /record voice message/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /start live voice/i })).toBeDisabled();
  });

  it('cannot start live voice while an answer is streaming', () => {
    render(<PromptComposer voiceEnabled liveEnabled status="streaming" onLiveStart={vi.fn()} />);
    expect(screen.getByRole('button', { name: /start live voice/i })).toBeDisabled();
  });
});
