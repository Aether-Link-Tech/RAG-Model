// Minimal ambient live voice pill (AL-428) styled for Aether Link's design system.
// Renders non-blockingly directly above PromptComposer so the chat thread, citations,
// and text input stay interactive while talking.
import { Component, useCallback, useEffect, useRef, type ErrorInfo, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Info, Mic, MicOff, PhoneOff, Square, XCircle } from 'lucide-react';
import { useLiveVoice, type LiveAskFn, type LiveVoiceState } from '../../hooks/useLiveVoice';
import type { LiveNotice, LiveNoticeAction } from '../../services/liveVoiceErrors';
import '../../styles/live-voice.css';

export interface LiveVoiceOverlayProps {
  open: boolean;
  onClose: () => void;
  ask: LiveAskFn;
  language?: string | null;
}

const LABELS: Record<LiveVoiceState, string> = {
  idle: 'Ready',
  starting: 'Connecting',
  listening: 'Listening',
  transcribing: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  error: 'Unavailable',
};

const ACTION_LABELS: Record<LiveNoticeAction, string> = {
  retry: 'Try again',
  type: 'Type instead',
  signin: 'Sign in again',
  dismiss: 'OK',
};

const BAR_WEIGHTS = [0.55, 0.85, 1.0, 0.8, 0.5];

