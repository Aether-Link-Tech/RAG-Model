// Live voice conversation loop (AL-428):
//   listening -> (you stop talking) -> transcribing -> thinking -> speaking -> listening ...
//
// Interrupting: when you start talking while the agent is thinking or speaking, its reply is PAUSED
// (not dropped). Once your words are transcribed:
//   - a real question/addition -> the old reply is dropped and the new question is asked
//   - "stop", "wait", ...      -> the reply is dropped, nothing is asked
//   - nothing, or just the agent's own words picked up by the mic (echo) -> the reply RESUMES
// So the agent's own voice can at worst cause a short pause, never cut it off.
// The orb tap and the Stop button stop the reply immediately.
//
// Problems: every failure (microphone, connection, speech recognition, answers, voice, session,
// anything unexpected) becomes a plain-language `notice` that says what happened and what to do
// (see services/liveVoiceErrors.ts). Fatal ones stop listening and offer Try again / Type instead.
//
// Questions go through the normal chat pipeline (`ask`), so retrieval, authorization and conversation
// history are exactly the same as for typed questions.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MicVad,
  SentenceSplitter,
  SpeechPlayer,
  TARGET_SAMPLE_RATE,
  cleanForSpeech,
  concatPcm,
  encodeWav,
  looksLikeEcho,
  unstreamedAnswer,
} from '../services/liveAudio';
import * as Notices from '../services/liveVoiceErrors';
import type { LiveNotice } from '../services/liveVoiceErrors';
import { TranscriptionError, synthesizeSpeech, transcribeAudio } from '../services/speechService';

export type LiveVoiceState = 'idle' | 'starting' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'error';

export interface LiveAskResult {
  answer: string | null;
  error: string | null;
  /** HTTP status of a failed question (undefined: the server could not be reached). */
  status?: number;
}

export type LiveAskFn = (
  question: string,
  handlers: { onToken: (chunk: string) => void; signal: AbortSignal },
) => Promise<LiveAskResult>;

export interface UseLiveVoiceOptions {
  ask: LiveAskFn;
  /** Whisper language code; null = auto-detect. */
  language?: string | null;
}

export interface UseLiveVoiceResult {
  state: LiveVoiceState;
  /** What you said (current turn). */
  youText: string;
  /** The agent's reply so far (current turn), without markdown or citation markers. */
  replyText: string;
  /** The sentence being spoken right now (cleaned like replyText); '' when nothing is playing. */
  speakingSentence: string;
  /** The current problem, in plain language, with what to do about it (null when all is well). */
  notice: LiveNotice | null;
  muted: boolean;
  usingBrowserVoice: boolean;
  /** False when the browser could not set up echo-cancelled playback (headphones recommended). */
  echoCancelled: boolean;
  /** Live audio level 0..1 (mic while listening, agent voice while speaking); read it every frame. */
  levelRef: React.MutableRefObject<number>;
  /** One line of live numbers and the last interruption decision (for the ?voicedebug readout). */
  debugLine: () => string;
  start: () => Promise<void>;
  stop: () => void;
  /** Stop and start again (call from a click: the browser needs a gesture to allow audio). */
  retry: () => Promise<void>;
  interrupt: () => void;
  toggleMute: () => void;
  dismissNotice: () => void;
  /** Restart audio the browser suspended (call from a click). */
  resumeAudio: () => Promise<void>;
}

// Saying only one of these stops the agent without asking anything.
const STOP_PHRASE = /^(?:ok(?:ay)?[, ]*)?(?:stop|wait|cancel|never ?mind|be quiet|quiet|shut up|hold on|pause)[.!]*$/i;
const SLOW_ANSWER_MS = 15000; // no words of the answer yet after this long: tell the person
const DID_NOT_CATCH_MIN_SECONDS = 1.0; // shorter silent clips are just noise: no message for those
const REPEATED_FAILURES = 3; // after this many failed transcriptions in a row, suggest typing

