// Full-viewport 50/50 split login built on @al-edrisy/login-05 + @al-edrisy/animated-beam-02.
// Adapted for Aether Link's Google-only Firebase auth using unified Obsidian-Zinc & Indigo tokens.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react';
import AetherMark from '@/components/AetherMark';
import Alert from '@/components/Alert';
import ThemeToggle from '@/components/ThemeToggle';
import { Button } from '@/components/ui/button';
import { Snowfall } from '@/components/ui/snowfall';
import { cn } from '@/lib/utils';
import { greetingFor } from '@/utils/greeting';
import { readSnowSetting } from '@/utils/snowSetting';
import { AetherPipelineHub } from './AetherPipelineHub';

export interface LoginForm05Props {
  /** Heading for the sign-in pane. */
  title?: string;
  /** Supporting subtitle under the heading. */
  subtitle?: string;
  /** Handler invoked when the user clicks "Continue with Google". */
  onGoogleSignIn?: () => Promise<void> | void;
  /** Shows spinner and blocks duplicate submissions while authenticating. */
  loading?: boolean;
  /** Error message shown inside the alert region when present. */
  error?: string;
  /** Disables the sign-in button (e.g. missing Firebase config or loading). */
  disabled?: boolean;
  /** Concise note tied to the button via aria-describedby. */
  statusNote?: string;
  /** Additional CSS classes for the root split layout. */
  className?: string;
}

function GoogleMark() {
  return (
    <svg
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

export function LoginForm05({
  title,
  subtitle = 'Ask your own documents and see where every answer comes from.',
  onGoogleSignIn,
  loading = false,
  error = '',
  disabled = false,
  statusNote = 'Google is the sole sign-in provider for Aether Link.',
  className,
}: LoginForm05Props) {
  const prefersReducedMotion = useReducedMotion();
  // The same greeting by time of day as on a new chat, without a name.
  const [greeting] = useState(() => greetingFor('', new Date(), 0));
  const [snowOn] = useState(readSnowSetting);

  return (
    <div className={cn('login-page', className)}>
      {snowOn && (
        <Snowfall
          snowballs={false}
          softSelector="[data-snow-soft]"
          backClassName="pointer-events-none absolute inset-0 z-0"
          className="pointer-events-none absolute inset-0 z-0"
        />
      )}

      <header className="login-bar">
        <Button asChild variant="ghost" size="sm" className="gap-1.5 text-muted-foreground hover:text-foreground">
          <Link to="/" aria-label="Back to home">
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span className="max-[420px]:hidden">Home</span>
          </Link>
        </Button>
        <ThemeToggle />
      </header>

      <section aria-label="Sign in" className="login-form">
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="login-form__stack"
          data-snow-soft
        >
          <AetherMark size={60} title="Aether Link" />
          <h1>{title ?? greeting}</h1>
          <p className="login-form__lead">{subtitle}</p>

          {error ? (
            <div className="login-form__error">
              <Alert message={error} />
            </div>
          ) : null}

          <button
            type="button"
            className="login-google"
            onClick={() => void onGoogleSignIn?.()}
            disabled={disabled}
            aria-disabled={disabled}
            aria-busy={loading}
            aria-describedby="google-auth-status"
          >
            {loading ? <Loader2 className="size-[18px] animate-spin" aria-hidden="true" /> : <GoogleMark />}
            <span>{loading ? 'Signing in…' : 'Continue with Google'}</span>
          </button>

          <p id="google-auth-status" className="login-form__note">
            <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{statusNote}</span>
          </p>
        </motion.div>
      </section>

      {/* The pipeline animation, straight on the page. */}
      <aside aria-label="Aether Link architecture overview" className="login-stage">
        <div className="login-stage__head" data-snow-soft>
          <h2>Ingest, Retrieve &amp; Cite.</h2>
          <p>Connect private files, adaptive OCR, and hybrid vector search into verifiable answers.</p>
        </div>
        <AetherPipelineHub />
      </aside>

      <footer className="login-foot">
        <span>© {new Date().getFullYear()} Aether Link Tech</span>
        <span aria-hidden="true">·</span>
        <span>Local inference &amp; row-level isolation</span>
      </footer>
    </div>
  );
}

export default LoginForm05;
