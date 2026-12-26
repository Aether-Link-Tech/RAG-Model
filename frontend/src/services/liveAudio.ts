// Live voice audio helpers (no dependencies):
//   MicVad       microphone capture + voice activity detection; hands back each utterance as 16 kHz PCM
//   SpeechPlayer plays the agent's reply sentence by sentence (server TTS, browser voice as fallback)
//   SentenceSplitter turns streamed answer tokens into speakable sentences
//   encodeWav / cleanForSpeech small utilities
//
// VAD: energy (RMS) against an adaptive noise floor. While the agent is speaking ("barge mode") three
// things keep its own voice from counting as you:
//   1. the reply is played through a local WebRTC loopback, so Chrome's echo canceller (which only
//      knows about WebRTC audio) removes it from the microphone signal;
//   2. the VAD compares the mic level with the agent's output level and learns how much of the agent
//      leaks into the mic (the "coupling"); only speech clearly above that leak counts;
//   3. a detected interruption only *pauses* the reply; useLiveVoice resumes it if the transcript turns
//      out empty or is just the agent's own words.

export const TARGET_SAMPLE_RATE = 16000;

const PREROLL_MS = 400; // audio kept from just before speech starts, so the first word is not clipped
const START_MS = 140; // speech needed to start an utterance
const BARGE_START_MS = 220; // ... while the agent is talking
const ECHO_MARGIN = 2.0; // while the agent talks, the mic must be this many times above the learned echo
const ECHO_WINDOW_MS = 300; // output-to-mic delay we allow for (speaker, room, WebRTC jitter buffer)
const END_SILENCE_MS = 750; // silence that ends an utterance
const MIN_VOICED_MS = 300; // shorter bursts (a click, a cough) are dropped
const MAX_UTTERANCE_MS = 30000;

export interface MicVadOptions {
  onSpeechStart?: () => void;
  onSpeechEnd?: (pcm16k: Float32Array) => void;
  /** Speech started but was too short to be an utterance. */
  onMisfire?: () => void;
  /** Normalized mic level 0..1, called for every audio frame (~20 ms). */
  onLevel?: (level: number) => void;
  /** Raw RMS of what the agent is playing right now (0 when silent), for echo-aware detection. */
  getOutputLevel?: () => number;
  /** The microphone stopped delivering audio (unplugged, disabled, permission revoked). */
  onMicLost?: () => void;
  /** The browser suspended audio processing (tab switch, device change); call resume() from a click. */
  onSuspended?: () => void;
}

const WORKLET_SOURCE = `
class LiveVadCapture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('live-vad-capture', LiveVadCapture);
`;

function rmsOf(frame: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

function concat(frames: Float32Array[]): Float32Array {
  let total = 0;
  for (const f of frames) total += f.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const f of frames) {
    out.set(f, offset);
    offset += f.length;
  }
  return out;
}

