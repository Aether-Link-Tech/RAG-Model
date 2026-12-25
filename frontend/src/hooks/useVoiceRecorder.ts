import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_AUDIO_UPLOAD_BYTES, MAX_RECORDING_SECONDS } from '../services/config';
import { transcribeAudio } from '../services/speechService';

export type VoiceRecorderStatus = 'idle' | 'recording' | 'transcribing' | 'error';

export interface UseVoiceRecorderOptions {
  /** ISO language code passed to Whisper. Defaults to "en"; pass null for auto-detect. */
  language?: string | null;
  maxDurationSeconds?: number;
  maxBytes?: number;
  onTranscribed?: (text: string, language: string | null) => void;
}

export interface UseVoiceRecorderResult {
  status: VoiceRecorderStatus;
  elapsedSeconds: number;
  /** Normalized live microphone levels (0..1) for the 3 voice visualizer bars. */
  audioLevels: readonly [number, number, number];
  error: string | null;
  isSupported: boolean;
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  cancelRecording: () => void;
  clearError: () => void;
}

const SILENT_LEVELS: readonly [number, number, number] = [0, 0, 0];

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
] as const;

export function selectSupportedMimeType(): string | null {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return null;
  }
  const MR = window.MediaRecorder;
  if (typeof MR.isTypeSupported !== 'function') {
    return '';
  }
  for (const candidate of PREFERRED_MIME_TYPES) {
    if (MR.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return null;
}

function isMediaRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof window.MediaRecorder !== 'undefined'
  );
}

function formatMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'Microphone permission was denied. Allow microphone access in your browser settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is currently in use by another application.';
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Could not start voice recording. Please try again.';
}

