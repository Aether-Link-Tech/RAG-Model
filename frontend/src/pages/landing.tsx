// Public landing page (/): overview, theme-aware DotGrid, architecture, LogoLoop stack, connected pipeline, and team.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowRight,
  BookOpenText,
  Cpu,
  FileSearch,
  FileText,
  Fingerprint,
  Layers,
  LockKeyhole,
  Menu,
  MessageSquareText,
  ScanText,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import DotGrid from '../components/DotGrid';
import Logo from '../components/Logo';
import LogoLoop from '../components/LogoLoop';
import Magnet from '../components/Magnet';
import PillNav, { type PillNavItem } from '../components/PillNav';
import { AETHER_TECH_LOGOS } from '../components/TechLogos';
import ThemeSwitch from '../components/ThemeSwitch';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useSession } from '../hooks/useSession';
import { useTheme } from '../hooks/useTheme';

const FEATURES = [
  {
    icon: LockKeyhole,
    title: 'Private by design',
    text: 'Each account queries an isolated knowledge base enforced by PostgreSQL row-level security.',
  },
  {
    icon: Cpu,
    title: 'Runs locally',
    text: 'Embeddings, OCR, and language generation run on local infrastructure so documents stay on your server.',
  },
  {
    icon: BookOpenText,
    title: 'Verified citations',
    text: 'Every answer links claims to numbered excerpts verified directly against the source passages.',
  },
  {
    icon: ScanText,
    title: 'Reads scanned text',
    text: 'OCR extracts text embedded inside PDF and Word images and indexes it alongside surrounding prose.',
  },
  {
    icon: ShieldCheck,
    title: 'Validated uploads',
    text: 'Uploads pass MIME verification, virus scanning, and isolated sandboxed parsing before indexing.',
  },
  {
    icon: Layers,
    title: 'Document comparison',
    text: 'Statements across multiple files are grouped to surface agreements, differences, and contradictions.',
  },
];

const PIPELINE = [
  {
    icon: FileText,
    step: '01',
    title: 'Upload',
    text: 'Documents are validated, virus-scanned, and deduplicated.',
  },
  {
    icon: ScanText,
    step: '02',
    title: 'Parse',
    text: 'Text is extracted safely in a sandbox, with OCR for scanned images.',
  },
  {
    icon: Fingerprint,
    step: '03',
    title: 'Index',
    text: 'Content is split into chunks and indexed with local embeddings.',
  },
  {
    icon: FileSearch,
    step: '04',
    title: 'Retrieve',
    text: 'Hybrid semantic and keyword search runs under row-level security.',
  },
  {
    icon: MessageSquareText,
    step: '05',
    title: 'Answer',
    text: 'The local LLM generates a grounded answer strictly from retrieved passages.',
  },
  {
    icon: ShieldCheck,
    step: '06',
    title: 'Verify',
    text: 'Each claim is checked against the cited sources for clear verification.',
  },
];

const TEAM = [
  { name: 'Muhammad Ayyan', role: 'Team lead · AI pipeline' },
  { name: 'Muhammad Usman', role: 'Search & retrieval' },
  { name: 'Musaab Mohamed', role: 'Backend · processing' },
  { name: 'Ahmed Sultan', role: 'Backend · security' },
  { name: 'Faisal Saleh', role: 'Frontend' },
  { name: 'Muhammad Umair', role: 'Frontend' },
];

const LANDING_NAV: PillNavItem[] = [
  { id: 'overview', label: 'Overview', href: '#overview' },
  { id: 'capabilities', label: 'Architecture', href: '#capabilities' },
  { id: 'stack', label: 'Stack', href: '#stack' },
  { id: 'how', label: 'How It Works', href: '#how' },
  { id: 'team', label: 'Team', href: '#team' },
];

const initials = (name: string) =>
  name
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('');