/** Linear-interpolation resample (good enough for speech recognition). */
export function resample(input: Float32Array, fromRate: number, toRate = TARGET_SAMPLE_RATE): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const length = Math.floor(input.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function concatPcm(a: Float32Array | null, b: Float32Array): Float32Array {
  return a && a.length ? concat([a, b]) : b;
}

/** 16-bit mono PCM WAV. */
export function encodeWav(pcm: Float32Array, sampleRate = TARGET_SAMPLE_RATE): Blob {
  const buffer = new ArrayBuffer(44 + pcm.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i += 1) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Pure VAD state machine: feed it RMS frames, it says when an utterance starts and ends.
 * Kept separate from the Web Audio plumbing so it can be unit tested.
 */
export class VadMachine {
  noiseFloor = 0.008;
  barge = false;
  muted = false;
  /** Mic RMS per unit of output RMS that is just echo. Starts cautious and learns the real value. */
  coupling = 0.6;
  private speaking = false;
  private candidateMs = 0;
  private voicedMs = 0;
  private silenceMs = 0;
  private totalMs = 0;

  startThreshold(): number {
    // Same bar while the agent talks: Chrome's echo canceller already turns your voice down during
    // double talk, and the echo-ratio check in isVoice() is what rejects the agent's own voice.
    return Math.max(0.016, this.noiseFloor * 3.2);
  }

  /** Current numbers, for the ?voicedebug readout. */
  stats(): { noiseFloor: number; coupling: number; threshold: number } {
    return { noiseFloor: this.noiseFloor, coupling: this.coupling, threshold: this.startThreshold() };
  }

  private continueThreshold(): number {
    return Math.max(0.01, this.noiseFloor * 2);
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }

  /** Is this frame your voice (and not just the agent's echo)? Learns the echo level on the way. */
  private isVoice(rms: number, outRms: number): boolean {
    if (rms < this.startThreshold()) {
      if (this.barge) this.learnEcho(rms, outRms);
      return false;
    }
    if (!this.barge || outRms < 0.005) return true;
    if (rms > outRms * this.coupling * ECHO_MARGIN) return true;
    this.learnEcho(rms, outRms);
    return false;
  }

  private learnEcho(rms: number, outRms: number): void {
    if (outRms < 0.02) return; // too quiet to tell
    const ratio = Math.min(3, Math.max(0.01, rms / outRms));
    this.coupling = this.coupling * 0.97 + ratio * 0.03;
  }

  /**
   * Returns what happened on this frame. `outRms` is the loudest agent output level over the last
   * ~300 ms (0 when the agent is silent).
   */
  push(rms: number, frameMs: number, outRms = 0): 'none' | 'candidate' | 'start' | 'end' | 'misfire' | 'reset' {
    if (this.muted) {
      const was = this.speaking || this.candidateMs > 0;
      this.reset();
      return was ? 'reset' : 'none';
    }
    if (!this.speaking) {
      if (this.isVoice(rms, outRms)) {
        this.candidateMs += frameMs;
        const need = this.barge ? BARGE_START_MS : START_MS;
        if (this.candidateMs >= need) {
          this.speaking = true;
          this.voicedMs = this.candidateMs;
          this.totalMs = this.candidateMs;
          this.silenceMs = 0;
          return 'start';
        }
        return 'candidate';
      }
      const hadCandidate = this.candidateMs > 0;
      this.candidateMs = 0;
      // learn the room's noise only from quiet frames
      if (rms < this.noiseFloor * 3) {
        this.noiseFloor = Math.min(0.05, Math.max(0.002, this.noiseFloor * 0.995 + rms * 0.005));
      }
      return hadCandidate ? 'reset' : 'none';
    }
    this.totalMs += frameMs;
    if (rms < this.continueThreshold()) this.silenceMs += frameMs;
    else {
      this.silenceMs = 0;
      this.voicedMs += frameMs;
    }
    if (this.silenceMs >= END_SILENCE_MS || this.totalMs >= MAX_UTTERANCE_MS) {
      const voiced = this.voicedMs;
      this.reset();
      return voiced >= MIN_VOICED_MS ? 'end' : 'misfire';
    }
    return 'none';
  }

  reset(): void {
    this.speaking = false;
    this.candidateMs = 0;
    this.voicedMs = 0;
    this.silenceMs = 0;
    this.totalMs = 0;
  }
}

export class MicVad {
  private opts: MicVadOptions;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioWorkletNode | ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private sink: GainNode | null = null;
  private vad = new VadMachine();
  private preroll: Float32Array[] = [];
  private segment: Float32Array[] = [];
  private outLevels: number[] = [];

  constructor(opts: MicVadOptions) {
    this.opts = opts;
  }

  static isSupported(): boolean {
    return (
      typeof window !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof (window.AudioContext ?? (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext) !==
        'undefined'
    );
  }

  private lastMic = 0;
  private lastOut = 0;

  /** Numbers for the ?voicedebug readout. */
  stats(): { mic: number; out: number; noiseFloor: number; coupling: number; threshold: number; barge: boolean } {
    return { mic: this.lastMic, out: this.lastOut, barge: this.vad.barge, ...this.vad.stats() };
  }

  /** Stricter detection while the agent is speaking (barge-in needs clear, sustained speech). */
  setBargeMode(on: boolean): void {
    this.vad.barge = on;
  }

  setMuted(on: boolean): void {
    this.vad.muted = on;
    if (on) {
      this.segment = [];
      this.opts.onLevel?.(0);
    }
  }

  async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    this.ctx = ctx;
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    this.source = ctx.createMediaStreamSource(this.stream);
    // processors must reach the destination to keep running; a zero gain keeps the mic inaudible
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    this.sink.connect(ctx.destination);

    const onFrame = (frame: Float32Array) => this.handleFrame(frame);
    let worklet: AudioWorkletNode | null = null;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
      const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      try {
        await ctx.audioWorklet.addModule(url);
        worklet = new AudioWorkletNode(ctx, 'live-vad-capture');
        worklet.port.onmessage = (e: MessageEvent<Float32Array>) => onFrame(e.data);
      } catch {
        worklet = null;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (worklet) {
      this.node = worklet;
    } else {
      // Fallback for browsers without AudioWorklet (deprecated API, but widely available).
      const sp = ctx.createScriptProcessor(1024, 1, 1);
      sp.onaudioprocess = (e) => onFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
      this.node = sp;
    }
    this.source.connect(this.node);
    this.node.connect(this.sink);

    const stream = this.stream;
    stream.getAudioTracks().forEach((track) => {
      track.addEventListener('ended', () => {
        if (this.stream === stream) this.opts.onMicLost?.();
      });
    });
    ctx.onstatechange = () => {
      if (this.ctx === ctx && ctx.state !== 'running' && ctx.state !== 'closed') this.opts.onSuspended?.();
    };
  }

  /** Resume audio processing after the browser suspended it (must be called from a user gesture). */
  async resume(): Promise<boolean> {
    if (!this.ctx) return false;
    await this.ctx.resume().catch(() => {});
    return this.ctx.state === 'running';
  }

  private handleFrame(frame: Float32Array): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const frameMs = (frame.length / ctx.sampleRate) * 1000;
    const rms = rmsOf(frame);
    if (!this.vad.muted) {
      this.opts.onLevel?.(Math.min(1, Math.max(0, (rms - this.vad.noiseFloor) / 0.12)));
    }
    // the agent's voice reaches the mic a little later than we play it: use the loudest recent output
    this.outLevels.push(this.opts.getOutputLevel?.() ?? 0);
    const keepOut = Math.max(1, Math.ceil(ECHO_WINDOW_MS / frameMs));
    if (this.outLevels.length > keepOut) this.outLevels.splice(0, this.outLevels.length - keepOut);
    this.lastMic = rms;
    this.lastOut = Math.max(...this.outLevels);
    const event = this.vad.push(rms, frameMs, this.lastOut);

    if (this.vad.isSpeaking || event === 'end' || event === 'misfire') {
      this.segment.push(frame);
    } else if (event === 'candidate') {
      this.segment.push(frame);
    } else {
      // idle: candidate frames fall back into the preroll ring
      if (this.segment.length) {
        this.preroll.push(...this.segment);
        this.segment = [];
      }
      this.preroll.push(frame);
      const keep = Math.ceil(PREROLL_MS / frameMs);
      if (this.preroll.length > keep) this.preroll.splice(0, this.preroll.length - keep);
    }

    if (event === 'start') {
      this.segment = [...this.preroll, ...this.segment];
      this.preroll = [];
      this.opts.onSpeechStart?.();
    } else if (event === 'end') {
      const pcm = resample(concat(this.segment), ctx.sampleRate);
      this.segment = [];
      this.opts.onSpeechEnd?.(pcm);
    } else if (event === 'misfire') {
      this.segment = [];
      this.opts.onMisfire?.();
    }
  }

  stop(): void {
    try {
      this.source?.disconnect();
      this.node?.disconnect();
      this.sink?.disconnect();
    } catch {
      /* already disconnected */
    }
    if (this.node && 'port' in this.node) this.node.port.onmessage = null;
    if (this.ctx) this.ctx.onstatechange = null;
    const stream = this.stream;
    this.stream = null; // first, so stopping the tracks below is not reported as a lost microphone
    stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.node = null;
    this.source = null;
    this.sink = null;
    this.preroll = [];
    this.segment = [];
    this.vad.reset();
  }
}

// ------------------------------------------------------------------ text helpers

/** Remove markdown, links and [1]-style citations so they are neither shown under the orb nor spoken. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[(?:\d+(?:\s*[,-]\s*\d+)*)\]/g, '')
    .replace(/[*_`#>|~]+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Text still to speak when an answer is final. Answers the backend sends whole, with no streamed
 * words (such as "The uploaded documents do not contain enough information..."), are spoken in
 * full; a streamed answer was already spoken sentence by sentence, so nothing is added.
 */
export function unstreamedAnswer(streamed: string, answer: string): string {
  return streamed.trim() ? '' : answer.trim();
}

const SENTENCE_END = /[.!?…]+["')\]]*(?=\s)|\n+/g;
const MIN_SENTENCE = 12; // very short pieces ("Yes.") are joined with the next one
const SOFT_LIMIT = 220; // no sentence end in sight: break at a comma or space

export class SentenceSplitter {
  private buffer = '';

  /** Feed streamed tokens; returns complete sentences ready to speak. */
  push(token: string): string[] {
    this.buffer += token;
    const out: string[] = [];
    for (;;) {
      SENTENCE_END.lastIndex = 0;
      let cut = -1;
      let m: RegExpExecArray | null;
      while ((m = SENTENCE_END.exec(this.buffer))) {
        const end = m.index + m[0].length;
        if (cleanForSpeech(this.buffer.slice(0, end)).length >= MIN_SENTENCE) {
          cut = end;
          break;
        }
      }
      if (cut === -1 && this.buffer.length > SOFT_LIMIT) {
        const soft = Math.max(this.buffer.lastIndexOf(', ', SOFT_LIMIT), this.buffer.lastIndexOf(' ', SOFT_LIMIT));
        cut = soft > 0 ? soft + 1 : SOFT_LIMIT;
      }
      if (cut === -1) break;
      const sentence = cleanForSpeech(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
      if (sentence) out.push(sentence);
    }
    return out;
  }

  /** The rest of the answer once streaming has finished. */
  flush(): string[] {
    const rest = cleanForSpeech(this.buffer);
    this.buffer = '';
    return rest ? [rest] : [];
  }

  reset(): void {
    this.buffer = '';
  }
}

// ------------------------------------------------------------------ playback

export type SynthesizeFn = (text: string, signal: AbortSignal) => Promise<ArrayBuffer>;

export interface SpeechPlayerOptions {
  synthesize: SynthesizeFn;
  /** Called when the first sentence starts playing. */
  onSpeakingStart?: () => void;
  /** Called as each sentence starts playing (its text), so the screen can follow the voice. */
  onSentenceStart?: (text: string) => void;
  /** Called when everything queued has been spoken and no more text is expected. */
  onIdle?: () => void;
  /** Agent voice level 0..1 (for the orb). */
  onLevel?: (level: number) => void;
  /** Server TTS failed; switched to the browser voice. */
  onFallback?: () => void;
}

interface QueueItem {
  text: string;
  audio: Promise<AudioBuffer | null> | null;
}

const PREFETCH = 2;

/**
 * Route audio through a local RTCPeerConnection pair and play the received stream in an <audio>
 * element. Chrome's echo canceller only uses WebRTC playout as its reference, so audio played straight
 * from Web Audio leaks into the microphone; played this way, it is removed from the mic signal.
 * Nothing leaves the machine: both peers live in this page and connect over local host candidates.
 */
async function createEchoCancelledOutput(ctx: AudioContext): Promise<{ input: AudioNode; close: () => void } | null> {
  if (typeof RTCPeerConnection === 'undefined' || typeof ctx.createMediaStreamDestination !== 'function') return null;
  const dest = ctx.createMediaStreamDestination();
  const sender = new RTCPeerConnection();
  const receiver = new RTCPeerConnection();
  const audio = new Audio();
  audio.autoplay = true;
  const close = () => {
    audio.pause();
    audio.srcObject = null;
    sender.close();
    receiver.close();
  };
  try {
    sender.onicecandidate = (e) => {
      if (e.candidate) void receiver.addIceCandidate(e.candidate).catch(() => {});
    };
    receiver.onicecandidate = (e) => {
      if (e.candidate) void sender.addIceCandidate(e.candidate).catch(() => {});
    };
    const connected = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('loopback timeout')), 4000);
      receiver.ontrack = (e) => {
        audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        void audio.play().catch(() => {});
        window.clearTimeout(timer);
        resolve();
      };
    });
    dest.stream.getAudioTracks().forEach((t) => sender.addTrack(t, dest.stream));
    const offer = await sender.createOffer();
    // Opus defaults to a low speech bitrate; ask for more so the voice keeps its quality.
    const sdp = offer.sdp?.replace(/useinbandfec=1/g, 'useinbandfec=1;maxaveragebitrate=96000') ?? offer.sdp;
    await sender.setLocalDescription({ type: 'offer', sdp });
    await receiver.setRemoteDescription({ type: 'offer', sdp });
    const answer = await receiver.createAnswer();
    await receiver.setLocalDescription(answer);
    await sender.setRemoteDescription(answer);
    await connected;
    return { input: dest, close };
  } catch {
    close();
    return null;
  }
}

