import * as React from 'react';
import { ArrowUp, AudioLines, Loader2, Mic, Paperclip, Square, X } from 'lucide-react';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';

export type PromptComposerStatus = 'ready' | 'submitted' | 'streaming' | 'error';
export type PromptComposerSubmitOn = 'enter' | 'mod+enter';

export interface PromptComposerItem {
  value: string;
  label: string;
  description?: string;
  group?: string;
  icon?: React.ReactNode;
  keywords?: string[];
}

export interface PromptComposerModel {
  value: string;
  label: string;
  description?: string;
}

export interface PromptComposerSubmit {
  text: string;
  attachments: File[];
  model?: string;
}

export interface PromptComposerProps {
  value?: string;
  onValueChange?: (value: string) => void;
  onSubmit?: (message: PromptComposerSubmit) => boolean | void | Promise<boolean | void>;
  onStop?: () => void;
  status?: PromptComposerStatus;
  submitOn?: PromptComposerSubmitOn;
  models?: PromptComposerModel[];
  defaultModel?: string;
  mentions?: PromptComposerItem[];
  commands?: PromptComposerItem[];
  accept?: string | false;
  maxFiles?: number;
  maxLength?: number;
  counter?: 'none' | 'characters' | 'tokens';
  placeholder?: string;
  disabled?: boolean;
  header?: React.ReactNode;
  actions?: React.ReactNode;
  errorMessage?: React.ReactNode;
  voiceEnabled?: boolean;
  voiceLanguage?: string | null;
  /** Show the "Live" button (full-screen live voice conversation). */
  liveEnabled?: boolean;
  /** A live voice session is open: dictation is disabled meanwhile. */
  liveActive?: boolean;
  onLiveStart?: () => void;
  className?: string;
}

export function mergeTranscriptionText(
  existing: string,
  transcript: string,
  maxLength?: number,
): string {
  const clean = transcript.trim();
  if (!clean) return existing;
  const merged = !existing
    ? clean
    : /\s$/.test(existing)
      ? `${existing}${clean}`
      : `${existing} ${clean}`;
  if (typeof maxLength === 'number' && maxLength > 0 && merged.length > maxLength) {
    return merged.slice(0, maxLength);
  }
  return merged;
}

function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

function matchTrigger(text: string): { mode: '@' | '/'; query: string; start: number } | null {
  // Match "/" only at the start of the input
  const cmdMatch = /^\/([^\s]*)$/.exec(text);
  if (cmdMatch) {
    return { mode: '/', query: cmdMatch[1], start: 0 };
  }
  // Match "@" at start or after whitespace
  const mentionMatch = /(?:^|\s)@([^\s]*)$/.exec(text);
  if (mentionMatch) {
    const atIndex = text.lastIndexOf('@');
    return { mode: '@', query: mentionMatch[1], start: atIndex };
  }
  return null;
}

function filterItems(items: PromptComposerItem[], query: string): PromptComposerItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (item) =>
      item.label.toLowerCase().includes(q) ||
      item.value.toLowerCase().includes(q) ||
      item.description?.toLowerCase().includes(q) ||
      item.keywords?.some((k) => k.toLowerCase().includes(q)),
  );
}

