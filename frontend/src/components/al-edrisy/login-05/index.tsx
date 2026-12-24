// Full-viewport 50/50 split login built on @al-edrisy/login-05 + @al-edrisy/animated-beam-02.
// Adapted for Aether Link's Google-only Firebase auth using unified Obsidian-Zinc & Indigo tokens.
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react';
import logo from '@/assets/images/aether-link-logo.jpg';
import Alert from '@/components/Alert';
import ThemeSwitch from '@/components/ThemeSwitch';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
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
      width="14"
      height="14"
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
  title = 'Welcome back',
  subtitle = 'Please sign in with your Google account to access private and shared documents.',
  onGoogleSignIn,
  loading = false,
  error = '',
  disabled = false,
  statusNote = 'Google is the sole sign-in provider for Aether Link.',
  className,
}: LoginForm05Props) {
  const prefersReducedMotion = useReducedMotion();

  return (
    <div
      className={cn(
        'grid min-h-screen w-full grid-cols-1 gap-3 bg-canvas p-3 sm:gap-4 sm:p-4 lg:grid-cols-2',
        className,
      )}
    >
      {/* Left 50% Sign-In Pane */}
      <section
        aria-label="Sign in"
        className="flex flex-col justify-between px-4 py-4 sm:px-8 sm:py-6 lg:px-12"
      >
        {/* Quiet top utility bar */}
        <header className="flex w-full items-center justify-between gap-3">
          <Button asChild variant="ghost" size="sm" className="gap-1.5 text-muted-foreground hover:text-foreground">
            <Link to="/" aria-label="Back to home">
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span className="max-[420px]:hidden">Home</span>
            </Link>
          </Button>
          <ThemeSwitch variant="menu" />
        </header>

        {/* Centered auth stack */}
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 12, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
          className="mx-auto my-auto flex w-full max-w-[380px] flex-col items-center py-12 text-center lg:py-8"
        >
          {/* Tactile glossy app icon badge */}
          <div className="grid size-[52px] place-items-center rounded-2xl border border-[var(--tile-dark-border)] bg-[var(--tile-dark)] p-2 shadow-[var(--shadow-tile)]">
            <img
              src={logo}
              alt="Aether Link"
              className="size-full rounded-[10px] object-cover"
            />
          </div>

          <h1 className="mt-6 text-[1.7rem] font-bold leading-tight tracking-[-0.03em] text-foreground">
            {title}
          </h1>

          <p className="mt-2 max-w-[330px] text-sm leading-relaxed text-muted-foreground">
            {subtitle}
          </p>

          {error ? (
            <div className="mt-6 w-full text-left">
              <Alert message={error} />
            </div>
          ) : null}

          {/* Tactile Google Sign-In button matching reference composition */}
          <button
            type="button"
            onClick={() => void onGoogleSignIn?.()}
            disabled={disabled}
            aria-disabled={disabled}
            aria-busy={loading}
            aria-describedby="google-auth-status"
            className={cn(
              'group relative mt-7 inline-flex h-12 w-full cursor-pointer items-center justify-center rounded-xl border border-border bg-card px-3.5 text-sm font-semibold text-foreground shadow-2xs',
              'transition-[background-color,border-color,box-shadow,transform,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]',
              '[@media(hover:hover)_and_(pointer:fine)]:hover:border-border-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-accent/60 active:scale-[0.985]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              'disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-55',
              'motion-reduce:transition-none motion-reduce:active:scale-100',
            )}
          >
            <span className="absolute start-2.5 inline-flex size-7 items-center justify-center rounded-lg bg-[var(--tile-dark)] text-white shadow-2xs">
              {loading ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <GoogleMark />
              )}
            </span>
            <span>{loading ? 'Signing in…' : 'Continue with Google'}</span>
          </button>

          <div className="mt-7 h-px w-full bg-border" aria-hidden="true" />

          <p
            id="google-auth-status"
            className="mt-5 inline-flex items-center justify-center gap-2 text-xs leading-relaxed text-muted-foreground"
          >
            <ShieldCheck className="size-3.5 shrink-0 text-[var(--accent-text)]" aria-hidden="true" />
            <span>{statusNote}</span>
          </p>
        </motion.div>

        {/* Quiet footer */}
        <footer className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs text-muted-foreground">
          <span>© {new Date().getFullYear()} Aether Link Tech</span>
          <span aria-hidden="true" className="opacity-50">·</span>
          <span>Local inference &amp; row-level isolation</span>
        </footer>
      </section>

      {/* Right 50% Inset Dotted Stage with AnimatedBeam02 Constellation */}
      <aside
        aria-label="Aether Link architecture overview"
        className="auth-dot-stage relative flex min-h-[460px] flex-col items-center justify-between gap-8 overflow-hidden rounded-[24px] border border-border bg-[var(--bg-stage)] px-6 py-10 text-center sm:px-10 sm:py-12 lg:min-h-[calc(100vh-2rem)]"
      >
        <div className="relative z-10 max-w-md space-y-2">
          <h2 className="text-2xl font-bold tracking-[-0.03em] text-foreground sm:text-[1.75rem]">
            Ingest, Retrieve &amp; Cite.
          </h2>
          <p className="mx-auto max-w-sm text-sm leading-relaxed text-muted-foreground">
            Connect private files, adaptive OCR, and hybrid vector search into verifiable answers.
          </p>
        </div>

        <AetherPipelineHub />
      </aside>
    </div>
  );
}

export default LoginForm05;
