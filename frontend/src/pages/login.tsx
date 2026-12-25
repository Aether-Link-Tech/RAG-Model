// Login page (/login) — Google-only authentication via Firebase + backend JWT exchange
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { LoginForm05 } from '../components/al-edrisy/login-05';
import { getGoogleSignInErrorMessage, loginWithGoogle } from '../services/authService';
import { isFirebaseConfigured } from '../services/config';
import { getFirebaseAuth } from '../services/firebase';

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
    <LoginForm05
      onGoogleSignIn={handleGoogleSignIn}
      loading={loading}
      error={errorMessage}
      disabled={isDisabled}
    />
  );
}