export class SpeechPlayer {
  private opts: SpeechPlayerOptions;
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private loopback: { input: AudioNode; close: () => void } | null = null;
  private queue: QueueItem[] = [];
  private generation = 0;
  private pumping = false;
  private expectingMore = false;
  private started = false;
  private paused = false;
  private resumeWaiters: Array<() => void> = [];
  private current: AudioBufferSourceNode | null = null;
  private abort: AbortController | null = null;
  private browserVoice = false;
  private levelTimer: number | null = null;
  private levelData = new Uint8Array(512);

  constructor(opts: SpeechPlayerOptions) {
    this.opts = opts;
  }

  get usingBrowserVoice(): boolean {
    return this.browserVoice;
  }

  /** True when the reply plays through the echo-cancelled WebRTC path. */
  get echoCancelled(): boolean {
    return this.loopback !== null;
  }

  /** Must be called from a user gesture (the Live button click) so playback is allowed. */
  unlock(): void {
    if (this.ctx) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new Ctx();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;
    void this.ctx.resume().catch(() => {});
  }

  /** Connect the output: echo-cancelled WebRTC loopback when possible, the speakers directly otherwise. */
  async prepareOutput(): Promise<void> {
    const ctx = this.ctx;
    const analyser = this.analyser;
    if (!ctx || !analyser) return;
    this.loopback = await createEchoCancelledOutput(ctx);
    if (this.ctx !== ctx) {
      this.loopback?.close(); // disposed while connecting
      this.loopback = null;
      return;
    }
    analyser.connect(this.loopback ? this.loopback.input : ctx.destination);
  }

