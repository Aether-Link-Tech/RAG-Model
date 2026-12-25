import { useState } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PromptComposer, {
  mergeTranscriptionText,
  type PromptComposerSubmit,
} from './PromptComposer';
import * as speechService from '../services/speechService';

vi.mock('../services/speechService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/speechService')>();
  return {
    ...actual,
    transcribeAudio: vi.fn(),
  };
});

class MockMediaRecorder {
  static supportedTypes: Set<string> = new Set(['audio/webm;codecs=opus', 'audio/webm']);
  static instances: MockMediaRecorder[] = [];

  static isTypeSupported(type: string) {
    return MockMediaRecorder.supportedTypes.has(type);
  }

  state: 'inactive' | 'recording' = 'inactive';
  mimeType: string;
  ondataavailable: ((e: BlobEvent) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((e: Event) => void) | null = null;

  constructor(_stream: MediaStream, options?: { mimeType?: string }) {
    this.mimeType = options?.mimeType || 'audio/webm';
    MockMediaRecorder.instances.push(this);
  }

  start() {
    this.state = 'recording';
  }

  emitChunk(data: Blob) {
    this.ondataavailable?.({ data } as BlobEvent);
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.onstop?.();
  }
}

function ControlledComposer({
  initial = '',
  onSubmit = vi.fn(),
  voiceLanguage = 'en',
}: {
  initial?: string;
  onSubmit?: (message: PromptComposerSubmit) => void;
  voiceLanguage?: string | null;
}) {
  const [value, setValue] = useState(initial);
  return (
    <PromptComposer
      value={value}
      onValueChange={setValue}
      onSubmit={onSubmit}
      voiceEnabled
      voiceLanguage={voiceLanguage}
      maxLength={4000}
    />
  );
}

describe('PromptComposer voice dictation', () => {
  let trackStop: ReturnType<typeof vi.fn>;
  let getUserMedia: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    MockMediaRecorder.instances = [];
    MockMediaRecorder.supportedTypes = new Set(['audio/webm;codecs=opus', 'audio/webm']);
    trackStop = vi.fn();
    getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: trackStop }],
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    Object.defineProperty(window, 'MediaRecorder', {
      configurable: true,
      writable: true,
      value: MockMediaRecorder,
    });
    vi.mocked(speechService.transcribeAudio).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('merges transcribed text with a space separator and respects maxLength', () => {
    expect(mergeTranscriptionText('', 'Hello world')).toBe('Hello world');
    expect(mergeTranscriptionText('Existing', 'new words')).toBe('Existing new words');
    expect(mergeTranscriptionText('Existing ', 'new words')).toBe('Existing new words');
    expect(mergeTranscriptionText('12345', '67890', 8)).toBe('12345 67');
  });

  it('records, transcribes English speech, inserts into input without auto-submitting, and releases mic', async () => {
    let resolveTranscribe!: (val: { text: string; language: string | null }) => void;
    vi.mocked(speechService.transcribeAudio).mockReturnValue(
      new Promise((resolve) => {
        resolveTranscribe = resolve;
      }),
    );

    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<ControlledComposer initial="Check report:" onSubmit={onSubmit} />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    const stopBtn = screen.getByRole('button', { name: /stop voice recording/i });
    expect(stopBtn).toBeInTheDocument();
    expect(stopBtn.querySelectorAll('.ws-voice-bar')).toHaveLength(3);

    const recorder = MockMediaRecorder.instances[0];
    act(() => {
      recorder.emitChunk(new Blob(['audio-data'], { type: 'audio/webm' }));
    });

    await user.click(stopBtn);
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /transcribing audio/i })).toBeDisabled();

    act(() => {
      resolveTranscribe({ text: 'summarize Q4 revenue', language: 'en' });
    });

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toBe('Check report: summarize Q4 revenue');
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('supports Arabic transcription text insertion', async () => {
    vi.mocked(speechService.transcribeAudio).mockResolvedValue({
      text: 'ملخص التقرير السنوي',
      language: 'ar',
    });

    const user = userEvent.setup();
    render(<ControlledComposer voiceLanguage={null} />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    const recorder = MockMediaRecorder.instances[0];
    act(() => {
      recorder.emitChunk(new Blob(['arabic-audio'], { type: 'audio/webm' }));
    });
    await user.click(screen.getByRole('button', { name: /stop voice recording/i }));

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toBe('ملخص التقرير السنوي');
    });
  });

  it('shows inline error when microphone permission is denied and clears on typing', async () => {
    const denied = new Error('Permission denied');
    denied.name = 'NotAllowedError';
    getUserMedia.mockRejectedValueOnce(denied);

    const user = userEvent.setup();
    render(<ControlledComposer />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/microphone permission was denied/i);

    await user.type(screen.getByRole('textbox'), 'a');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows inline error when no supported MIME type is available', async () => {
    MockMediaRecorder.supportedTypes = new Set();

    const user = userEvent.setup();
    render(<ControlledComposer />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/no supported audio recording format/i);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('shows inline error when transcription upload fails', async () => {
    vi.mocked(speechService.transcribeAudio).mockRejectedValue(
      new Error('Speech transcription service is currently unavailable.'),
    );

    const user = userEvent.setup();
    render(<ControlledComposer />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    const recorder = MockMediaRecorder.instances[0];
    act(() => {
      recorder.emitChunk(new Blob(['audio'], { type: 'audio/webm' }));
    });
    await user.click(screen.getByRole('button', { name: /stop voice recording/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/currently unavailable/i);
  });

  it('releases microphone tracks on component unmount while recording', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ControlledComposer />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    expect(trackStop).not.toHaveBeenCalled();

    unmount();
    expect(trackStop).toHaveBeenCalledTimes(1);
  });

  it('cancels recording on Escape without sending audio to Whisper', async () => {
    const user = userEvent.setup();
    render(<ControlledComposer />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    expect(screen.getByRole('button', { name: /stop voice recording/i })).toBeInTheDocument();

    const recorder = MockMediaRecorder.instances[0];
    act(() => {
      recorder.emitChunk(new Blob(['audio'], { type: 'audio/webm' }));
    });

    await user.keyboard('{Escape}');
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(speechService.transcribeAudio).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /record voice message/i })).toBeInTheDocument();
  });

  it('returns to idle silently without an alert when Whisper returns empty text', async () => {
    vi.mocked(speechService.transcribeAudio).mockResolvedValue({
      text: '',
      language: 'en',
    });

    const user = userEvent.setup();
    render(<ControlledComposer />);

    await user.click(screen.getByRole('button', { name: /record voice message/i }));
    const recorder = MockMediaRecorder.instances[0];
    act(() => {
      recorder.emitChunk(new Blob(['silence'], { type: 'audio/webm' }));
    });
    await user.click(screen.getByRole('button', { name: /stop voice recording/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /record voice message/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
