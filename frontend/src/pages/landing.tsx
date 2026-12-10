// Public landing page (/): overview, theme-aware DotGrid, architecture, LogoLoop stack, connected pipeline, and team.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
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
  Send,
  ShieldCheck,
  TriangleAlert,
  Users,
  X,
} from 'lucide-react';
import DotGrid from '../components/DotGrid';
import Logo from '../components/Logo';
import LogoLoop from '../components/LogoLoop';
import Magnet from '../components/Magnet';
import PillNav, { type PillNavItem } from '../components/PillNav';
import { HighlightedExcerpt } from '../components/SourcesPanel';
import { AETHER_TECH_LOGOS } from '../components/TechLogos';
import ThemeSwitch from '../components/ThemeSwitch';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useSession } from '../hooks/useSession';
import { useTheme } from '../hooks/useTheme';
import { getErrorMessage, hasStatus } from '../services/api';
import {
  askPublic,
  getFreeQuestions,
  listShowcase,
  PUBLIC_QUESTION_MAX,
  type FreeQuestions,
  type PublicAnswer,
  type PublicSource,
} from '../services/publicService';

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
  { id: 'guest-qa', label: 'Ask', href: '#guest-qa' },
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

function AnswerText({ text, onCite }: { text: string; onCite: (marker: number) => void }) {
  const parts: ReactNode[] = [];
  const citation = /\[(\d{1,3})\]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = citation.exec(text))) {
    if (match.index > lastIndex) parts.push(text.slice(lastIndex, match.index));
    const marker = Number(match[1]);
    parts.push(
      <button
        key={match.index}
        type="button"
        className="landing-qa__cite"
        onClick={() => onCite(marker)}
        aria-label={`Source ${marker}`}
      >
        {marker}
      </button>,
    );
    lastIndex = match.index + match[0].length;
  }

  parts.push(text.slice(lastIndex));
  return <p className="landing-qa__answer-text">{parts}</p>;
}

function SourceCard({
  source,
  active,
}: {
  source: PublicSource;
  active: boolean;
}) {
  return (
    <li
      id={`guest-source-${source.marker}`}
      className={`landing-qa__source${active ? ' is-active' : ''}`}
      data-testid="source-card"
    >
      <div className="landing-qa__source-head">
        <span className="landing-qa__source-marker">{source.marker}</span>
        <strong>{source.document_name}</strong>
        {source.page !== null && <span>Page {source.page}</span>}
        {source.section && <span>{source.section}</span>}
        {source.source_type === 'ocr' && <span>Text from an image</span>}
      </div>
      <blockquote>
        <HighlightedExcerpt text={source.text} highlight={source.highlight} />
      </blockquote>
    </li>
  );
}