  /** Start a new reply: more sentences will follow until end() is called. */
  begin(): void {
    this.cancel();
    this.expectingMore = true;
    this.started = false;
  }

  enqueue(text: string): void {
    if (!text.trim()) return;
    this.queue.push({ text, audio: null });
    void this.pump();
  }

  /** No more sentences for this reply. */
  end(): void {
    this.expectingMore = false;
    if (!this.pumping && this.queue.length === 0) this.finish();
  }

  get isActive(): boolean {
    return this.pumping || this.queue.length > 0 || this.expectingMore;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Raw RMS of what is playing right now (0 when silent or paused); the VAD uses it to spot echo. */
  outputLevel(): number {
    if (this.paused || !this.analyser || !this.current) return 0;
    this.analyser.getByteTimeDomainData(this.levelData);
    let sum = 0;
    for (let i = 0; i < this.levelData.length; i += 1) {
      const v = (this.levelData[i] - 128) / 128;
      sum += v * v;
    }
    return Math.sqrt(sum / this.levelData.length);
  }

  /** Freeze playback exactly where it is (you may be interrupting). Queued text keeps loading. */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    void this.ctx?.suspend().catch(() => {});
    if (typeof window !== 'undefined' && window.speechSynthesis?.speaking) window.speechSynthesis.pause();
  }

