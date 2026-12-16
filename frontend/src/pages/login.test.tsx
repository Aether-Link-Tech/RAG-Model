import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { ToastProvider } from '../components/Toast';
import { deleteMyAccount, logout } from '../services/authService';
import { session } from '../services/session';

const mocks = vi.hoisted(() => ({
  isFirebaseConfigured: vi.fn(),
  getFirebaseAuth: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
  apiPost: vi.fn(),
  apiDelete: vi.fn(),
}));

vi.mock('../services/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/config')>();
  return {
    ...actual,
    USE_MOCK: false,
    isFirebaseConfigured: mocks.isFirebaseConfigured,
  };
});

vi.mock('../services/firebase', () => ({
  getFirebaseAuth: mocks.getFirebaseAuth,
  googleAuthProvider: { providerId: 'google.com' },
}));

vi.mock('firebase/auth', () => ({
  signInWithPopup: mocks.signInWithPopup,
  signOut: mocks.signOut,
}));

vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      post: mocks.apiPost,
      delete: mocks.apiDelete,
      get: vi.fn().mockResolvedValue({ data: [] }),
    },
  };
});

const sampleUser = {
  id: '11111111-1111-1111-1111-111111111111',
  email: 'google-user@example.com',
  full_name: 'Google User',
  role: 'user' as const,
  is_verified: true,
  created_at: '2026-12-15T00:00:00Z',
  is_deleted: false,
};

function renderAt(path: string) {
  return render(
    <ToastProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe('Google-only login page & Firebase session exchange', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    session.clear();
    mocks.isFirebaseConfigured.mockReturnValue(true);
    mocks.getFirebaseAuth.mockReturnValue({ app: { name: '[DEFAULT]' } });
    mocks.signOut.mockResolvedValue(undefined);
  });

  it('renders enabled Continue with Google as the sole sign-in option and removes email/password UI', () => {
    renderAt('/login');

    const googleButton = screen.getByRole('button', { name: /continue with google/i });
    expect(googleButton).toBeInTheDocument();
    expect(googleButton).toBeEnabled();

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/forgot password/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /create account|create an account|sign up/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a configuration alert and disables sign-in when Firebase env vars are missing', () => {
    mocks.isFirebaseConfigured.mockReturnValue(false);
    mocks.getFirebaseAuth.mockReturnValue(null);

    renderAt('/login');

    expect(screen.getByRole('alert')).toHaveTextContent(/firebase authentication is not configured/i);
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeDisabled();
  });

  it('redirects legacy /signup and /verify-email routes to /login', () => {
    const { unmount } = renderAt('/signup');
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeInTheDocument();
    unmount();

    renderAt('/verify-email?token=abc');
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeInTheDocument();
  });

  it('completes Google popup -> backend /auth/firebase exchange and stores internal session', async () => {
    const user = userEvent.setup();
    let resolvePost!: (val: unknown) => void;
    const postPromise = new Promise((resolve) => {
      resolvePost = resolve;
    });

    mocks.signInWithPopup.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue('firebase-id-token-123') },
    });
    mocks.apiPost.mockReturnValue(postPromise);

    renderAt('/login');

    const button = screen.getByRole('button', { name: /continue with google/i });
    await user.click(button);

    // Loading state prevents duplicate submissions and session is not yet authenticated
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /signing in/i })).toBeDisabled();
    });
    expect(session.isAuthenticated()).toBe(false);

    resolvePost({
      data: {
        access_token: 'internal-access-jwt',
        refresh_token: 'internal-refresh-jwt',
        token_type: 'bearer',
        expires_in: 3600,
        user: sampleUser,
      },
    });

    await waitFor(() => {
      expect(session.isAuthenticated()).toBe(true);
    });
    expect(mocks.apiPost).toHaveBeenCalledWith('/auth/firebase', {
      id_token: 'firebase-id-token-123',
    });
    expect(session.token).toBe('internal-access-jwt');
    expect(session.refreshToken).toBe('internal-refresh-jwt');
    expect(session.user?.email).toBe('google-user@example.com');
  });

  it('handles popup cancellation without creating a session', async () => {
    const user = userEvent.setup();
    mocks.signInWithPopup.mockRejectedValue({ code: 'auth/popup-closed-by-user' });

    renderAt('/login');
    await user.click(screen.getByRole('button', { name: /continue with google/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/sign-in was cancelled/i);
    expect(session.isAuthenticated()).toBe(false);
    expect(mocks.apiPost).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeEnabled();
  });

  it('handles Firebase authentication errors cleanly', async () => {
    const user = userEvent.setup();
    mocks.signInWithPopup.mockRejectedValue({ code: 'auth/popup-blocked' });

    renderAt('/login');
    await user.click(screen.getByRole('button', { name: /continue with google/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/blocked the google sign-in popup/i);
    expect(session.isAuthenticated()).toBe(false);
  });

  it('clears Firebase client state and does not create an internal session on backend rejection', async () => {
    const user = userEvent.setup();
    mocks.signInWithPopup.mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue('firebase-id-token-conflict') },
    });

    const conflictError = new AxiosError(
      'Conflict',
      'ERR_BAD_REQUEST',
      undefined,
      undefined,
      {
        status: 409,
        statusText: 'Conflict',
        headers: new AxiosHeaders(),
        config: { headers: new AxiosHeaders() },
        data: {
          detail:
            'An existing account with this email is not linked to Google Sign-In. Please contact an administrator.',
        },
      },
    );
    mocks.apiPost.mockRejectedValue(conflictError);

    renderAt('/login');
    await user.click(screen.getByRole('button', { name: /continue with google/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/not linked to google sign-in/i);
    expect(session.isAuthenticated()).toBe(false);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('logout revokes internal refresh token, clears internal session, and signs out Firebase', async () => {
    session.start('internal-access-jwt', sampleUser, 3600, 'internal-refresh-jwt');
    mocks.apiPost.mockResolvedValue({ data: { message: 'Logged out.' } });

    await logout();

    expect(mocks.apiPost).toHaveBeenCalledWith('/auth/logout', {
      refresh_token: 'internal-refresh-jwt',
    });
    expect(session.isAuthenticated()).toBe(false);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('deleteMyAccount deletes account, clears session, and signs out Firebase', async () => {
    session.start('internal-access-jwt', sampleUser, 3600, 'internal-refresh-jwt');
    mocks.apiDelete.mockResolvedValue({ data: sampleUser });

    await deleteMyAccount();

    expect(mocks.apiDelete).toHaveBeenCalledWith('/users/me');
    expect(session.isAuthenticated()).toBe(false);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('deleteMyAccount still clears session when Firebase signOut fails', async () => {
    session.start('internal-access-jwt', sampleUser, 3600, 'internal-refresh-jwt');
    mocks.apiDelete.mockResolvedValue({ data: sampleUser });
    mocks.signOut.mockRejectedValue(new Error('firebase signOut failed'));

    await expect(deleteMyAccount()).resolves.toBeUndefined();

    expect(mocks.apiDelete).toHaveBeenCalledWith('/users/me');
    expect(session.isAuthenticated()).toBe(false);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it('deleteMyAccount still clears session and signs out Firebase when API delete fails', async () => {
    session.start('internal-access-jwt', sampleUser, 3600, 'internal-refresh-jwt');
    mocks.apiDelete.mockRejectedValue(new Error('delete failed'));

    await expect(deleteMyAccount()).rejects.toThrow('delete failed');

    expect(session.isAuthenticated()).toBe(false);
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });
});
