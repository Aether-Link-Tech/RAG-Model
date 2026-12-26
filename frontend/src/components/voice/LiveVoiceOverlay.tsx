// Live voice session (AL-428), styled after the Dawn AI orb. It takes the place of the chat page:
// the chat fades out, the orb sits in the middle, a state label, what you said and the agent's reply under it.
// Talk at any time to interrupt; tap the orb or press "Stop" to cut the agent off;
// Esc, End or a click outside the orb and the buttons closes.
// Problems are shown as a plain-language notice with buttons for what to do next; a crash inside this
// screen is caught so it can never take the chat page down with it.
import { Component, useEffect, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Info, Mic, MicOff, PhoneOff, Square, XCircle } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useLiveVoice, type LiveAskFn, type LiveVoiceState } from '../../hooks/useLiveVoice';
import type { LiveNotice, LiveNoticeAction } from '../../services/liveVoiceErrors';
import { DawnOrb, type OrbState } from './dawnOrb';
import '../../styles/live-voice.css';

export interface LiveVoiceOverlayProps {
  open: boolean;
  onClose: () => void;
  ask: LiveAskFn;
  language?: string | null;
}

const LABELS: Record<LiveVoiceState, string> = {
  idle: '',
  starting: 'Connecting',
  listening: 'Listening',
  transcribing: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  error: 'Unavailable',
};

function orbStateFor(state: LiveVoiceState): OrbState {
  if (state === 'thinking') return 'thinking';
  if (state === 'speaking') return 'speaking';
  return 'listening';
}

const ACTION_LABELS: Record<LiveNoticeAction, string> = {
  retry: 'Try again',
  type: 'Type instead',
  signin: 'Sign in again',
  dismiss: 'OK',
};

/** Closing plays a short fade, so the screen stays mounted this long (same as lv-leave in the CSS). */
const LEAVE_MS = 240;

/** Smooth the sound level the same way at every frame rate: quick to rise, slow to fall. */
function easeLevel(level: number, want: number, dt: number): number {
  const seconds = want > level ? 0.09 : 0.32;
  return level + (want - level) * (1 - Math.exp(-dt / seconds));
}

/** The reply, word by word: each new word fades in instead of the text jumping. */
function FadingWords({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\s+)/).map((part, i) =>
        /^\s*$/.test(part) ? (
          part
        ) : (
          // Words are only added at the end, so the position is a stable key.
          <span key={i} className="lv-word">
            {part}
          </span>
        ),
      )}
    </>
  );
}

