import { signInWithPopup, signOut } from 'firebase/auth';
import api, { getErrorMessage } from './api';
import { USE_MOCK } from './config';
import { getFirebaseAuth, googleAuthProvider } from './firebase';
import { mockUser } from './mockData';
import { session } from './session';
import type { TokenResponse, User } from '../types';

const FIREBASE_ERROR_MESSAGES: Record<string, string> = {
  'auth/popup-closed-by-user': 'Sign-in was cancelled. Click Continue with Google to try again.',
  'auth/cancelled-popup-request': 'Sign-in was cancelled. Click Continue with Google to try again.',
  'auth/popup-blocked':
    'Your browser blocked the Google sign-in popup. Please allow popups for this site and try again.',
  'auth/network-request-failed':
    'Network error while contacting Google. Check your connection and try again.',
  'auth/user-disabled': 'This Google account has been disabled.',
  'auth/unauthorized-domain':
    'This domain is not authorized for Google sign-in. Contact an administrator.',
  'auth/account-exists-with-different-credential':
    'An account already exists with a different sign-in method.',
  'auth/operation-not-allowed':
    'Google sign-in is not enabled for this project. Contact an administrator.',
};

function getFirebaseErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.startsWith('auth/')) {
      return code;
    }
  }
  return null;
}

export function getGoogleSignInErrorMessage(error: unknown): string {
  const firebaseCode = getFirebaseErrorCode(error);
  if (firebaseCode) {
    return (
      FIREBASE_ERROR_MESSAGES[firebaseCode] ??
      'Google sign-in could not be completed. Please try again.'
    );
  }
  return getErrorMessage(error, 'Sign-in failed. Please try again.');
}

// Firebase Google popup -> Firebase ID Token -> POST /api/v1/auth/firebase -> internal JWT session.
// Internal session is stored ONLY after the backend validates the token and issues internal JWTs.
export async function loginWithGoogle(): Promise<User> {
  if (USE_MOCK) {
    session.start('mock-access-token', mockUser, 3600, 'mock-refresh-token');
    return { ...mockUser };
  }

  const auth = getFirebaseAuth();
  if (!auth) {
    throw new Error('Firebase authentication is not configured.');
  }

  const credential = await signInWithPopup(auth, googleAuthProvider);
  let idToken: string;
  try {
    idToken = await credential.user.getIdToken();
  } catch (err) {
    await signOut(auth).catch(() => {});
    throw err;
  }

  try {
    const { data } = await api.post<TokenResponse>('/auth/firebase', { id_token: idToken });
    const user: User = {
      ...data.user,
      avatar_url: data.user.avatar_url ?? credential.user.photoURL ?? null,
    };
    session.start(data.access_token, user, data.expires_in, data.refresh_token);
    return user;
  } catch (err) {
    // Do not leave a Firebase client session active if backend session exchange failed.
    await signOut(auth).catch(() => {});
    throw err;
  }
}

// POST /api/v1/auth/logout — revokes the access and refresh tokens server-side (FR-003).
// The local session and Firebase client state are cleared even if the server cannot be reached.
export async function logout(): Promise<void> {
  if (!USE_MOCK && session.isAuthenticated()) {
    try {
      await api.post('/auth/logout', { refresh_token: session.refreshToken });
    } catch {
      /* already expired or offline: local sign-out still happens */
    }
  }
  session.clear();
  if (!USE_MOCK) {
    try {
      const auth = getFirebaseAuth();
      if (auth) {
        await signOut(auth);
      }
    } catch {
      /* best-effort Firebase client sign-out */
    }
  }
}

export async function getMe(): Promise<User> {
  if (USE_MOCK) return { ...mockUser };
  const { data } = await api.get<User>('/users/me');
  return data;
}

export async function deletePrivateCollection(): Promise<{ private_collection_deleted: boolean }> {
  if (USE_MOCK) return { private_collection_deleted: true };
  const { data } = await api.delete<{ private_collection_deleted: boolean }>('/users/me/private-collection');
  return data;
}

export async function deleteMyAccount(): Promise<void> {
  try {
    if (!USE_MOCK) {
      await api.delete('/users/me');
    }
  } finally {
    session.clear();
    if (!USE_MOCK) {
      try {
        const auth = getFirebaseAuth();
        if (auth) {
          await signOut(auth);
        }
      } catch {
        /* best-effort Firebase client sign-out */
      }
    }
  }
}