function GuestAskBox() {
  const [documents, setDocuments] = useState<string[] | null>(null);
  const [documentsError, setDocumentsError] = useState('');
  const [quota, setQuota] = useState<FreeQuestions | null>(null);
  const [quotaError, setQuotaError] = useState('');
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<PublicAnswer | null>(null);
  const [activeSource, setActiveSource] = useState<number | null>(null);
  const sourcesRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    listShowcase()
      .then(setDocuments)
      .catch((cause: unknown) => setDocumentsError(getErrorMessage(cause, 'Could not load published documents.')));
    getFreeQuestions()
      .then(setQuota)
      .catch((cause: unknown) => setQuotaError(getErrorMessage(cause, 'Could not load the free-question count.')));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedQuestion = question.trim();
    if (!trimmedQuestion || loading || documents === null || documents.length === 0 || usedUp) return;

    setLoading(true);
    setError('');
    setResult(null);
    setActiveSource(null);
    setAsked(trimmedQuestion);

    try {
      const answer = await askPublic(trimmedQuestion);
      setResult(answer);
      setQuota({
        free_questions_left: answer.free_questions_left,
        free_questions_limit: answer.free_questions_limit,
      });
      setQuotaError('');
    } catch (cause: unknown) {
      const message = getErrorMessage(cause, 'The assistant is unavailable right now. Please try again shortly.');
      if (hasStatus(cause, 429) && /free questions/i.test(message)) {
        setQuota((current) => ({
          free_questions_left: 0,
          free_questions_limit: current?.free_questions_limit ?? 0,
        }));
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  function focusSource(marker: number) {
    setActiveSource(marker);
    sourcesRef.current
      ?.querySelector<HTMLElement>(`#guest-source-${marker}`)
      ?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }

  const noDocuments = documents !== null && documents.length === 0;
  const usedUp = quota !== null && quota.free_questions_left <= 0;

  return (
    <div className="landing-qa">
      <div className="landing-qa__documents">
        <span className="landing-qa__label">Ask about published documents</span>
        {documents === null && !documentsError && <span>Loading documents…</span>}
        {documentsError && <p className="landing-qa__error" role="alert">{documentsError}</p>}
        {noDocuments && <span>No public documents are available yet.</span>}
        {documents?.map((name) => (
          <span key={name} className="landing-qa__document">
            <FileText size={14} aria-hidden="true" /> {name}
          </span>
        ))}
      </div>

      <form className="landing-qa__form" onSubmit={submit}>
        <MessageSquareText size={19} aria-hidden="true" />
        <input
          aria-label="Ask a question"
          placeholder={
            noDocuments
              ? 'Questions open once documents are published'
              : documentsError
                ? 'Published documents are unavailable'
                : 'Ask a question about these documents…'
          }
          value={question}
          maxLength={PUBLIC_QUESTION_MAX}
          disabled={documents === null || noDocuments || Boolean(documentsError) || usedUp}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button
          type="submit"
          className="button button--primary"
          disabled={!question.trim() || loading || documents === null || noDocuments || Boolean(documentsError) || usedUp}
        >
          {loading ? 'Thinking…' : 'Ask'} <Send size={15} aria-hidden="true" />
        </button>
      </form>

      {quota && !noDocuments && !usedUp && (
        <p className="landing-qa__quota" data-testid="free-questions">
          <strong>{quota.free_questions_left}</strong> of {quota.free_questions_limit} free questions left today
          <span>
            {' · '}
            <Link to="/signup">Create a free account</Link> or <Link to="/login">sign in</Link> for unlimited questions
          </span>
        </p>
      )}
      {quotaError && (
        <p className="landing-qa__quota-error" role="status">
          Free-question count unavailable. {quotaError}
        </p>
      )}

      {usedUp && (
        <div className="landing-qa__limit" data-testid="sign-in-prompt">
          <LockKeyhole size={20} aria-hidden="true" />
          <div>
            <strong>You have used today&rsquo;s free questions</strong>
            <p>Sign in to keep asking and save your answers.</p>
          </div>
          <Link to="/signup" className="button button--primary">Create account</Link>
          <Link to="/login" className="button button--ghost">Sign in</Link>
        </div>
      )}

      {loading && (
        <div className="landing-qa__notice" aria-live="polite">
          Searching the documents and checking every statement…
        </div>
      )}
      {error && !usedUp && <div className="landing-qa__notice is-error" role="alert">{error}</div>}
      {result && (
        <div className="landing-qa__result" aria-live="polite" data-testid="public-answer">
          <p className="landing-qa__question">{asked}</p>
          {result.insufficient ? (
            <p className="landing-qa__answer-text">The published documents do not contain enough information to answer this question.</p>
          ) : (
            <AnswerText text={result.answer} onCite={focusSource} />
          )}
          {result.uncertain && !result.insufficient && (
            <p className="landing-qa__uncertain">
              <TriangleAlert size={14} aria-hidden="true" />
              {result.uncertain_reason || 'Please check the sources: this answer is less certain.'}
            </p>
          )}
          {result.sources.length > 0 && (
            <ul className="landing-qa__sources" ref={sourcesRef} aria-label="Answer sources">
              {result.sources.map((source) => (
                <SourceCard key={source.marker} source={source} active={activeSource === source.marker} />
              ))}
            </ul>
          )}
          <p className="landing-qa__note">
            Answers come only from the published documents. Only cited passages are shown; documents cannot be downloaded.
          </p>
        </div>
      )}
    </div>
  );
}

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
                  <a href="#guest-qa" className="button button--ghost button--pill button--lg">
                    Try guest Q&amp;A
                  </a>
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

        <section id="guest-qa" className="landing-band landing-band--surface" aria-labelledby="guest-qa-heading">
          <div className="landing-section">
            <div className="landing-section__head">
              <span className="eyebrow">Guest questions</span>
              <h2 id="guest-qa-heading">Ask the published documents</h2>
              <p>
                No account needed. Get a few free questions each day, with cited excerpts from documents selected for public access.
              </p>
            </div>
            <GuestAskBox />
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
