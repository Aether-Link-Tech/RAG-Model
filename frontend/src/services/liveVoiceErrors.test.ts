import { describe, expect, it } from 'vitest';
import * as N from './liveVoiceErrors';

const ALL_TEXT = (n: N.LiveNotice) => `${n.title} ${n.message} ${n.speak ?? ''}`;

function domError(name: string): Error {
  const e = new Error('x');
  e.name = name;
  return e;
}

describe('microphone problems', () => {
  it('explains a blocked microphone and how to allow it', () => {
    const n = N.micProblem(domError('NotAllowedError'));
    expect(n.fatal).toBe(true);
    expect(n.title).toMatch(/blocked/i);
    expect(n.message).toMatch(/allow the microphone/i);
    expect(n.actions).toEqual(['retry', 'type']);
  });

  it.each([
    ['NotFoundError', /no microphone/i],
    ['NotReadableError', /busy/i],
    ['SomethingElse', /could not start/i],
  ])('%s gets its own plain message', (name, title) => {
    const n = N.micProblem(domError(name));
    expect(n.title).toMatch(title);
    expect(n.actions).toContain('retry');
  });

  it('a disconnected microphone and an insecure page are fatal with a way out', () => {
    expect(N.micDisconnected()).toMatchObject({ fatal: true, actions: ['retry', 'type'] });
    expect(N.insecurePage()).toMatchObject({ fatal: true, actions: ['type'] });
    expect(N.browserUnsupported()).toMatchObject({ fatal: true, actions: ['type'] });
  });
});

describe('speech recognition problems', () => {
  it.each([
    [undefined, /cannot reach the server/i],
    [504, /too long/i],
    [503, /not available/i],
    [413, /too long/i],
    [502, /could not understand/i],
  ])('status %s -> %s', (status, title) => {
    const n = N.transcriptionFailed(status, false);
    expect(n.title).toMatch(title);
    expect(n.fatal).toBe(false);
  });

  it('suggests typing after repeated failures', () => {
    const n = N.transcriptionFailed(503, true);
    expect(n.message).toMatch(/type your question/i);
    expect(n.actions).toContain('type');
  });

  it('a 401 means signed out (fatal, sign in again)', () => {
    expect(N.transcriptionFailed(401, false)).toMatchObject({ code: 'session-expired', fatal: true, actions: ['signin'] });
  });

  it('"did not catch that" gets more specific when it repeats', () => {
    expect(N.didNotCatch(false).message).toMatch(/say it again/i);
    expect(N.didNotCatch(true).message).toMatch(/right microphone/i);
  });
});

describe('answer problems', () => {
  it('daily limit: says so, reassures, and speaks it', () => {
    const n = N.answerFailed(500, 'The AI assistant has reached its daily usage limit, so it cannot answer right now. Please try again later.');
    expect(n.title).toMatch(/daily limit/i);
    expect(n.message).toMatch(/not lost/i);
    expect(n.speak).toMatch(/daily limit/i);
  });

  it('too many questions (429) asks to slow down', () => {
    expect(N.answerFailed(429, 'Too many messages sent. Please wait a moment before trying again.').title).toMatch(/slow down/i);
    expect(N.answerFailed(500, 'The AI assistant is busy right now. Please wait a minute and try again.').title).toMatch(
      /slow down/i,
    );
  });

  it('no search scope selected tells exactly what to switch on', () => {
    const n = N.answerFailed(409, 'Select Private Docs, Public Knowledge, or @mention a document to ask.');
    expect(n.message).toMatch(/Private Docs/);
    expect(n.actions).toContain('type');
  });

  it('server unreachable and search down get their own messages', () => {
    expect(N.answerFailed(undefined, 'Cannot reach the server. Make sure the backend is running.').title).toMatch(
      /cannot reach/i,
    );
    expect(N.answerFailed(500, 'Search is unavailable right now. Please try again in a moment.').title).toMatch(
      /searching your documents/i,
    );
  });

  it('signed out is fatal', () => {
    expect(N.answerFailed(401, 'Your session has expired. Please sign in again.').fatal).toBe(true);
  });

  it('anything else still gets a friendly message and a spoken line', () => {
    const n = N.answerFailed(500, null);
    expect(n.title).toMatch(/could not answer/i);
    expect(n.message).toMatch(/try again/i);
    expect(n.speak).toBeTruthy();
  });
});

describe('every notice is written for non-engineers', () => {
  const notices: N.LiveNotice[] = [
    N.browserUnsupported(),
    N.insecurePage(),
    N.micProblem(domError('NotAllowedError')),
    N.micDisconnected(),
    N.offline(),
    N.audioPaused(),
    N.didNotCatch(true),
    N.transcriptionFailed(503, true),
    N.answerFailed(500, null),
    N.slowAnswer(),
    N.backupVoice(),
    N.noVoice(),
    N.noEchoCancellation(),
    N.sessionExpired(),
    N.unexpected(),
  ];

  it.each(notices.map((n) => [n.code, n]))('%s has no codes or jargon', (_code, n) => {
    expect(ALL_TEXT(n)).not.toMatch(/\bHTTP\b|\b[45]\d\d\b|exception|traceback|undefined|null|stack|WebRTC|VAD|STT|TTS/i);
    expect(n.title.length).toBeGreaterThan(5);
    expect(n.message.length).toBeGreaterThan(10);
  });

  it('fatal notices always offer something to do', () => {
    for (const n of notices.filter((x) => x.fatal)) expect(n.actions.length).toBeGreaterThan(0);
  });

  it('codes are unique per kind of problem', () => {
    const codes = new Set(notices.map((n) => n.code));
    expect(codes.size).toBe(notices.length);
  });
});
