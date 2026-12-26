// Public home page (/): hero, guest questions, how it works, technologies, team and footer.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  FileSearch,
  FileText,
  Fingerprint,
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
import AetherMark from '../components/AetherMark';
import DotGrid from '../components/DotGrid';
import Logo from '../components/Logo';
import LogoLoop from '../components/LogoLoop';
import Magnet from '../components/Magnet';
import PillNav, { type PillNavItem } from '../components/PillNav';
import { HighlightedExcerpt } from '../components/SourcesPanel';
import { AETHER_TECH_LOGOS } from '../components/TechLogos';
import ThemeToggle from '../components/ThemeToggle';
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
  { id: 'guest-qa', label: 'Ask', href: '#guest-qa' },
  { id: 'how', label: 'How it works', href: '#how' },
  { id: 'stack', label: 'Technologies', href: '#stack' },
  { id: 'team', label: 'Team', href: '#team' },
];

const initials = (name: string) =>
  name
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('');

/** A sample answer, so visitors see what they get before they ask. */
function HeroExample() {
  return (
    <figure className="hero-example glass" aria-label="Example of an answer with its source">
      <figcaption>Example</figcaption>
      <p className="hero-example__question">How many days of paid leave do I get?</p>
      <div className="hero-example__answer">
        <AetherMark size={30} title="" />
        <p>
          Full-time staff get <strong>20 days</strong> of paid leave each year.
          <span className="hero-example__cite">1</span>
        </p>
      </div>
      <div className="hero-example__source">
        <span className="hero-example__icon" aria-hidden="true">
          <FileText size={18} />
        </span>
        <span>
          <strong>Staff handbook.pdf</strong>
          <small>
            Page 12 · “<mark>20 days of paid leave</mark> each year”
          </small>
        </span>
      </div>
    </figure>
  );
}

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
            <Link to="/login">Sign in with Google</Link> for unlimited questions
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
          <Link to="/login" className="button button--primary">Continue with Google</Link>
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

/** The buttons lean a few pixels towards the mouse, only when it is close. */
function HeroMagnet({ children }: { children: ReactNode }) {
  return (
    <Magnet padding={26} magnetStrength={9} maxOffset={5} spring={{ stiffness: 150, damping: 22 }}>
      {children}
    </Magnet>
  );
}

export default function LandingPage() {
  const { isAuthenticated } = useSession();
  const { resolved: theme } = useTheme();
  const isCompactNav = useMediaQuery('(max-width: 960px)');
  const [activeSection, setActiveSection] = useState('');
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
    const ids = ['overview', ...LANDING_NAV.map((item) => item.id)];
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
        <div className="landing-pill-bar glass">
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
            <ThemeToggle />

            {isAuthenticated ? (
              <Link to="/documents" className="button button--primary button--pill button--sm">
                Open workspace <ArrowRight size={15} className="button__arrow" aria-hidden="true" />
              </Link>
            ) : (
              <Link to="/login" className="button button--primary button--pill button--sm">
                Sign in <ArrowRight size={15} className="button__arrow" aria-hidden="true" />
              </Link>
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
          <nav className="landing-pill-drawer glass" aria-label="Mobile navigation">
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
          </nav>
        )}
      </header>

      <main className="landing-main">
        <section id="overview" className="landing-hero">
          <div className="landing-hero__text">
            <h1>
              <span className="landing-hero__line">Ask your documents.</span>
              <span className="landing-hero__line landing-hero__line--accent">Get answers you can check.</span>
            </h1>
            <p>
              Upload your files, ask in plain words, and see the exact page behind every answer. The AI runs on our own
              server, so your documents stay private.
            </p>
            <div className="landing-hero__cta">
              {isAuthenticated ? (
                <>
                  <HeroMagnet>
                    <Link to="/documents" className="button button--primary button--pill button--lg">
                      Open documents <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
                    </Link>
                  </HeroMagnet>
                  <HeroMagnet>
                    <Link to="/chat" className="button hero-glass-button button--pill button--lg">
                      Open Q&amp;A workspace
                    </Link>
                  </HeroMagnet>
                </>
              ) : (
                <>
                  <HeroMagnet>
                    <Link to="/login" className="button button--primary button--pill button--lg">
                      Continue with Google <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
                    </Link>
                  </HeroMagnet>
                  <HeroMagnet>
                    <a href="#guest-qa" className="button hero-glass-button button--pill button--lg">
                      Try guest Q&amp;A
                    </a>
                  </HeroMagnet>
                </>
              )}
            </div>
          </div>
          <HeroExample />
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
            <a href="#stack">Technology Stack</a>
            <a href="#how">How It Works</a>
            <a href="#team">Team</a>
            {isAuthenticated ? (
              <>
                <Link to="/documents">Documents</Link>
                <Link to="/chat">Q&amp;A Chat</Link>
              </>
            ) : (
              <Link to="/login">Sign in</Link>
            )}
          </nav>
        </div>
      </footer>
    </div>
  );
}
