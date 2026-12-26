// Plain-language problems for the live voice screen. Written for anyone, not for engineers:
// every notice says what happened and what to do next, and never shows codes or internals.

export type LiveNoticeKind = 'error' | 'warning' | 'info';

/** What the person can do about it; the overlay renders a button for each. */
export type LiveNoticeAction = 'retry' | 'type' | 'signin' | 'dismiss';

export interface LiveNotice {
  /** Stable id for code to compare (titles are wording and may change). */
  code: string;
  kind: LiveNoticeKind;
  title: string;
  message: string;
  /** Fatal notices end listening; the person must act (Try again / Type instead). */
  fatal: boolean;
  actions: LiveNoticeAction[];
  /** Short text the agent can say aloud (omitted when speaking would not help). */
  speak?: string;
  /** Hide automatically after this many ms (non-fatal notices only). */
  autoHideMs?: number;
}

const notice = (n: Omit<LiveNotice, 'actions'> & { actions?: LiveNoticeAction[] }): LiveNotice => ({
  actions: [],
  ...n,
});

// ------------------------------------------------------------------ microphone and browser

export function browserUnsupported(): LiveNotice {
  return notice({
    code: 'browser-unsupported',
    kind: 'error',
    fatal: true,
    title: 'Live voice does not work in this browser',
    message: 'Please open this page in a recent version of Chrome, Edge or Firefox, or type your question instead.',
    actions: ['type'],
  });
}

export function insecurePage(): LiveNotice {
  return notice({
    code: 'insecure-page',
    kind: 'error',
    fatal: true,
    title: 'Live voice needs a secure connection',
    message: 'Browsers only allow the microphone on secure (https) pages. Open the app through its https address, or type your question instead.',
    actions: ['type'],
  });
}

export function micProblem(err: unknown): LiveNotice {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return notice({
      code: 'mic-problem',
      kind: 'error',
      fatal: true,
      title: 'Microphone access is blocked',
      message:
        'Click the lock or microphone icon next to the address bar, allow the microphone for this site, then press Try again.',
      actions: ['retry', 'type'],
    });
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return notice({
      code: 'mic-problem',
      kind: 'error',
      fatal: true,
      title: 'No microphone found',
      message: 'Connect a microphone or headset, check it is switched on, then press Try again.',
      actions: ['retry', 'type'],
    });
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return notice({
      code: 'mic-problem',
      kind: 'error',
      fatal: true,
      title: 'The microphone is busy',
      message: 'Another app (for example Zoom, Teams or a recorder) may be using it. Close that app, then press Try again.',
      actions: ['retry', 'type'],
    });
  }
  return notice({
    code: 'mic-problem',
    kind: 'error',
    fatal: true,
    title: 'The microphone could not start',
    message: 'Check that your microphone is connected and working, then press Try again.',
    actions: ['retry', 'type'],
  });
}

export function micDisconnected(): LiveNotice {
  return notice({
    code: 'mic-disconnected',
    kind: 'error',
    fatal: true,
    title: 'Your microphone was disconnected',
    message: 'Plug it back in (or pick another microphone in your computer settings), then press Try again.',
    actions: ['retry', 'type'],
  });
}

export function offline(): LiveNotice {
  return notice({
    code: 'offline',
    kind: 'warning',
    fatal: false,
    title: 'You are offline',
    message: 'Check your internet connection. Live voice will continue by itself when you are back online.',
  });
}

export function audioPaused(): LiveNotice {
  return notice({
    code: 'audio-paused',
    kind: 'warning',
    fatal: false,
    title: 'Sound was paused by the browser',
    message: 'This can happen after switching tabs or audio devices. Click anywhere on this screen to continue.',
  });
}

// ------------------------------------------------------------------ understanding speech

export function didNotCatch(repeated: boolean): LiveNotice {
  return notice({
    code: 'did-not-catch',
    kind: 'info',
    fatal: false,
    title: "Sorry, I didn't catch that",
    message: repeated
      ? 'I still could not hear any words. Speak a little louder or closer to the microphone, and check the right microphone is selected.'
      : 'Please say it again, a little closer to the microphone.',
    autoHideMs: 6000,
  });
}

/** `status`: HTTP status of /speech/transcribe; undefined = no answer from the server at all. */
export function transcriptionFailed(status: number | undefined, repeated: boolean): LiveNotice {
  if (status === 401) return sessionExpired();
  const base =
    status === undefined
      ? { title: 'Cannot reach the server', message: 'Check your internet connection and try again.' }
      : status === 504
        ? { title: 'That took too long', message: 'Please try again with a shorter question.' }
        : status === 413
          ? { title: 'That was too long', message: 'Please ask in shorter pieces (under a minute each).' }
          : status === 503
            ? { title: 'Voice recognition is not available right now', message: 'It may still be starting up. Please try again in a moment.' }
            : { title: 'I could not understand the recording', message: 'Please try saying it again.' };
  return notice({
    code: 'transcription-failed',
    kind: repeated ? 'error' : 'warning',
    fatal: false,
    title: base.title,
    message: repeated ? `${base.message} If it keeps failing, you can type your question instead.` : base.message,
    actions: repeated ? ['type', 'dismiss'] : [],
    autoHideMs: repeated ? undefined : 7000,
  });
}