export function PromptComposer({
  value: controlledValue,
  onValueChange,
  onSubmit,
  onStop,
  status = 'ready',
  submitOn = 'enter',
  models,
  defaultModel,
  mentions = [],
  commands = [],
  accept = 'image/*,.pdf,.csv',
  maxFiles = 4,
  maxLength,
  counter = 'characters',
  placeholder = 'Ask anything about your documents (type @ for files, / for commands)',
  disabled = false,
  header,
  actions,
  errorMessage = 'Something went wrong. Send it again.',
  voiceEnabled = false,
  voiceLanguage = 'en',
  liveEnabled = false,
  liveActive = false,
  onLiveStart,
  className,
}: PromptComposerProps) {
  const [uncontrolled, setUncontrolled] = React.useState('');
  const text = controlledValue ?? uncontrolled;
  const textRef = React.useRef(text);
  textRef.current = text;
  const setText = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolled(next);
      onValueChange?.(next);
    },
    [controlledValue, onValueChange],
  );

  const [files, setFiles] = React.useState<File[]>([]);
  const [model, setModel] = React.useState(defaultModel ?? models?.[0]?.value ?? '');
  const [menuState, setMenuState] = React.useState<{
    mode: '@' | '/';
    query: string;
    start: number;
  } | null>(null);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const optionRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const listboxId = React.useId();

  const voice = useVoiceRecorder({
    language: voiceLanguage,
    onTranscribed: (transcript) => {
      const next = mergeTranscriptionText(textRef.current, transcript, maxLength);
      setText(next);
      setMenuState(null);
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.length, next.length);
      });
    },
  });

  React.useEffect(() => {
    if (!voiceEnabled || voice.status !== 'recording') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        voice.cancelRecording();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [voiceEnabled, voice.status, voice.cancelRecording]);

  React.useEffect(() => {
    if (defaultModel !== undefined) {
      setModel(defaultModel);
      return;
    }
    if (models && models.length > 0) {
      setModel((prev) => (models.some((m) => m.value === prev) ? prev : models[0].value));
    }
  }, [defaultModel, models]);

  React.useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const activeItems = React.useMemo(() => {
    if (!menuState) return [];
    const pool = menuState.mode === '@' ? mentions : commands;
    return filterItems(pool, menuState.query);
  }, [menuState, mentions, commands]);

  React.useEffect(() => {
    if (!menuState || activeItems.length === 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, menuState, activeItems.length]);

  const handleTextChange = (next: string) => {
    if (voice.error) voice.clearError();
    setText(next);
    const trigger = matchTrigger(next);
    if (trigger) {
      const pool = trigger.mode === '@' ? mentions : commands;
      if (pool.length > 0) {
        setMenuState(trigger);
        setActiveIndex(0);
        return;
      }
    }
    setMenuState(null);
  };

  const insertItem = (item: PromptComposerItem) => {
    if (!menuState) return;
    const prefix = text.slice(0, menuState.start);
    const inserted = menuState.mode === '/' ? `/${item.label} ` : `@${item.label} `;
    setText(`${prefix}${inserted}`);
    setMenuState(null);
    textareaRef.current?.focus();
  };

  const triggerSubmit = async () => {
    if (disabled || status === 'submitted' || status === 'streaming') return;
    if (!text.trim() && files.length === 0) return;
    const result = await onSubmit?.({ text: text.trim(), attachments: files, model: model || undefined });
    if (result === false) return;
    setText('');
    setFiles([]);
    setMenuState(null);
  };

  const countLabel = React.useMemo(() => {
    if (counter === 'none') return null;
    const val = counter === 'tokens' ? Math.ceil(text.length / 4) : text.length;
    return maxLength ? `${val}/${maxLength}` : `${val} ${counter === 'tokens' ? 'tok' : 'chr'}`;
  }, [counter, text.length, maxLength]);

  return (
    <div data-slot="prompt-composer" className={cn('ws-composer relative', className)}>
      {menuState && activeItems.length > 0 ? (
        <div
          id={listboxId}
          role="listbox"
          aria-label={menuState.mode === '@' ? 'Mentions' : 'Commands'}
          className="mb-2 max-h-48 overflow-y-auto rounded-xl border border-white/10 bg-[#18181b] p-1 shadow-lg"
        >
          {activeItems.map((item, idx) => (
            <button
              key={item.value}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              id={`${listboxId}-opt-${idx}`}
              type="button"
              role="option"
              aria-selected={idx === activeIndex}
              onClick={() => insertItem(item)}
              className={cn(
                'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-start text-xs transition-colors',
                idx === activeIndex
                  ? 'bg-white/10 text-white'
                  : 'text-zinc-400 hover:bg-white/5 hover:text-white',
              )}
            >
              <span className="flex items-center gap-2 font-medium text-white">
                {item.icon}
                {menuState.mode === '/' ? `/${item.label}` : `@${item.label}`}
              </span>
              {item.description ? (
                <span className="truncate text-[11px] text-zinc-400">{item.description}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {header}

      {files.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-1.5 px-1">
          {files.map((file, i) => (
            <span
              key={`${file.name}-${file.size}-${i}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-zinc-200"
            >
              <span className="max-w-[160px] truncate">{file.name}</span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                className="-mr-1 rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ws-violet)]"
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <textarea
        ref={textareaRef}
        className="ws-composer__input"
        rows={2}
        value={text}
        disabled={disabled}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-expanded={Boolean(menuState && activeItems.length > 0)}
        aria-controls={menuState && activeItems.length > 0 ? listboxId : undefined}
        aria-activedescendant={
          menuState && activeItems.length > 0 ? `${listboxId}-opt-${activeIndex}` : undefined
        }
        onChange={(e) => handleTextChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (menuState && activeItems.length > 0) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((i) => (i + 1) % activeItems.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((i) => (i - 1 + activeItems.length) % activeItems.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              insertItem(activeItems[activeIndex] ?? activeItems[0]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setMenuState(null);
              return;
            }
          }
          if (e.key === 'Enter') {
            const mod = e.metaKey || e.ctrlKey;
            if ((submitOn === 'enter' && !e.shiftKey) || (submitOn === 'mod+enter' && mod)) {
              e.preventDefault();
              triggerSubmit();
            }
          }
        }}
      />

      {status === 'error' ? (
        <p className="px-2 pb-1 text-xs text-red-400" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {voiceEnabled && voice.error ? (
        <p className="px-2 pb-1 text-xs text-red-400" role="alert">
          {voice.error}
        </p>
      ) : null}

      <div className="ws-composer__bar">
        <div className="ws-composer__left">
          {accept !== false ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept={accept}
                multiple
                className="hidden"
                onChange={(e) => {
                  const picked = Array.from(e.target.files ?? []);
                  setFiles((prev) => {
                    const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
                    const unique = picked.filter((f) => !seen.has(`${f.name}:${f.size}`));
                    return [...prev, ...unique].slice(0, maxFiles);
                  });
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={disabled}
                aria-label="Attach files"
                title="Attach files"
                onClick={() => fileInputRef.current?.click()}
                className="ws-icon-btn"
              >
                <Paperclip size={15} />
              </button>
            </>
          ) : null}

          {models && models.length > 0 ? (
            <select
              aria-label="Select model"
              value={model}
              disabled={disabled}
              onChange={(e) => setModel(e.target.value)}
              className="h-7 rounded-lg border border-white/10 bg-transparent px-2 text-xs text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ws-violet)]"
            >
              {models.map((m) => (
                <option key={m.value} value={m.value} className="bg-zinc-900">
                  {m.label}
                </option>
              ))}
            </select>
          ) : null}

          {actions}
        </div>

        <div className="ws-composer__right">
          {countLabel ? (
            <span dir="ltr" className="ws-composer__count text-[11px] tabular-nums text-zinc-400">
              {countLabel}
            </span>
          ) : null}

          {voiceEnabled ? (
            voice.status === 'recording' ? (
              <button
                type="button"
                className="ws-voice-btn ws-voice-btn--recording"
                aria-label="Stop voice recording"
                title="Stop recording · Esc to cancel"
                onClick={voice.stopRecording}
              >
                <span className="ws-voice-bars" aria-hidden="true">
                  <span
                    className="ws-voice-bar"
                    style={{ height: `${(3.5 + voice.audioLevels[0] * 7.5).toFixed(1)}px` }}
                  />
                  <span
                    className="ws-voice-bar ws-voice-bar--center"
                    style={{ height: `${(4.5 + voice.audioLevels[1] * 9.5).toFixed(1)}px` }}
                  />
                  <span
                    className="ws-voice-bar"
                    style={{ height: `${(3.5 + voice.audioLevels[2] * 7.5).toFixed(1)}px` }}
                  />
                </span>
              </button>
            ) : voice.status === 'transcribing' ? (
              <button
                type="button"
                className="ws-voice-btn ws-voice-btn--transcribing"
                aria-label="Transcribing audio"
                title="Transcribing…"
                disabled
              >
                <Loader2 size={14} className="ws-voice-btn__spin" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="ws-icon-btn"
                aria-label="Record voice message"
                title="Dictate: speak, then edit and send"
                disabled={disabled || liveActive || status === 'submitted' || status === 'streaming'}
                onClick={() => {
                  void voice.startRecording();
                }}
              >
                <Mic size={15} />
              </button>
            )
          ) : null}

          {liveEnabled ? (
            <button
              type="button"
              className={cn('ws-live-btn', liveActive && 'ws-live-btn--active')}
              aria-label="Start live voice conversation"
              title="Live: talk with the assistant, it answers out loud"
              disabled={disabled || liveActive || status === 'submitted' || status === 'streaming'}
              onClick={() => {
                // only one voice mode at a time: drop any dictation in progress
                if (voice.status === 'recording' || voice.status === 'transcribing') voice.cancelRecording();
                onLiveStart?.();
              }}
            >
              <AudioLines size={14} aria-hidden="true" />
              <span>Live</span>
            </button>
          ) : null}

          {status === 'streaming' ? (
            <button
              type="button"
              className="ws-send-btn ws-send-btn--stop"
              aria-label="Stop generating"
              title="Stop generating"
              onClick={onStop}
            >
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              className="ws-send-btn"
              aria-label="Send message"
              title="Send message"
              disabled={disabled || status === 'submitted' || (!text.trim() && files.length === 0)}
              onClick={triggerSubmit}
            >
              <ArrowUp size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default PromptComposer;