function NoticePanel({ notice, onAction }: { notice: LiveNotice; onAction: (a: LiveNoticeAction) => void }) {
  const Icon = notice.kind === 'error' ? XCircle : notice.kind === 'warning' ? AlertTriangle : Info;
  return (
    <div
      className={`lv-notice lv-notice--${notice.kind}${notice.fatal ? ' lv-notice--fatal' : ''}`}
      role={notice.kind === 'info' ? 'status' : 'alert'}
      aria-live={notice.kind === 'info' ? 'polite' : 'assertive'}
    >
      <Icon size={20} className="lv-notice__icon" aria-hidden="true" />
      <div className="lv-notice__body">
        <p className="lv-notice__title">{notice.title}</p>
        <p className="lv-notice__message">{notice.message}</p>
        {notice.actions.length ? (
          <div className="lv-notice__actions">
            {notice.actions.map((a, i) => (
              <button
                key={a}
                type="button"
                className={`lv-notice__btn${i === 0 ? ' lv-notice__btn--primary' : ''}`}
                onClick={() => onAction(a)}
              >
                {ACTION_LABELS[a]}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function LiveVoiceScreen({ open, onClose, ask, language = 'en' }: LiveVoiceOverlayProps) {
  const live = useLiveVoice({ ask, language });
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fallbackRef = useRef<HTMLDivElement>(null);
  const orbRef = useRef<DawnOrb | null>(null);
  const stateRef = useRef(live.state);
  stateRef.current = live.state;
  const mutedRef = useRef(live.muted);
  mutedRef.current = live.muted;
  const replyRef = useRef<HTMLParagraphElement>(null);
  const debugRef = useRef<HTMLPreElement>(null);
  const showDebug = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('voicedebug');
  const [webglFailed, setWebglFailed] = useState(false);
  // Stays true a moment after closing, for the fade out.
  const [shown, setShown] = useState(open);

  const { start, stop } = live;

  const close = () => {
    stop();
    onClose();
  };

  useFocusTrap(dialogRef, open, close);

  useEffect(() => {
    if (open) {
      setShown(true);
      return;
    }
    const timer = window.setTimeout(() => setShown(false), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  // The chat page fades out while live voice is open (see live-voice.css).
  useEffect(() => {
    const page = document.querySelector<HTMLElement>('.ws-main');
    if (!open || !page) return;
    page.dataset.live = 'on';
    return () => {
      delete page.dataset.live;
    };
  }, [open]);

  // A click outside this screen, for example on the sidebar, ends the session too.
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && dialogRef.current && !dialogRef.current.contains(target)) closeRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  // Start the session when opened (the Live button click is the user gesture that allows audio).
  useEffect(() => {
    if (!open) return;
    void start();
    return () => stop();
  }, [open, start, stop]);

  // Orb render loop: level eases up fast and falls back slowly, like the Dawn orb page.
  useEffect(() => {
    if (!shown) return;
    const canvas = canvasRef.current;
    if (canvas && !orbRef.current) {
      try {
        orbRef.current = new DawnOrb(canvas);
        orbRef.current.intro();
      } catch {
        orbRef.current = null; // no WebGL: the CSS orb below is shown instead
        setWebglFailed(true);
      }
    }
    let level = 0;
    let sound = 0;
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, now - last) / 1000);
      last = now;
      const s = stateRef.current;
      const target = mutedRef.current && s === 'listening' ? 0 : live.levelRef.current;
      const want =
        s === 'thinking' || s === 'transcribing'
          ? 0.1 + 0.06 * (1 + Math.sin(performance.now() / 260))
          : Math.min(1, Math.sqrt(target) * 1.25);
      // Eased twice, so sharp peaks in the voice become one soft swell.
      sound = easeLevel(sound, want, dt);
      level = easeLevel(level, sound, dt * 1.6);
      if (debugRef.current) debugRef.current.textContent = live.debugLine();
      if (orbRef.current) orbRef.current.render(level, orbStateFor(s));
      else if (fallbackRef.current) fallbackRef.current.style.transform = `scale(${(1 + level * 0.18).toFixed(3)})`;
      raf = window.requestAnimationFrame(frame);
    };
    raf = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(raf);
      orbRef.current?.dispose();
      orbRef.current = null;
    };
  }, [shown, live.levelRef, live.debugLine]);

  // Keep the newest part of a long reply in view.
  useEffect(() => {
    const el = replyRef.current;
    el?.scrollTo?.({ top: el.scrollHeight, behavior: 'smooth' });
  }, [live.replyText]);

  if (!open && !shown) return null;

  const busy = live.state === 'thinking' || live.state === 'speaking' || live.state === 'transcribing';
  const label = live.muted && live.state === 'listening' ? 'Microphone off' : LABELS[live.state];
  const fatal = Boolean(live.notice?.fatal);

  const onNoticeAction = (action: LiveNoticeAction) => {
    if (action === 'retry') void live.retry();
    else if (action === 'dismiss') live.dismissNotice();
    else if (action === 'type') {
      close();
      // put the cursor in the chat box so they can type right away
      window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('.ws-composer__input')?.focus(), 50);
    } else if (action === 'signin') {
      close();
      navigate('/login');
    }
  };

  const onOrbClick = (e: React.MouseEvent<HTMLCanvasElement | HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const radius = (orbRef.current?.radiusCss() ?? Math.min(rect.width, rect.height) * 0.27) * 1.6; // sphere + rings
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    // The canvas is much wider than the orb: only a click on the orb itself counts as one.
    if (dx * dx + dy * dy > radius * radius) return;
    e.stopPropagation();
    if (busy) live.interrupt();
  };

  const onScreenClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // The first click only brings paused sound back.
    if (live.notice?.code === 'audio-paused') {
      void live.resumeAudio();
      return;
    }
    if ((e.target as HTMLElement).closest('button, .lv-notice, .lv-you, .lv-reply')) return;
    close();
  };

  return createPortal(
    <div
      ref={dialogRef}
      className={`lv-overlay${open ? '' : ' lv-overlay--leaving'}`}
      role="dialog"
      aria-modal="true"
      aria-label="Live voice conversation"
      data-state={live.state}
      data-talking={Boolean(live.replyText || live.notice)}
      onClick={onScreenClick}
    >
      <div className="lv-stage">
        <div className="lv-orb-wrap">
          <canvas ref={canvasRef} className="lv-orb" onClick={onOrbClick} aria-hidden="true" hidden={webglFailed} />
          {webglFailed ? (
            <div ref={fallbackRef} className="lv-orb-fallback" onClick={onOrbClick} aria-hidden="true" />
          ) : null}
        </div>

        <div className="lv-text" data-snow-soft>
          <div className={`lv-label lv-label--${live.state}`} aria-live="polite">
            <span key={label}>{label}</span>
          </div>

          {fatal && live.notice ? (
            <NoticePanel notice={live.notice} onAction={onNoticeAction} />
          ) : (
            <>
              <p className="lv-you">
                {live.youText
                  ? `“${live.youText}”`
                  : live.state === 'listening' && !live.muted
                    ? 'Ask anything about your documents, just start talking'
                    : live.muted
                      ? 'Your microphone is off. Press the microphone button to talk.'
                      : ''}
              </p>
              <p ref={replyRef} className="lv-reply">
                <FadingWords key={live.youText} text={live.replyText} />
              </p>
              {live.notice ? <NoticePanel notice={live.notice} onAction={onNoticeAction} /> : null}
            </>
          )}
        </div>
      </div>

      <div className="lv-controls">
        <button
          type="button"
          className={`lv-btn${live.muted ? ' lv-btn--on' : ''}`}
          onClick={live.toggleMute}
          aria-pressed={live.muted}
          aria-label={live.muted ? 'Turn microphone on' : 'Turn microphone off'}
          title={live.muted ? 'Turn microphone on' : 'Turn microphone off'}
          disabled={live.state === 'error' || live.state === 'starting'}
        >
          {live.muted ? <MicOff size={18} /> : <Mic size={18} />}
        </button>
        <button
          type="button"
          className="lv-btn"
          onClick={live.interrupt}
          aria-label="Stop the answer"
          title="Stop the answer"
          disabled={!busy}
        >
          <Square size={15} fill="currentColor" />
        </button>
        <button
          type="button"
          className="lv-btn lv-btn--end"
          onClick={close}
          aria-label="End live voice"
          title="End (Esc)"
        >
          <PhoneOff size={18} />
        </button>
      </div>

      <div className="lv-hint">Talk anytime to interrupt · Click outside or press Esc to end</div>
      {showDebug ? <pre ref={debugRef} className="lv-debug" /> : null}
    </div>,
    // Inside the page area, so the sidebar stays in view.
    document.querySelector('.ws-main') ?? document.body,
  );
}

// ------------------------------------------------------------------ crash safety net

interface BoundaryProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}

class LiveVoiceErrorBoundary extends Component<BoundaryProps, { crashed: boolean }> {
  state = { crashed: false };

  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console
    console.error('Live voice screen crashed', error, info.componentStack);
  }

  componentDidUpdate(prev: BoundaryProps): void {
    if (prev.open && !this.props.open && this.state.crashed) this.setState({ crashed: false });
  }

  render(): ReactNode {
    if (!this.state.crashed) return this.props.children;
    if (!this.props.open) return null;
    return createPortal(
      <div className="lv-overlay" role="dialog" aria-modal="true" aria-label="Live voice conversation">
        <div className="lv-stage">
          <div className="lv-notice lv-notice--error lv-notice--fatal" role="alert">
            <XCircle size={20} className="lv-notice__icon" aria-hidden="true" />
            <div className="lv-notice__body">
              <p className="lv-notice__title">Live voice stopped working</p>
              <p className="lv-notice__message">
                Something went wrong on this screen. Your conversation is safe. Close this and type your question, or
                open live voice again.
              </p>
              <div className="lv-notice__actions">
                <button type="button" className="lv-notice__btn lv-notice__btn--primary" onClick={this.props.onClose}>
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>,
      document.body,
    );
  }
}

export function LiveVoiceOverlay(props: LiveVoiceOverlayProps) {
  return (
    <LiveVoiceErrorBoundary open={props.open} onClose={props.onClose}>
      <LiveVoiceScreen {...props} />
    </LiveVoiceErrorBoundary>
  );
}

export default LiveVoiceOverlay;
