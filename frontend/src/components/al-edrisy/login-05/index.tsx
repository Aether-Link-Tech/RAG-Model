// Full-viewport 50/50 split login built on @al-edrisy/login-05 + @al-edrisy/animated-beam-02.
// Adapted for Aether Link's Google-only Firebase auth using unified Obsidian-Zinc & Indigo tokens.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowLeft, Loader2, ShieldCheck, Snowflake } from 'lucide-react';
import AetherMark from '@/components/AetherMark';
import Alert from '@/components/Alert';
import DotGrid from '@/components/DotGrid';
import ThemeToggle from '@/components/ThemeToggle';
import { Button } from '@/components/ui/button';
import { Snowfall } from '@/components/ui/snowfall';
import { useTheme } from '@/hooks/useTheme';
import { cn } from '@/lib/utils';
import { greetingFor } from '@/utils/greeting';
import { readSnowSetting, saveSnowSetting } from '@/utils/snowSetting';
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
  subtitle = 'Sign in to add your files, ask questions and check every answer at its source.',
  onGoogleSignIn,
  loading = false,
  error = '',
  disabled = false,
  statusNote = 'You sign in on Google’s own page. We never see your password.',
  className,
}: LoginForm05Props) {
  const prefersReducedMotion = useReducedMotion();
  // The same greeting by time of day as on a new chat, without a name.
  const [greeting] = useState(() => greetingFor('', new Date(), 0));
  const [snowOn, setSnowOn] = useState(readSnowSetting);
  const dark = useTheme().resolved === 'dark';

  // The same setting as the snow button inside the app.
  function toggleSnow() {
    setSnowOn(!snowOn);
    saveSnowSetting(!snowOn);
  }

  return (
    <div className={cn('login-page', className)}>
      <section aria-label="Sign in" className="login-card login-card--form">
        {snowOn && (
          <Snowfall
            pileSelector=".login-google"
            softSelector="[data-snow-soft]"
            backClassName="login-snow"
            className="login-snow login-snow--front"
          />
        )}

        <header className="login-bar">
          <Button asChild variant="ghost" size="sm" className="gap-1.5 text-muted-foreground hover:text-foreground">
            <Link to="/" aria-label="Back to home">
              <ArrowLeft className="size-4" aria-hidden="true" />
              <span>Home</span>
            </Link>
          </Button>
          <div className="login-bar__end">
            <button
              type="button"
              className={cn('ws-icon-btn ws-snow-toggle', snowOn && 'is-on')}
              aria-pressed={snowOn}
              aria-label={snowOn ? 'Turn snow off' : 'Turn snow on'}
              title={snowOn ? 'Turn snow off' : 'Turn snow on'}
              onClick={toggleSnow}
            >
              <Snowflake size={16} aria-hidden="true" />
            </button>
            <ThemeToggle />
          </div>
        </header>

        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="login-form"
        >
          <AetherMark size={60} title="Aether Link" />
          <div data-snow-soft>
            <h1>{title ?? greeting}</h1>
            <p className="login-form__lead">{subtitle}</p>
          </div>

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
            <span className="login-google__mark">
              {loading ? <Loader2 className="size-[18px] animate-spin" aria-hidden="true" /> : <GoogleMark />}
            </span>
            <span>{loading ? 'Signing in…' : 'Continue with Google'}</span>
          </button>

          <p id="google-auth-status" className="login-form__note">
            <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>{statusNote}</span>
          </p>
        </motion.div>

        <footer className="login-foot">© {new Date().getFullYear()} Aether Link</footer>
      </section>

      {/* The pipeline animation, on the dots of the home page. */}
      <aside aria-label="How Aether Link works" className="login-card login-card--stage">
        <div className="login-dots" aria-hidden="true">
          <DotGrid
            baseColor={dark ? '#273549' : '#cbd5e1'}
            activeColor={dark ? '#60a5fa' : '#1d4ed8'}
            shape="circle"
            dotSize={4}
            gap={24}
            proximity={130}
            strength={0.45}
            bounce={0.45}
            tension={0.35}
            returnDuration={0.9}
            shockRadius={240}
            shockStrength={2.2}
            swell={0.45}
            stretch={0.25}
            glow={dark ? 0.24 : 0.18}
            fade={0.35}
            opacity={dark ? 0.6 : 0.5}
            intro
          />
        </div>
        <div className="login-stage__head">
          <h2>From file to checked answer</h2>
          <p>Your files are read, searched and answered on our own server, with a source for every claim.</p>
        </div>
        <AetherPipelineHub />
      </aside>
    </div>
  );
}

export default LoginForm05;