export function useLiveVoice({ ask, language = 'en' }: UseLiveVoiceOptions): UseLiveVoiceResult {
  const [state, setStateRaw] = useState<LiveVoiceState>('idle');
  const [youText, setYouText] = useState('');
  const [replyText, setReplyText] = useState('');
  const [speakingSentence, setSpeakingSentence] = useState('');
  const [notice, setNoticeState] = useState<LiveNotice | null>(null);
  const [muted, setMuted] = useState(false);
  const [usingBrowserVoice, setUsingBrowserVoice] = useState(false);
  const [echoCancelled, setEchoCancelled] = useState(true);
  const levelRef = useRef(0);

  const stateRef = useRef<LiveVoiceState>('idle');
  const micRef = useRef<MicVad | null>(null);
  const playerRef = useRef<SpeechPlayer | null>(null);
  const splitterRef = useRef(new SentenceSplitter());
  const sttAbortRef = useRef<AbortController | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);
  const askPromiseRef = useRef<Promise<unknown> | null>(null);
  const askDoneRef = useRef(true);
  // A reply paused because you started talking, and the state to return to if it resumes.
  const pausedFromRef = useRef<'thinking' | 'speaking' | null>(null);
  // Text queued for speaking in the current reply (to recognise the agent's own words as echo).
  const spokenRef = useRef('');
  // An addition before the agent started speaking belongs to the same question: keep its audio /
  // text and join them with what you say next.
  const carryPcmRef = useRef<Float32Array | null>(null);
  const carryTextRef = useRef<string | null>(null);
  const turnRef = useRef(0);
  const decisionRef = useRef('');
  const noticeRef = useRef<LiveNotice | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const slowTimerRef = useRef<number | null>(null);
  const emptyCountRef = useRef(0);
  const sttFailCountRef = useRef(0);
  const offlineRef = useRef(false);
  const askRef = useRef(ask);
  askRef.current = ask;
  const languageRef = useRef(language);
  languageRef.current = language;

  const setState = useCallback((next: LiveVoiceState) => {
    stateRef.current = next;
    setStateRaw(next);
    micRef.current?.setBargeMode(next === 'speaking');
  }, []);

  // ---------------------------------------------------------------- notices

  const clearNoticeTimer = () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = null;
  };

  const showNotice = useCallback((n: LiveNotice | null) => {
    clearNoticeTimer();
    noticeRef.current = n;
    setNoticeState(n);
    if (n && !n.fatal && n.autoHideMs) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (noticeRef.current === n) {
          noticeRef.current = null;
          setNoticeState(null);
        }
      }, n.autoHideMs);
    }
  }, []);

  /** Clear the notice unless it is fatal or still true (offline); used when things move on. */
  const clearPassingNotice = useCallback(() => {
    const n = noticeRef.current;
    if (n && !n.fatal && !(offlineRef.current && n.code === 'offline')) showNotice(null);
  }, [showNotice]);

  const dismissNotice = useCallback(() => {
    if (noticeRef.current?.fatal) return;
    showNotice(null);
  }, [showNotice]);

  const clearSlowTimer = () => {
    if (slowTimerRef.current !== null) window.clearTimeout(slowTimerRef.current);
    slowTimerRef.current = null;
  };

  /** Say a short message aloud (answer problems), then go back to listening. */
  const speakNotice = useCallback((text: string | undefined) => {
    const player = playerRef.current;
    if (!player || !text) {
      if (stateRef.current !== 'idle' && stateRef.current !== 'error') setState('listening');
      return;
    }
    player.begin();
    player.enqueue(text);
    player.end();
  }, [setState]);

  const backToListening = useCallback(() => {
    if (stateRef.current === 'idle' || stateRef.current === 'error') return;
    setState('listening');
  }, [setState]);

  // ---------------------------------------------------------------- reply control

  /** Drop the current reply for good (new question, "stop", Stop button, orb tap). */
  const dropReply = useCallback(() => {
    pausedFromRef.current = null;
    clearSlowTimer();
    playerRef.current?.cancel();
    setSpeakingSentence('');
    splitterRef.current.reset();
    spokenRef.current = '';
    if (!askDoneRef.current) askAbortRef.current?.abort();
  }, []);

  /** Pause the reply while you talk; it may resume if it was not a real interruption. */
  const pauseReply = useCallback(() => {
    const s = stateRef.current;
    if (s !== 'thinking' && s !== 'speaking') return;
    pausedFromRef.current = s;
    playerRef.current?.pause();
    decisionRef.current = `paused (${s})`;
    setState('listening');
  }, [setState]);

  /** It was not a real interruption: carry on where the reply stopped. */
  const resumeReply = useCallback((): boolean => {
    const from = pausedFromRef.current;
    pausedFromRef.current = null;
    const player = playerRef.current;
    if (!from || !player) return false;
    if (!player.isActive && askDoneRef.current) {
      // the reply finished (or failed) while paused and nothing is left to say
      player.resume();
      backToListening();
      return true;
    }
    setState(from); // 'speaking' if the reply started playing while paused (see onSpeakingStart)
    player.resume();
    return true;
  }, [backToListening, setState]);

  /** Stop button / orb tap: stop the agent right now. */
  const interrupt = useCallback(() => {
    const current = stateRef.current;
    turnRef.current += 1;
    sttAbortRef.current?.abort();
    sttAbortRef.current = null;
    carryPcmRef.current = null;
    if (current === 'speaking' || pausedFromRef.current === 'speaking') carryTextRef.current = null;
    dropReply();
    if (current !== 'idle' && current !== 'error' && current !== 'starting') setState('listening');
  }, [dropReply, setState]);

  // ---------------------------------------------------------------- session lifetime

  /** Release the microphone, playback and any request in flight. */
  const teardown = useCallback(() => {
    turnRef.current += 1;
    clearSlowTimer();
    playerRef.current?.dispose();
    playerRef.current = null;
    micRef.current?.stop();
    micRef.current = null;
    sttAbortRef.current?.abort();
    if (!askDoneRef.current) askAbortRef.current?.abort();
    pausedFromRef.current = null;
    carryPcmRef.current = null;
    carryTextRef.current = null;
    spokenRef.current = '';
    splitterRef.current.reset();
    levelRef.current = 0;
    setMuted(false);
  }, []);

  const stop = useCallback(() => {
    teardown();
    showNotice(null);
    setState('idle');
  }, [setState, showNotice, teardown]);

  /** A problem that ends the session: stop everything and show what to do. */
  const fail = useCallback(
    (n: LiveNotice) => {
      teardown();
      showNotice(n);
      setState('error');
    },
    [setState, showNotice, teardown],
  );

  const onUnexpected = useCallback(
    (err: unknown) => {
      // eslint-disable-next-line no-console
      console.error('Live voice stopped unexpectedly', err);
      fail(Notices.unexpected());
    },
    [fail],
  );

  // ---------------------------------------------------------------- asking

  const runAsk = useCallback(
    async (question: string) => {
      const turn = ++turnRef.current;
      // a previous answer may still be streaming: let it finish aborting first
      if (askPromiseRef.current) {
        askAbortRef.current?.abort();
        await askPromiseRef.current.catch(() => {});
      }
      if (turn !== turnRef.current) return;

      clearPassingNotice();
      setYouText(question);
      setReplyText('');
      setSpeakingSentence('');
      setState('thinking');
      pausedFromRef.current = null;
      splitterRef.current.reset();
      spokenRef.current = '';
      playerRef.current?.begin();

      let gotWords = false;
      let streamed = '';
      clearSlowTimer();
      slowTimerRef.current = window.setTimeout(() => {
        if (turn === turnRef.current && !gotWords) showNotice(Notices.slowAnswer());
      }, SLOW_ANSWER_MS);

      const controller = new AbortController();
      askAbortRef.current = controller;
      askDoneRef.current = false;
      const speak = (sentence: string) => {
        spokenRef.current = `${spokenRef.current} ${sentence}`.slice(-2000);
        playerRef.current?.enqueue(sentence);
      };
      const promise = askRef.current(question, {
        signal: controller.signal,
        onToken: (chunk) => {
          if (turn !== turnRef.current) return;
          if (!gotWords) {
            gotWords = true;
            clearSlowTimer();
            if (noticeRef.current?.code === 'slow-answer') showNotice(null);
          }
          streamed += chunk;
          setReplyText((prev) => prev + chunk);
          for (const sentence of splitterRef.current.push(chunk)) speak(sentence);
        },
      });
      askPromiseRef.current = promise;
      let result: LiveAskResult;
      try {
        result = await promise;
      } catch {
        result = { answer: null, error: null, status: undefined };
      } finally {
        askDoneRef.current = true;
        if (askPromiseRef.current === promise) askPromiseRef.current = null;
      }
      clearSlowTimer();
      if (turn !== turnRef.current) return;

      if (result.error !== null || !result.answer) {
        if (!result.error && result.answer === '') {
          // the model answered with nothing at all
          result = { ...result, error: 'The assistant returned an empty answer. Please ask again.' };
        }
        const n = Notices.answerFailed(result.status, result.error);
        pausedFromRef.current = null;
        carryTextRef.current = null;
        if (n.fatal) {
          fail(n);
          return;
        }
        playerRef.current?.cancel();
        setReplyText('');
        setSpeakingSentence('');
        showNotice(n);
        speakNotice(n.speak); // so you know what happened without looking at the screen
        return;
      }
      setReplyText(result.answer); // final, citation-checked text
      // an answer that arrived whole (no streamed words) has not been spoken yet
      const whole = unstreamedAnswer(streamed, result.answer);
      if (whole) for (const sentence of splitterRef.current.push(whole)) speak(sentence);
      for (const sentence of splitterRef.current.flush()) speak(sentence);
      playerRef.current?.end();
    },
    [clearPassingNotice, fail, setState, showNotice, speakNotice],
  );

  // ---------------------------------------------------------------- what you said

  const handleUtterance = useCallback(
    async (pcm: Float32Array) => {
      const wasPaused = pausedFromRef.current !== null;
      if (offlineRef.current) {
        // nothing can be sent while offline; the notice is already showing
        carryPcmRef.current = null;
        if (wasPaused) resumeReply();
        else backToListening();
        showNotice(Notices.offline());
        return;
      }
      const audio = concatPcm(carryPcmRef.current, pcm);
      carryPcmRef.current = audio;
      const turn = ++turnRef.current;
      // keep the paused look ("Listening") while we work out what you said
      if (!wasPaused) setState('transcribing');
      const controller = new AbortController();
      sttAbortRef.current = controller;
      let text = '';
      try {
        const res = await transcribeAudio(encodeWav(audio), {
          language: languageRef.current,
          filename: 'live.wav',
          signal: controller.signal,
        });
        text = res.text.trim();
      } catch (err) {
        if (controller.signal.aborted || turn !== turnRef.current) return;
        carryPcmRef.current = null;
        sttFailCountRef.current += 1;
        const status = err instanceof TranscriptionError ? err.status : undefined;
        const n = Notices.transcriptionFailed(status, sttFailCountRef.current >= REPEATED_FAILURES);
        if (n.fatal) {
          fail(n);
          return;
        }
        showNotice(n);
        if (!(wasPaused && resumeReply())) backToListening();
        return;
      }
      if (turn !== turnRef.current) return;
      sttAbortRef.current = null;
      carryPcmRef.current = null;
      sttFailCountRef.current = 0;

      // nothing said, or the mic only heard the agent itself: carry on with the reply
      if (!text || (wasPaused && looksLikeEcho(text, spokenRef.current))) {
        decisionRef.current = text ? `resumed: echo "${text.slice(0, 40)}"` : 'resumed: nothing said';
        if (wasPaused && resumeReply()) return;
        const pending = carryTextRef.current;
        if (!text && pending && !askPromiseRef.current) {
          void runAsk(pending).catch(onUnexpected);
          return;
        }
        if (!text && audio.length / TARGET_SAMPLE_RATE >= DID_NOT_CATCH_MIN_SECONDS) {
          emptyCountRef.current += 1;
          showNotice(Notices.didNotCatch(emptyCountRef.current >= 2));
        }
        backToListening();
        return;
      }
      emptyCountRef.current = 0;
      if (STOP_PHRASE.test(text)) {
        decisionRef.current = `stopped: "${text}"`;
        carryTextRef.current = null;
        dropReply();
        backToListening();
        return;
      }
      // a real question: replace the paused reply; before the agent spoke, it extends the same question
      const extendsQuestion = pausedFromRef.current === 'thinking' && carryTextRef.current;
      const question = extendsQuestion ? `${carryTextRef.current} ${text}` : text;
      if (wasPaused) decisionRef.current = `new question: "${text.slice(0, 40)}"`;
      dropReply();
      carryTextRef.current = question;
      void runAsk(question).catch(onUnexpected);
    },
    [backToListening, dropReply, fail, onUnexpected, resumeReply, runAsk, setState, showNotice],
  );

  // ---------------------------------------------------------------- start

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle' && stateRef.current !== 'error') return;
    showNotice(null);
    setYouText('');
    setReplyText('');
    setSpeakingSentence('');
    setUsingBrowserVoice(false);
    setEchoCancelled(true);
    emptyCountRef.current = 0;
    sttFailCountRef.current = 0;
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      fail(Notices.insecurePage());
      return;
    }
    if (!MicVad.isSupported()) {
      fail(Notices.browserUnsupported());
      return;
    }
    setState('starting');

    try {
      const player = new SpeechPlayer({
        synthesize: (text, signal) => synthesizeSpeech(text, { signal }),
        onSpeakingStart: () => {
          carryTextRef.current = null; // the answer has started: no more joining
          carryPcmRef.current = null;
          if (pausedFromRef.current) pausedFromRef.current = 'speaking';
          else setState('speaking');
        },
        onSentenceStart: (text) => setSpeakingSentence(cleanForSpeech(text)),
        onIdle: () => {
          setSpeakingSentence('');
          if (pausedFromRef.current) return; // decided when your words are transcribed
          if (stateRef.current === 'speaking' || (stateRef.current === 'thinking' && askDoneRef.current)) {
            backToListening();
          }
        },
        onLevel: (level) => {
          if (stateRef.current === 'speaking') levelRef.current = level;
        },
        onFallback: () => {
          setUsingBrowserVoice(true);
          const hasBrowserVoice = typeof window !== 'undefined' && 'speechSynthesis' in window;
          showNotice(hasBrowserVoice ? Notices.backupVoice() : Notices.noVoice());
        },
      });
      player.unlock(); // inside the click handler, so the browser allows audio playback
      playerRef.current = player;

      const mic = new MicVad({
        getOutputLevel: () => playerRef.current?.outputLevel() ?? 0,
        onSpeechStart: () => {
          const s = stateRef.current;
          if (s === 'speaking' || s === 'thinking') pauseReply();
          else if (s === 'transcribing') {
            // you kept talking after a short pause: drop that transcription, the audio is carried over
            turnRef.current += 1;
            sttAbortRef.current?.abort();
            sttAbortRef.current = null;
            setState('listening');
          }
        },
        onSpeechEnd: (pcm) => void handleUtterance(pcm).catch(onUnexpected),
        onMisfire: () => {
          // a cough or a burst of echo: nothing to transcribe, carry on with the reply
          if (pausedFromRef.current) {
            decisionRef.current = 'resumed: too short';
            resumeReply();
          }
        },
        onLevel: (level) => {
          const s = stateRef.current;
          if (s === 'listening' || s === 'transcribing') levelRef.current = level;
        },
        onMicLost: () => fail(Notices.micDisconnected()),
        onSuspended: () => showNotice(Notices.audioPaused()),
      });
      try {
        await Promise.all([mic.start(), player.prepareOutput()]);
      } catch (err) {
        mic.stop();
        player.dispose();
        playerRef.current = null;
        fail(Notices.micProblem(err));
        return;
      }
      if (playerRef.current !== player) {
        mic.stop(); // closed while starting
        return;
      }
      setEchoCancelled(player.echoCancelled);
      micRef.current = mic;
      setState('listening');
      if (offlineRef.current) showNotice(Notices.offline());
      else if (!player.echoCancelled) showNotice(Notices.noEchoCancellation());
    } catch (err) {
      onUnexpected(err);
    }
  }, [backToListening, fail, handleUtterance, onUnexpected, pauseReply, resumeReply, setState, showNotice]);

  const retry = useCallback(async () => {
    teardown();
    setState('idle');
    await start();
  }, [setState, start, teardown]);

  const resumeAudio = useCallback(async () => {
    const micOk = (await micRef.current?.resume()) ?? true;
    await playerRef.current?.wake();
    if (micOk && noticeRef.current?.code === 'audio-paused') showNotice(null);
  }, [showNotice]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      micRef.current?.setMuted(next);
      if (next) levelRef.current = 0;
      return next;
    });
  }, []);

  // Going offline / coming back, while a session is open.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    offlineRef.current = typeof navigator !== 'undefined' && navigator.onLine === false;
    const onOffline = () => {
      offlineRef.current = true;
      if (stateRef.current !== 'idle' && stateRef.current !== 'error') showNotice(Notices.offline());
    };
    const onOnline = () => {
      offlineRef.current = false;
      if (noticeRef.current?.code === 'offline') showNotice(null);
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [showNotice]);

  const debugLine = useCallback((): string => {
    const m = micRef.current?.stats();
    const f = (n: number) => n.toFixed(3);
    const numbers = m
      ? `mic ${f(m.mic)} · out ${f(m.out)} · need ${f(Math.max(m.threshold, m.barge && m.out >= 0.005 ? m.out * m.coupling * 2 : 0))} · echo ratio ${f(m.coupling)} · noise ${f(m.noiseFloor)}`
      : 'mic off';
    const echo = playerRef.current?.echoCancelled ? 'AEC on' : 'AEC off';
    return `${numbers} · ${echo} · last: ${decisionRef.current || '-'}`;
  }, []);

  // Release the microphone and timers if the page unmounts mid-session.
  useEffect(
    () => () => {
      teardown();
      clearNoticeTimer();
    },
    [teardown],
  );

  return {
    state,
    youText,
    replyText: cleanForSpeech(replyText),
    speakingSentence,
    notice,
    muted,
    usingBrowserVoice,
    echoCancelled,
    levelRef,
    debugLine,
    start,
    stop,
    retry,
    interrupt,
    toggleMute,
    dismissNotice,
    resumeAudio,
  };
}