export default function LandingPage() {
  const { isAuthenticated } = useSession();
  const { resolved: theme } = useTheme();
  const isCompactNav = useMediaQuery('(max-width: 960px)');
  const [activeSection, setActiveSection] = useState('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const dotTheme =
    theme === 'dark'
      ? { baseColor: '#273549', activeColor: '#60a5fa', opacity: 0.52, glow: 0.24 }
      : { baseColor: '#cbd5e1', activeColor: '#1d4ed8', opacity: 0.45, glow: 0.18 };

  useEffect(() => {
    if (!isCompactNav) {
      setMobileMenuOpen(false);
    }
  }, [isCompactNav]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const ids = LANDING_NAV.map((item) => item.id);
    const elements = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (!elements.length) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-28% 0px -55% 0px', threshold: [0.1, 0.35, 0.6] },
    );

    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing">
      <div className="landing-bg" aria-hidden="true">
        <DotGrid
          baseColor={dotTheme.baseColor}
          activeColor={dotTheme.activeColor}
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
          glow={dotTheme.glow}
          fade={0.35}
          opacity={dotTheme.opacity}
          intro={true}
        />
      </div>

      <header className="landing-header">
        <div className="landing-pill-bar">
          <a
            href="#overview"
            className="landing-pill-brand"
            onClick={() => setActiveSection('overview')}
            aria-label="Aether Link overview"
          >
            <Logo showSubtitle={false} />
          </a>

          <div className="landing-pill-center">
            <PillNav
              items={LANDING_NAV}
              activeId={activeSection}
              onSelect={(id) => {
                setActiveSection(id);
                setMobileMenuOpen(false);
              }}
              ariaLabel="Landing"
            />
          </div>

          <div className="landing-pill-actions">
            <ThemeSwitch variant={isCompactNav ? 'menu' : 'segmented'} />

            {isAuthenticated ? (
              <Link to="/documents" className="button button--primary button--pill button--sm">
                Open workspace <ArrowRight size={15} className="button__arrow" aria-hidden="true" />
              </Link>
            ) : (
              <>
                <Link to="/login" className="landing-nav__signin">
                  Sign in
                </Link>
                <Link to="/signup" className="button button--primary button--pill button--sm">
                  Create account <ArrowRight size={15} className="button__arrow" aria-hidden="true" />
                </Link>
              </>
            )}

            <button
              type="button"
              className="icon-button landing-pill-menu-btn"
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              onClick={() => setMobileMenuOpen((v) => !v)}
            >
              {mobileMenuOpen ? <X size={16} /> : <Menu size={16} />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav className="landing-pill-drawer" aria-label="Mobile navigation">
            {LANDING_NAV.map((item) => (
              <a
                key={item.id}
                href={item.href}
                className={activeSection === item.id ? 'is-active' : ''}
                onClick={() => {
                  setActiveSection(item.id);
                  setMobileMenuOpen(false);
                }}
              >
                {item.label}
              </a>
            ))}
            <div className="landing-pill-drawer__divider" />
            <div className="landing-pill-drawer__footer">
              <ThemeSwitch variant="labeled" />
              {!isAuthenticated && (
                <div className="landing-pill-drawer__auth">
                  <Link
                    to="/login"
                    className="button button--ghost button--sm"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/signup"
                    className="button button--primary button--sm"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Create account
                  </Link>
                </div>
              )}
            </div>
          </nav>
        )}
      </header>

      <main className="landing-main">
        <section id="overview" className="landing-hero">
          <div className="landing-hero__core">
            <span className="eyebrow">
              <ShieldCheck size={14} aria-hidden="true" /> Local RAG document intelligence
            </span>
            <h1>
              <span>Ask your documents.</span>
              <span>Get answers you can verify.</span>
            </h1>
            <p>
              Private retrieval, OCR, and language generation running on your own infrastructure.
              Upload files, query in plain language, and trace every claim to its exact cited source passage.
            </p>
            <div className="landing-hero__cta">
              {isAuthenticated ? (
                <>
                  <Magnet padding={100} magnetStrength={2}>
                    <Link to="/documents" className="button button--primary button--pill button--lg">
                      Open documents <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
                    </Link>
                  </Magnet>
                  <Magnet padding={100} magnetStrength={2}>
                    <Link to="/chat" className="button button--ghost button--pill button--lg">
                      Open Q&amp;A workspace
                    </Link>
                  </Magnet>
                </>
              ) : (
                <>
                  <Magnet padding={100} magnetStrength={2}>
                    <Link to="/signup" className="button button--primary button--pill button--lg">
                      Create account <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
                    </Link>
                  </Magnet>
                  <Magnet padding={100} magnetStrength={2}>
                    <Link to="/login" className="button button--ghost button--pill button--lg">
                      Sign in
                    </Link>
                  </Magnet>
                </>
              )}
            </div>
          </div>

          <div className="landing-hero__footer">
            <dl className="landing-hero__pillars" aria-label="Core architecture principles">
              <div className="landing-hero__pillar">
                <dt>Inference</dt>
                <dd>Local LLM &amp; embeddings via Ollama</dd>
              </div>
              <div className="landing-hero__pillar">
                <dt>Isolation</dt>
                <dd>PostgreSQL row-level security</dd>
              </div>
              <div className="landing-hero__pillar">
                <dt>Verification</dt>
                <dd>Claim-level source citations</dd>
              </div>
            </dl>
            <a
              href="#capabilities"
              className="landing-hero__scroll"
              onClick={() => setActiveSection('capabilities')}
            >
              Explore architecture <ArrowDown size={14} aria-hidden="true" />
            </a>
          </div>
        </section>

        <section id="capabilities" className="landing-band">
          <div className="landing-section landing-capabilities">
            <div className="landing-capabilities__intro">
              <span className="eyebrow">Architecture</span>
              <h2>Built for private, verifiable retrieval</h2>
              <p>
                Every file stays on local infrastructure from upload through sandboxed parsing, OCR, hybrid indexing, row-level isolation, and claim verification.
              </p>
            </div>
            <ul className="capability-list">
              {FEATURES.map(({ icon: Icon, title, text }) => (
                <li key={title} className="capability-row">
                  <span className="capability-row__icon" aria-hidden="true">
                    <Icon size={18} />
                  </span>
                  <div className="capability-row__body">
                    <h3>{title}</h3>
                    <p>{text}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="stack" className="landing-stack" aria-labelledby="stack-heading">
          <div className="landing-section__head landing-stack__head">
            <span className="eyebrow">Technology Stack</span>
            <h2 id="stack-heading">Built with modern open-source technologies</h2>
          </div>
          <div className="landing-stack__loop">
            <LogoLoop
              logos={AETHER_TECH_LOGOS}
              speed={44}
              direction="left"
              logoHeight={24}
              gap={44}
              pauseOnHover
              fadeOut={false}
              scaleOnHover={false}
              labels="inline"
              draggable={false}
              intro={false}
              ariaLabel="Technologies powering Aether Link"
            />
          </div>
        </section>

        <section id="how" className="landing-band landing-band--pipeline">
          <div className="landing-section">
            <div className="landing-section__head landing-section__head--left">
              <span className="eyebrow">Pipeline</span>
              <h2>How it works</h2>
              <p>Six transparent stages from file ingestion to verified citations on local infrastructure.</p>
            </div>
            <ol className="pipeline-rail">
              {PIPELINE.map(({ icon: Icon, step, title, text }) => (
                <li key={title} className="pipeline-step">
                  <div className="pipeline-step__marker" aria-hidden="true">
                    <span className="pipeline-step__badge">
                      <Icon size={15} />
                    </span>
                    <span className="pipeline-step__num tabular-nums">{step}</span>
                  </div>
                  <div className="pipeline-step__body">
                    <h3>
                      <span className="pipeline-step__code tabular-nums">{step} —</span> {title}
                    </h3>
                    <p>{text}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="team" className="landing-band landing-band--surface">
          <div className="landing-section">
            <div className="landing-section__head landing-section__head--left">
              <span className="eyebrow">Contributors</span>
              <h2>
                <Users size={20} aria-hidden="true" /> Team Aether-Link
              </h2>
              <p>Final International University · Software Engineering project</p>
            </div>
            <ul className="team-directory">
              {TEAM.map((m) => (
                <li key={m.name} className="team-entry">
                  <span className="team-entry__avatar" aria-hidden="true">
                    {initials(m.name)}
                  </span>
                  <div>
                    <strong>{m.name}</strong>
                    <small>{m.role}</small>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-footer__inner">
          <div className="landing-footer__brand">
            <Logo showSubtitle={false} />
            <p className="landing-footer__meta">
              Local inference · Row-level isolation · © {new Date().getFullYear()} Aether Link Tech
            </p>
          </div>

          <nav className="landing-footer__nav" aria-label="Footer">
            <a href="#capabilities">Architecture</a>
            <a href="#stack">Technology Stack</a>
            <a href="#how">How It Works</a>
            <a href="#team">Team</a>
            {isAuthenticated ? (
              <>
                <Link to="/documents">Documents</Link>
                <Link to="/chat">Q&amp;A Chat</Link>
              </>
            ) : (
              <>
                <Link to="/login">Sign in</Link>
                <Link to="/signup">Create account</Link>
              </>
            )}
          </nav>
        </div>
      </footer>
    </div>
  );
}
