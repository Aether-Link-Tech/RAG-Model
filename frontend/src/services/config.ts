export const API_URL: string = import.meta.env.VITE_API_URL || '/api/v1';

// Demo data is opt-in: set VITE_USE_MOCK=true in frontend/.env to work without a backend.
export const USE_MOCK: boolean = (import.meta.env.VITE_USE_MOCK ?? 'false') === 'true';

// Must match backend upload limits (MAX_UPLOAD_BYTES, ALLOWED_MIME_TYPES)
// FR-085 / AL-352: 1 GB per file for the testing phase.
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;
// Must match backend STT limits (STT_MAX_UPLOAD_BYTES)
export const MAX_AUDIO_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 120;
// FR-087: files in one upload batch (backend UPLOAD_BATCH_MAX_FILES, checked by /documents/upload-check)
export const UPLOAD_BATCH_MAX_FILES = 10;
// FR-084 / AL-344: PNG and JPG images are read with OCR on the server.
export const ALLOWED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.png', '.jpg', '.jpeg'];

// Firebase Web SDK public client configuration (read exclusively from Vite env vars).
export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '',
  ...(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
    ? { measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID }
    : {}),
} as const;

export function isFirebaseConfigured(): boolean {
  return Boolean(
    FIREBASE_CONFIG.apiKey &&
      FIREBASE_CONFIG.authDomain &&
      FIREBASE_CONFIG.projectId &&
      FIREBASE_CONFIG.appId,
  );
}
