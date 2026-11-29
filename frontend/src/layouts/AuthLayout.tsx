// Shared frame for auth pages: calm split architectural layout
import { Link, Outlet, useLocation } from 'react-router-dom';
import { ArrowRight, BookOpenCheck, Lock, Server } from 'lucide-react';
import Logo from '../components/Logo';
import ThemeSwitch from '../components/ThemeSwitch';

export default function AuthLayout() {
  const location = useLocation();
  const isLogin = location.pathname === '/login';

  return (
    <div className="auth-page">
      <aside className="auth-aside">
        <Link to="/" className="auth-aside__brand" aria-label="Aether Link home">
          <Logo />
        </Link>

        <div className="auth-aside__body">
          <span className="eyebrow">Document intelligence</span>
          <h1>Grounded answers from your own knowledge base.</h1>
          <p>
            Search private and shared documents in plain language. Every statement is verified against
            retrieved passages with direct citations.
          </p>
          <ul className="auth-points">
            <li>
              <Server size={16} aria-hidden="true" />
              <span>Local embeddings, OCR, and generation on your infrastructure</span>
            </li>
            <li>
              <Lock size={16} aria-hidden="true" />
              <span>Per-user private collections enforced with row-level security</span>
            </li>
            <li>
              <BookOpenCheck size={16} aria-hidden="true" />
              <span>Passage-level citations with source excerpts and page numbers</span>
            </li>
          </ul>
        </div>

        <footer className="auth-aside__footer">
          <span>© {new Date().getFullYear()} Aether Link Tech</span>
          <span>Local inference · Row-level isolation</span>
        </footer>
      </aside>

      <main className="auth-main">
        <header className="auth-main__top">
          <Link to="/" className="auth-main__mobile-brand" aria-label="Aether Link home">
            <Logo />
          </Link>
          <div className="auth-main__actions">
            <ThemeSwitch variant="segmented" />
            <Link to={isLogin ? '/signup' : '/login'} className="button button--ghost">
              {isLogin ? 'Create account' : 'Sign in'}
              <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
            </Link>
          </div>
        </header>

        <div className="auth-main__content">
          <section key={location.pathname} className="auth-form-panel">
            <Outlet />
          </section>
        </div>
      </main>
    </div>
  );
}