export function useVoiceRecorder(options: UseVoiceRecorderOptions = {}): UseVoiceRecorderResult {
  const {
    language = 'en',
    maxDurationSeconds = MAX_RECORDING_SECONDS,
    maxBytes = MAX_AUDIO_UPLOAD_BYTES,
    onTranscribed,
  } = options;

  const [status, setStatus] = useState<VoiceRecorderStatus>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [audioLevels, setAudioLevels] = useState<readonly [number, number, number]>(SILENT_LEVELS);
  const [error, setError] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const smoothedLevelsRef = useRef<[number, number, number]>([0, 0, 0]);
  const chunksRef = useRef<Blob[]>([]);
  const totalBytesRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const sizeExceededRef = useRef(false);
  const mountedRef = useRef(true);
  const onTranscribedRef = useRef(onTranscribed);
  onTranscribedRef.current = onTranscribed;

  const isSupported = isMediaRecordingSupported();

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopAudioMeter = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const ctx = audioContextRef.current;
    if (ctx) {
      audioContextRef.current = null;
      void ctx.close().catch(() => {});
    }
    smoothedLevelsRef.current = [0, 0, 0];
    if (mountedRef.current) {
      setAudioLevels(SILENT_LEVELS);
    }
  }, []);

  const startAudioMeter = useCallback(
    (stream: MediaStream) => {
      stopAudioMeter();
      if (typeof window === 'undefined') return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      try {
        const ctx = new AudioCtx();
        audioContextRef.current = ctx;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.65;
        source.connect(analyser);

        const timeData = new Uint8Array(analyser.fftSize);
        const freqData = new Uint8Array(analyser.frequencyBinCount);

        const sample = () => {
          if (!audioContextRef.current || !mountedRef.current) return;
          analyser.getByteTimeDomainData(timeData);
          analyser.getByteFrequencyData(freqData);

          // RMS energy from time domain for immediate responsiveness to speech
          let sumSq = 0;
          for (let i = 0; i < timeData.length; i += 1) {
            const v = (timeData[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          // Gate quiet room noise so bars settle short when silent
          const energy = Math.min(1, Math.max(0, (rms - 0.015) / 0.18));

          // Sample 3 vocal frequency bands so the 3 bars move organically
          const bandAvg = (start: number, end: number) => {
            let sum = 0;
            const hi = Math.min(end, freqData.length);
            for (let i = start; i < hi; i += 1) sum += freqData[i];
            return hi > start ? sum / ((hi - start) * 255) : 0;
          };

          const bLeft = bandAvg(2, 12);
          const bMid = bandAvg(12, 28);
          const bRight = bandAvg(28, 52);

          const targets: [number, number, number] = [
            Math.min(1, energy * 0.65 + bLeft * 0.55),
            Math.min(1, energy * 0.85 + bMid * 0.5),
            Math.min(1, energy * 0.65 + bRight * 0.55),
          ];

          const prev = smoothedLevelsRef.current;
          const next: [number, number, number] = [
            prev[0] + (targets[0] - prev[0]) * 0.35,
            prev[1] + (targets[1] - prev[1]) * 0.35,
            prev[2] + (targets[2] - prev[2]) * 0.35,
          ];
          smoothedLevelsRef.current = next;
          setAudioLevels([next[0], next[1], next[2]]);

          rafRef.current = window.requestAnimationFrame(sample);
        };

        rafRef.current = window.requestAnimationFrame(sample);
      } catch {
        // Gracefully fall back to static bars if Web Audio API fails
      }
    },
    [stopAudioMeter],
  );

  const releaseStream = useCallback(() => {
    stopAudioMeter();
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore track cleanup errors
        }
      }
      streamRef.current = null;
    }
  }, [stopAudioMeter]);

  const stopRecorderInstance = useCallback(() => {
    clearTimer();
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        releaseStream();
      }
    } else {
      releaseStream();
    }
  }, [clearTimer, releaseStream]);

  const clearError = useCallback(() => {
    setError(null);
    setStatus((prev) => (prev === 'error' ? 'idle' : prev));
  }, []);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    abortRef.current?.abort();
    abortRef.current = null;
    stopRecorderInstance();
    chunksRef.current = [];
    totalBytesRef.current = 0;
    if (mountedRef.current) {
      setElapsedSeconds(0);
      setStatus('idle');
    }
  }, [stopRecorderInstance]);

  const stopRecording = useCallback(() => {
    if (recorderRef.current?.state === 'recording') {
      stopRecorderInstance();
    }
  }, [stopRecorderInstance]);

  const startRecording = useCallback(async () => {
    if (status === 'recording' || status === 'transcribing') return;

    if (!isMediaRecordingSupported()) {
      setError('Voice recording is not supported in this browser.');
      setStatus('error');
      return;
    }

    const mimeType = selectSupportedMimeType();
    if (mimeType === null) {
      setError('No supported audio recording format is available in this browser.');
      setStatus('error');
      return;
    }

    setError(null);
    setElapsedSeconds(0);
    chunksRef.current = [];
    totalBytesRef.current = 0;
    cancelledRef.current = false;
    sizeExceededRef.current = false;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (mountedRef.current) {
        setError(formatMicError(err));
        setStatus('error');
      }
      return;
    }

    if (!mountedRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    streamRef.current = stream;

    let recorder: MediaRecorder;
    try {
      recorder = mimeType
        ? new window.MediaRecorder(stream, { mimeType })
        : new window.MediaRecorder(stream);
    } catch (err) {
      releaseStream();
      setError(formatMicError(err));
      setStatus('error');
      return;
    }

    recorderRef.current = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (!event.data || event.data.size === 0) return;
      chunksRef.current.push(event.data);
      totalBytesRef.current += event.data.size;
      if (totalBytesRef.current > maxBytes && !sizeExceededRef.current) {
        sizeExceededRef.current = true;
        stopRecorderInstance();
      }
    };

    recorder.onerror = () => {
      clearTimer();
      releaseStream();
      recorderRef.current = null;
      chunksRef.current = [];
      totalBytesRef.current = 0;
      if (mountedRef.current) {
        setElapsedSeconds(0);
        setError('An error occurred while recording audio. Please try again.');
        setStatus('error');
      }
    };

    recorder.onstop = async () => {
      clearTimer();
      releaseStream();
      recorderRef.current = null;

      const wasCancelled = cancelledRef.current;
      const wasOversized = sizeExceededRef.current;
      const recordedChunks = chunksRef.current;
      chunksRef.current = [];
      totalBytesRef.current = 0;

      if (!mountedRef.current || wasCancelled) {
        return;
      }

      if (wasOversized) {
        setElapsedSeconds(0);
        setError('Recording exceeded the 10 MB upload limit. Please try a shorter message.');
        setStatus('error');
        return;
      }

      const blobType = recorder.mimeType || mimeType || 'audio/webm';
      const audioBlob = new Blob(recordedChunks, { type: blobType });
      if (audioBlob.size === 0) {
        setElapsedSeconds(0);
        setError('No audio was captured. Please try speaking again.');
        setStatus('error');
        return;
      }
      if (audioBlob.size > maxBytes) {
        setElapsedSeconds(0);
        setError('Recording exceeded the 10 MB upload limit. Please try a shorter message.');
        setStatus('error');
        return;
      }

      setStatus('transcribing');
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const result = await transcribeAudio(audioBlob, {
          language,
          signal: controller.signal,
        });
        if (!mountedRef.current || cancelledRef.current) return;
        setElapsedSeconds(0);
        setStatus('idle');
        if (result.text) {
          onTranscribedRef.current?.(result.text, result.language);
        }
      } catch (err) {
        if (!mountedRef.current || cancelledRef.current) return;
        setElapsedSeconds(0);
        setError(err instanceof Error ? err.message : 'Failed to transcribe audio. Please try again.');
        setStatus('error');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    };

    try {
      recorder.start(250);
    } catch (err) {
      releaseStream();
      recorderRef.current = null;
      setError(formatMicError(err));
      setStatus('error');
      return;
    }

    setStatus('recording');
    startAudioMeter(stream);
    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      if (mountedRef.current) {
        setElapsedSeconds(elapsed);
      }
      if (elapsed >= maxDurationSeconds) {
        stopRecorderInstance();
      }
    }, 500);
  }, [clearTimer, language, maxBytes, maxDurationSeconds, releaseStream, startAudioMeter, status, stopRecorderInstance]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelledRef.current = true;
      abortRef.current?.abort();
      clearTimer();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      releaseStream();
    };
  }, [clearTimer, releaseStream]);

  return {
    status,
    elapsedSeconds,
    audioLevels,
    error,
    isSupported,
    startRecording,
    stopRecording,
    cancelRecording,
    clearError,
  };
}