function NoticeBanner({ notice, onAction }: { notice: LiveNotice; onAction: (a: LiveNoticeAction) => void }) {
  const Icon = notice.kind === 'error' ? XCircle : notice.kind === 'warning' ? AlertTriangle : Info;
  return (
    <div
      className={`lv-notice lv-notice--${notice.kind}`}
      role={notice.kind === 'info' ? 'status' : 'alert'}
      aria-live={notice.kind === 'info' ? 'polite' : 'assertive'}
    >
      <Icon size={16} className="lv-notice__icon" aria-hidden="true" />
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

function LiveVoiceBar({ open, onClose, ask, language = 'en' }: LiveVoiceOverlayProps) {
  const live = useLiveVoice({ ask, language });
  const navigate = useNavigate();
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const stateRef = useRef(live.state);
  stateRef.current = live.state;
  const mutedRef = useRef(live.muted);
  mutedRef.current = live.muted;
  const debugRef = useRef<HTMLPreElement>(null);
  const showDebug = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('voicedebug');

  const { start, stop } = live;

  const close = useCallback(() => {
    stop();
    onClose();
  }, [stop, onClose]);

  // Start the session when opened (the Live button click is the user gesture that allows audio).
  useEffect(() => {
    if (!open) return;
    void start();
    return () => stop();
  }, [open, start, stop]);

  // Escape closes Live Voice only when no modal/drawer is open on top.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      e.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  // Animate 5 compact audio level bars directly on refs (GPU scaleY, zero React re-renders).
  useEffect(() => {
    if (!open) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let level = 0;
    let raf = 0;

    const frame = (now: number) => {
      const s = stateRef.current;
      const muted = mutedRef.current;
      const target = muted && s === 'listening' ? 0 : live.levelRef.current;
      const want =
        s === 'error'
          ? 0.08
          : muted && s === 'listening'
            ? 0.08
            : s === 'thinking' || s === 'transcribing' || s === 'starting'
              ? 0.22 + 0.14 * (1 + Math.sin(now / 260))
              : Math.min(1, Math.sqrt(target) * 1.35);

      level += (want - level) * (want > level ? 0.45 : 0.14);

      if (debugRef.current) debugRef.current.textContent = live.debugLine();

      for (let i = 0; i < BAR_WEIGHTS.length; i += 1) {
        const el = barRefs.current[i];
        if (!el) continue;
        const wave = reduceMotion ? 0.5 : 0.72 + 0.28 * Math.sin(now / 150 + i * 1.1);
        const scale = Math.max(0.2, Math.min(1, 0.2 + level * BAR_WEIGHTS[i] * wave));
        el.style.transform = `scaleY(${scale.toFixed(3)})`;
      }

      raf = window.requestAnimationFrame(frame);
    };

    raf = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(raf);
  }, [open, live.levelRef, live.debugLine]);

  if (!open) return null;

  const busy = live.state === 'thinking' || live.state === 'speaking' || live.state === 'transcribing';
  const label = live.muted && live.state === 'listening' ? 'Mic off' : LABELS[live.state];

  const hasActiveText = Boolean(live.replyText || live.youText);
  const inlineText =
    live.state === 'speaking' && live.replyText
      ? live.replyText
      : live.youText
        ? `“${live.youText}”`
        : live.replyText
          ? live.replyText
          : live.muted
            ? 'Your microphone is off — click the mic button to talk'
            : live.state === 'starting'
              ? 'Connecting microphone…'
              : live.state === 'thinking'
                ? 'Searching your documents…'
                : live.state === 'error'
                  ? 'Voice unavailable — see notice above'
                  : 'Ask anything about your documents, just start talking';

  const onNoticeAction = (action: LiveNoticeAction) => {
    if (action === 'retry') void live.retry();
    else if (action === 'dismiss') live.dismissNotice();
    else if (action === 'type') {
      close();
      window.setTimeout(() => document.querySelector<HTMLTextAreaElement>('.ws-composer__input')?.focus(), 50);
    } else if (action === 'signin') {
      close();
      navigate('/login');
    }
  };

  return (
    <div
      className="lv-dock"
      role="region"
      aria-label="Live voice conversation"
      data-state={live.state}
      data-muted={live.muted && live.state === 'listening' ? 'true' : 'false'}
      onPointerDown={() => {
        // If the browser paused audio (tab switch, device change), clicking the dock brings it back.
        if (live.notice?.code === 'audio-paused') void live.resumeAudio();
      }}
    >
      {live.notice ? <NoticeBanner notice={live.notice} onAction={onNoticeAction} /> : null}

      <div className="lv-pill">
        <div className="lv-bars" aria-hidden="true">
          {BAR_WEIGHTS.map((_, i) => (
            <span
              key={i}
              ref={(el) => {
                barRefs.current[i] = el;
              }}
              className="lv-bar"
            />
          ))}
        </div>

        <span className={`lv-status lv-status--${live.state}`} aria-live="polite">
          {label}
        </span>

        <span className="lv-divider" aria-hidden="true" />

        <p className={`lv-text${hasActiveText ? ' lv-text--active' : ''}`} title={inlineText}>
          {inlineText}
        </p>

        <div className="lv-controls">
          <button
            type="button"
            className={`lv-btn${live.muted ? ' lv-btn--muted' : ''}`}
            onClick={live.toggleMute}
            aria-pressed={live.muted}
            aria-label={live.muted ? 'Turn microphone on' : 'Turn microphone off'}
            title={live.muted ? 'Turn microphone on' : 'Turn microphone off'}
            disabled={live.state === 'error' || live.state === 'starting'}
          >
            {live.muted ? <MicOff size={15} /> : <Mic size={15} />}
          </button>

          {busy ? (
            <button
              type="button"
              className="lv-btn lv-btn--stop"
              onClick={live.interrupt}
              aria-label="Stop the answer"
              title="Stop the answer"
            >
              <Square size={12} fill="currentColor" />
            </button>
          ) : null}

          <button
            type="button"
            className="lv-btn lv-btn--end"
            onClick={close}
            aria-label="End live voice"
            title="End live voice (Esc)"
          >
            <PhoneOff size={15} />
          </button>
        </div>
      </div>

      {showDebug ? <pre ref={debugRef} className="lv-debug" /> : null}
    </div>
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
    console.error('Live voice bar crashed', error, info.componentStack);
  }

  componentDidUpdate(prev: BoundaryProps): void {
    if (prev.open && !this.props.open && this.state.crashed) this.setState({ crashed: false });
  }

  render(): ReactNode {
    if (!this.state.crashed) return this.props.children;
    if (!this.props.open) return null;
    return (
      <div className="lv-dock" role="region" aria-label="Live voice conversation">
        <div className="lv-notice lv-notice--error" role="alert">
          <XCircle size={16} className="lv-notice__icon" aria-hidden="true" />
          <div className="lv-notice__body">
            <p className="lv-notice__title">Live voice stopped working</p>
            <p className="lv-notice__message">
              Something went wrong with the voice bar. Your conversation is safe — close this and keep typing,
              or open live voice again.
            </p>
            <div className="lv-notice__actions">
              <button type="button" className="lv-notice__btn lv-notice__btn--primary" onClick={this.props.onClose}>
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

export function LiveVoiceOverlay(props: LiveVoiceOverlayProps) {
  return (
    <LiveVoiceErrorBoundary open={props.open} onClose={props.onClose}>
      <LiveVoiceBar {...props} />
    </LiveVoiceErrorBoundary>
  );
}

export default LiveVoiceOverlay;
