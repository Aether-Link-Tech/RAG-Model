// Singleton Firebase Web SDK initialization using Vite environment variables.
import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import { FIREBASE_CONFIG, isFirebaseConfigured } from './config';

let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;
let analyticsPromise: Promise<Analytics | null> | null = null;

export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export function getFirebaseApp(): FirebaseApp | null {
  if (!isFirebaseConfigured()) return null;
  return getApps().length > 0 ? getApp() : initializeApp(FIREBASE_CONFIG);
}

export function getFirebaseAuth(): Auth | null {
  if (authInstance) return authInstance;
  const app = getFirebaseApp();
  if (!app) return null;
  authInstance = getAuth(app);
  return authInstance;
}

export function getFirebaseDb(): Firestore | null {
  if (dbInstance) return dbInstance;
  const app = getFirebaseApp();
  if (!app) return null;
  dbInstance = getFirestore(app);
  return dbInstance;
}

export function getFirebaseAnalytics(): Promise<Analytics | null> {
  if (analyticsPromise) return analyticsPromise;
  const app = getFirebaseApp();
  if (!app || !FIREBASE_CONFIG.measurementId) {
    return Promise.resolve(null);
  }
  analyticsPromise = isAnalyticsSupported()
    .then((supported) => (supported ? getAnalytics(app) : null))
    .catch(() => null);
  return analyticsPromise;
}
