// Login page (/login) — Google-only authentication via Firebase + backend JWT exchange
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import Alert from '../components/Alert';
import { getGoogleSignInErrorMessage, loginWithGoogle } from '../services/authService';
import { isFirebaseConfigured } from '../services/config';
import { getFirebaseAuth } from '../services/firebase';

function GoogleMark() {
  return (
    <svg
      className="google-auth-btn__icon"
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from || '/chat';

  const configured = isFirebaseConfigured();
  const [configError, setConfigError] = useState(
    configured
      ? ''
      : 'Firebase authentication is not configured. Set the VITE_FIREBASE_* environment variables to enable Google sign-in.',
  );
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!configured) return;
    try {
      const auth = getFirebaseAuth();
      if (!auth) {
        setConfigError('Unable to initialize Firebase authentication.');
      }
    } catch {
      setConfigError('Unable to initialize Firebase authentication. Check your VITE_FIREBASE_* configuration.');
    }
  }, [configured]);

  async function handleGoogleSignIn() {
    if (!configured || configError || loading) return;
    setAuthError('');
    setLoading(true);
    try {
      await loginWithGoogle();
      navigate(from, { replace: true });
    } catch (err) {
      setAuthError(getGoogleSignInErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  const isDisabled = !configured || Boolean(configError) || loading;
  const errorMessage = configError || authError;

  return (
    <div className="auth-card__body">
      <div className="auth-card__header">
        <h2>Welcome back</h2>
        <p className="auth-card__subtitle">
          Continue with your Google account to access your private and shared documents.
        </p>
      </div>

      <Alert message={errorMessage} />

      <div className="auth-card__action">
        <button
          type="button"
          className="google-auth-btn"
          onClick={handleGoogleSignIn}
          disabled={isDisabled}
          aria-disabled={isDisabled}
          aria-busy={loading}
          aria-describedby="google-auth-status"
        >
          <GoogleMark />
          <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
        </button>
      </div>

      <div className="auth-divider" aria-hidden="true" />

      <p id="google-auth-status" className="auth-status-note">
        <ShieldCheck size={15} aria-hidden="true" />
        <span>Google is the sole sign-in provider for Aether Link.</span>
      </p>
    </div>
  );
}