// ------------------------------------------------------------------ answers

const DAILY_LIMIT_HINT = /daily usage limit/i;
const BUSY_HINT = /busy right now|too many messages|wait a moment/i;

/** `status`: HTTP status of /chat/ask (undefined = no answer from the server). `message`: the server's text. */
export function answerFailed(status: number | undefined, message: string | null): LiveNotice {
  if (status === 401) return sessionExpired();
  const text = message?.trim() || '';
  if (status === 429 || BUSY_HINT.test(text)) {
    return notice({
      code: 'answer-failed',
      kind: 'warning',
      fatal: false,
      title: 'Please slow down a little',
      message: text || 'Too many questions in a short time. Wait a moment, then ask again.',
      speak: 'Too many questions at once. Please wait a moment and ask again.',
      autoHideMs: 10000,
    });
  }
  if (DAILY_LIMIT_HINT.test(text)) {
    return notice({
      code: 'answer-failed',
      kind: 'error',
      fatal: false,
      title: 'The assistant has reached its daily limit',
      message: `${text} Your question was not lost: you can ask it again later.`,
      speak: 'Sorry, I have reached my daily limit and cannot answer right now. Please try again later.',
      actions: ['dismiss'],
    });
  }
  if (/select private docs|public knowledge|@mention/i.test(text)) {
    return notice({
      code: 'answer-failed',
      kind: 'warning',
      fatal: false,
      title: 'Choose where to search first',
      message: 'Close live voice and turn on "Private Docs" or "Public Knowledge" under the chat box, then try again.',
      speak: 'Please choose private documents or public knowledge first.',
      actions: ['type', 'dismiss'],
    });
  }
  if (/still being written/i.test(text)) {
    return notice({
      code: 'answer-failed',
      kind: 'info',
      fatal: false,
      title: 'Still answering your last question',
      message: 'Wait for the current answer to finish, then ask again.',
      autoHideMs: 6000,
    });
  }
  if (status === undefined && /reach the server|offline/i.test(text)) {
    return notice({
      code: 'answer-failed',
      kind: 'warning',
      fatal: false,
      title: 'Cannot reach the server',
      message: 'Check your internet connection, then ask again.',
      speak: 'I cannot reach the server. Please check your internet connection.',
    });
  }
  if (/search is unavailable/i.test(text)) {
    return notice({
      code: 'answer-failed',
      kind: 'error',
      fatal: false,
      title: 'Searching your documents is not working right now',
      message: 'Please try again in a moment.',
      speak: 'Searching your documents is not working right now. Please try again in a moment.',
    });
  }
  return notice({
    code: 'answer-failed',
    kind: 'error',
    fatal: false,
    title: 'The assistant could not answer',
    message: text || 'Something went wrong while answering. Please try again in a moment.',
    speak: 'Sorry, I could not answer that. Please try again in a moment.',
  });
}

export function slowAnswer(): LiveNotice {
  return notice({
    code: 'slow-answer',
    kind: 'info',
    fatal: false,
    title: 'Still working on it',
    message: 'This question is taking longer than usual. You can wait, or press Stop and ask again.',
  });
}

// ------------------------------------------------------------------ voice output

export function backupVoice(): LiveNotice {
  return notice({
    code: 'backup-voice',
    kind: 'info',
    fatal: false,
    title: 'Using the backup voice',
    message: 'The normal voice is not available, so your browser\'s built-in voice is reading the answers.',
    autoHideMs: 8000,
  });
}

export function noVoice(): LiveNotice {
  return notice({
    code: 'no-voice',
    kind: 'warning',
    fatal: false,
    title: 'Answers can only be shown, not spoken',
    message: 'No voice is available right now. You can read each answer on screen; everything else still works.',
  });
}

export function noEchoCancellation(): LiveNotice {
  return notice({
    code: 'no-echo-cancellation',
    kind: 'info',
    fatal: false,
    title: 'Headphones recommended',
    message: 'This browser cannot filter the assistant\'s own voice out of your microphone, so it may pause by itself. Headphones avoid this.',
    autoHideMs: 10000,
  });
}

// ------------------------------------------------------------------ session and unexpected

export function sessionExpired(): LiveNotice {
  return notice({
    code: 'session-expired',
    kind: 'error',
    fatal: true,
    title: 'You have been signed out',
    message: 'For your security, your session ended. Please sign in again to keep talking.',
    actions: ['signin'],
  });
}

export function unexpected(): LiveNotice {
  return notice({
    code: 'unexpected',
    kind: 'error',
    fatal: true,
    title: 'Something went wrong',
    message: 'Live voice stopped unexpectedly. Press Try again, or type your question instead.',
    actions: ['retry', 'type'],
  });
}
