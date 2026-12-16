// Shared frame for authentication: ambient split layout aligned with Aether-Link tokens
import { Link, Outlet } from 'react-router-dom';
import { ArrowLeft, BookOpenCheck, Lock, Server } from 'lucide-react';
import Logo from '../components/Logo';
import ThemeSwitch from '../components/ThemeSwitch';

export default function AuthLayout() {
  return (
    <div className="auth-shell">
      <div className="auth-backdrop" aria-hidden="true" />

      <header className="auth-topbar">
        <Link to="/" className="auth-topbar__brand" aria-label="Aether Link home">
          <Logo showSubtitle={false} />
        </Link>
        <div className="auth-topbar__actions">
          <ThemeSwitch variant="segmented" />
          <Link to="/" className="button button--ghost button--sm auth-topbar__home">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Home</span>
          </Link>
        </div>
      </header>

      <main className="auth-grid">
        <div className="auth-hero">
          <span className="auth-pill">
            <span className="auth-pill__dot" aria-hidden="true" />
            <span>Private document intelligence</span>
          </span>

          <h1 className="auth-headline">
            The knowledge layer for your{' '}
            <span className="auth-headline__accent">documents.</span>
          </h1>

          <p className="auth-hero__sub">
            Query private and shared collections in plain language. Every answer is grounded in
            retrieved passages with direct citations and strict row-level isolation.
          </p>

          <ul className="auth-hero__points">
            <li>
              <Server size={15} aria-hidden="true" />
              <span>Local embeddings, OCR &amp; generation</span>
            </li>
            <li>
              <Lock size={15} aria-hidden="true" />
              <span>Row-level private collections</span>
            </li>
            <li>
              <BookOpenCheck size={15} aria-hidden="true" />
              <span>Verifiable passage citations</span>
            </li>
          </ul>
        </div>

        <section className="auth-card" aria-label="Sign in">
          <Outlet />
        </section>
      </main>

      <footer className="auth-footer">
        <span>© {new Date().getFullYear()} Aether Link Tech</span>
        <span className="auth-footer__sep" aria-hidden="true">·</span>
        <span>Local inference &amp; row-level isolation</span>
      </footer>
    </div>
  );
}