  /** Restart audio the browser suspended on its own (tab switch, device change); call from a click. */
  async wake(): Promise<void> {
    if (!this.paused) await this.ctx?.resume().catch(() => {});
  }

  /** Continue from where pause() stopped (it was not a real interruption). */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    void this.ctx?.resume().catch(() => {});
    if (typeof window !== 'undefined' && window.speechSynthesis?.paused) window.speechSynthesis.resume();
    const waiters = this.resumeWaiters;
    this.resumeWaiters = [];
    waiters.forEach((w) => w());
  }

  /** Stop speaking immediately and drop everything queued. */
  cancel(): void {
    this.generation += 1;
    this.queue = [];
    this.expectingMore = false;
    this.abort?.abort();
    this.abort = null;
    try {
      this.current?.stop();
    } catch {
      /* not started */
    }
    this.current = null;
    if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.cancel();
    this.stopLevel();
    // leave the context running for the next reply, and release anything waiting on a pause
    this.resume();
  }

  dispose(): void {
    this.cancel();
    this.loopback?.close();
    this.loopback = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.analyser = null;
  }

  private finish(): void {
    this.stopLevel();
    this.opts.onIdle?.();
  }

  private waitWhilePaused(): Promise<void> {
    if (!this.paused) return Promise.resolve();
    return new Promise((resolve) => this.resumeWaiters.push(resolve));
  }

  private fetchAudio(item: QueueItem, gen: number): Promise<AudioBuffer | null> {
    if (this.browserVoice || !this.ctx) return Promise.resolve(null);
    if (!this.abort) this.abort = new AbortController();
    const signal = this.abort.signal;
    const ctx = this.ctx;
    return this.opts
      .synthesize(item.text, signal)
      .then((data) => (gen === this.generation ? ctx.decodeAudioData(data) : null))
      .catch(() => {
        if (gen === this.generation && !signal.aborted && !this.browserVoice) {
          this.browserVoice = true;
          this.opts.onFallback?.();
        }
        return null;
      });
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    const gen = this.generation;
    try {
      while (this.queue.length && gen === this.generation) {
        for (let i = 0; i < Math.min(PREFETCH, this.queue.length); i += 1) {
          if (!this.queue[i].audio) this.queue[i].audio = this.fetchAudio(this.queue[i], gen);
        }
        const item = this.queue[0];
        const buffer = await item.audio;
        await this.waitWhilePaused(); // never start a sentence while you might be talking
        if (gen !== this.generation) return;
        if (!this.started) {
          this.started = true;
          this.opts.onSpeakingStart?.();
        }
        if (buffer || this.browserVoice) this.opts.onSentenceStart?.(item.text);
        if (buffer) await this.playBuffer(buffer, gen);
        else if (this.browserVoice) await this.speakWithBrowser(item.text, gen);
        if (gen !== this.generation) return;
        this.queue.shift();
      }
    } finally {
      if (gen === this.generation) {
        this.pumping = false;
        if (!this.expectingMore && this.queue.length === 0) this.finish();
        else if (this.queue.length) void this.pump();
      } else {
        this.pumping = false;
      }
    }
  }

  private playBuffer(buffer: AudioBuffer, gen: number): Promise<void> {
    const ctx = this.ctx;
    const analyser = this.analyser;
    if (!ctx || !analyser || gen !== this.generation) return Promise.resolve();
    return new Promise((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(analyser);
      src.onended = () => {
        if (this.current === src) this.current = null;
        resolve();
      };
      this.current = src;
      this.startLevel(false);
      src.start();
    });
  }

  private speakWithBrowser(text: string, gen: number): Promise<void> {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : undefined;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined' || gen !== this.generation) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.onend = () => resolve();
      u.onerror = () => resolve();
      this.startLevel(true);
      synth.speak(u);
    });
  }

  private startLevel(synthetic: boolean): void {
    if (this.levelTimer !== null) return;
    const tick = () => {
      let level: number;
      if (this.paused) level = 0;
      else if (synthetic || !this.analyser) {
        level = 0.35 + 0.25 * Math.sin(performance.now() / 120); // browser voice has no audio tap
      } else {
        level = Math.min(1, this.outputLevel() * 4);
      }
      this.opts.onLevel?.(level);
      this.levelTimer = window.requestAnimationFrame(tick);
    };
    this.levelTimer = window.requestAnimationFrame(tick);
  }

  private stopLevel(): void {
    if (this.levelTimer !== null) window.cancelAnimationFrame(this.levelTimer);
    this.levelTimer = null;
    this.opts.onLevel?.(0);
  }
}

// ------------------------------------------------------------------ echo check on transcripts

// Common words carry no signal: a real follow-up reuses them all the time.
const STOPWORDS = new Set(
  ('a an the and or but if of to in on at for from by with about as is are was were be been it its this that ' +
    'these those there here i me my you your we our they them he she his her what which who how why when ' +
    'do does did can could would should will tell more some any so not no yes than then just also please')
    .split(' '),
);

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w));
}

/** Longest common subsequence length (word order matters). */
function lcs(a: string[], b: string[]): number {
  const prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    let diag = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const up = prev[j];
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : Math.max(prev[j], prev[j - 1]);
      diag = up;
    }
  }
  return prev[b.length];
}

/**
 * True when a transcript is the agent's own recent words picked up by the microphone, not something
 * you said. Echo is a near-verbatim excerpt: its meaningful words appear in the reply in the same
 * order. A follow-up that merely mentions a topic from the answer is not echo.
 */
export function looksLikeEcho(transcript: string, spoken: string): boolean {
  const heard = contentWords(transcript);
  const said = contentWords(spoken).slice(-400);
  if (heard.length < 2 || !said.length) return false;
  return lcs(heard, said) / heard.length >= 0.8;
}
