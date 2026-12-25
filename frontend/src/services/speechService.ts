import api, { getErrorMessage } from './api';
import { MAX_AUDIO_UPLOAD_BYTES } from './config';

export interface TranscriptionResponse {
  text: string;
  language: string | null;
}

export interface TranscribeAudioOptions {
  /** ISO language code (e.g. "en", "ar"). Defaults to "en". Pass null for Whisper auto-detect. */
  language?: string | null;
  filename?: string;
  signal?: AbortSignal;
}

function extensionForMime(mimeType: string): string {
  const base = mimeType.split(';', 1)[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return '.m4a';
  if (base === 'audio/ogg') return '.ogg';
  if (base === 'audio/wav' || base === 'audio/x-wav') return '.wav';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return '.mp3';
  return '.webm';
}

export async function transcribeAudio(
  blob: Blob,
  options: TranscribeAudioOptions = {},
): Promise<TranscriptionResponse> {
  if (!blob || blob.size === 0) {
    throw new Error('No audio was captured. Please try speaking again.');
  }
  if (blob.size > MAX_AUDIO_UPLOAD_BYTES) {
    throw new Error('Recording exceeds the 10 MB upload limit. Please keep recordings shorter.');
  }

  const filename = options.filename ?? `recording${extensionForMime(blob.type || 'audio/webm')}`;
  const language = options.language === undefined ? 'en' : options.language;

  const formData = new FormData();
  formData.append('file', blob, filename);
  if (language) {
    formData.append('language', language);
  }

  try {
    const { data } = await api.post<TranscriptionResponse>('/speech/transcribe', formData, {
      signal: options.signal,
    });
    return {
      text: typeof data?.text === 'string' ? data.text.trim() : '',
      language: data?.language ?? null,
    };
  } catch (err) {
    throw new Error(getErrorMessage(err, 'Failed to transcribe audio. Please try again.'));
  }
}
