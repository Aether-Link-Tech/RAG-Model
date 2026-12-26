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

const STEPS = [
  { icon: FileText, title: 'Upload', text: 'Add a PDF, Word, text or image file. It is scanned for viruses first.' },
  { icon: ScanText, title: 'Read', text: 'The text is taken out safely, even from scanned pages and pictures.' },
  { icon: Fingerprint, title: 'Index', text: 'The text is split into small parts, so the right one is quick to find.' },
  { icon: FileSearch, title: 'Search', text: 'Your question is matched by meaning and by exact words.' },
  { icon: MessageSquareText, title: 'Answer', text: 'The local AI writes an answer using only the parts it found.' },
  { icon: ShieldCheck, title: 'Check', text: 'Every statement is compared with its source and gets a page link.' },
];

const TEAM = [
  { name: 'Muhammad Ayyan', github: 'Muhammad-Ayyan-aieng' },
  { name: 'Muhammad Umair', github: 'softwareengineerr0' },
  { name: 'Ahmed Sultan', github: 'ahmed-alarousi-se' },
  { name: 'Muhammad Usman', github: 'ranausman020000-code' },
  { name: 'Musaab Mohamed', github: 'musabjamal17-creator' },
  { name: 'Faisal Saleh', github: 'faisalShangab' },
];

const PROJECT_GITHUB = 'https://github.com/Aether-Nova-Dev';
const UNIVERSITY_SITE = 'https://www.final.edu.tr';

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

function GitHubMark({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** One teammate: GitHub picture (or initials if it cannot load) and a link to the profile. */
function TeamCard({ name, github }: { name: string; github: string }) {
  const [pictureFailed, setPictureFailed] = useState(false);
  return (
    <a className="team-card glass" href={`https://github.com/${github}`} target="_blank" rel="noopener noreferrer">
      <span className="team-card__picture" aria-hidden="true">
        {pictureFailed ? (
          initials(name)
        ) : (
          <img
            src={`https://github.com/${github}.png?size=160`}
            alt=""
            width={72}
            height={72}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setPictureFailed(true)}
          />
        )}
      </span>
      <span className="team-card__text">
        <strong>{name}</strong>
        <small>
          <GitHubMark size={14} /> {github}
        </small>
      </span>
    </a>
  );
}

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
  const inputRef = useRef<HTMLInputElement>(null);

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
    <div className="landing-qa glass">
      <div className="landing-qa__documents">
        <span className="landing-qa__label">
          {documents?.length ? 'Published documents. Pick one to start a question.' : 'Published documents'}
        </span>
        {documents === null && !documentsError && <span>Loading documents…</span>}
        {documentsError && <p className="landing-qa__error" role="alert">{documentsError}</p>}
        {noDocuments && <span>No public documents are available yet.</span>}
        {documents?.map((name) => (
          <button
            key={name}
            type="button"
            className="landing-qa__document"
            disabled={usedUp}
            onClick={() => {
              setQuestion(`What is ${name} about?`);
              inputRef.current?.focus();
            }}
          >
            <FileText size={14} aria-hidden="true" /> <span>{name}</span>
          </button>
        ))}
      </div>

      <form className="landing-qa__form" onSubmit={submit}>
        <MessageSquareText size={20} aria-hidden="true" />
        <input
          ref={inputRef}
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
          <span>{loading ? 'Thinking…' : 'Ask'}</span> <Send size={16} aria-hidden="true" />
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
  const [scrolled, setScrolled] = useState(false);
  // While a clicked link scrolls the page, the pill goes straight to it and skips the sections between.
  const goingTo = useRef(0);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    const onScrollEnd = () => {
      goingTo.current = 0;
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scrollend', onScrollEnd);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('scrollend', onScrollEnd);
    };
  }, []);

  function goTo(id: string) {
    goingTo.current = Date.now() + 1500;
    setActiveSection(id);
    setMobileMenuOpen(false);
  }

  const dotTheme =
    theme === 'dark'
      ? { baseColor: '#33333a', activeColor: '#f4f4f5', opacity: 0.6, glow: 0.2 }
      : { baseColor: '#cfcfd6', activeColor: '#18181b', opacity: 0.5, glow: 0.14 };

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
        if (visible[0]?.target.id && Date.now() > goingTo.current) {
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
        <div className={`landing-pill-bar glass${scrolled || mobileMenuOpen ? ' is-scrolled' : ''}`}>
          <a
            href="#overview"
            className="landing-pill-brand"
            onClick={() => goTo('overview')}
            aria-label="Aether Link overview"
          >
            <Logo showSubtitle={false} />
          </a>

          <div className="landing-pill-center">
            <PillNav
              items={LANDING_NAV}
              activeId={activeSection}
              onSelect={goTo}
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
                onClick={() => goTo(item.id)}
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
              <span className="landing-hero__line">Turn your documents</span>{' '}
              <span className="landing-hero__line">
                into answers you can{' '}
                <span className="landing-hero__trust">
                  trust.
                  <svg viewBox="0 0 200 18" preserveAspectRatio="none" aria-hidden="true">
                    <path d="M4 12 C 46 3, 104 2, 196 8" pathLength={1} />
                  </svg>
                </span>
              </span>
            </h1>
            <p>
              Drop in a contract, a handbook or a stack of scanned notes, then ask anything. Aether Link finds the right
              passage, writes a clear answer and shows you the exact page it came from.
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
            <p className="landing-hero__private">
              <LockKeyhole size={15} aria-hidden="true" /> Private by design. The AI runs on our own server.
            </p>
          </div>
          <HeroExample />
        </section>

        <section id="guest-qa" className="landing-section" aria-labelledby="guest-qa-heading">
          <div className="landing-section__head">
            <h2 id="guest-qa-heading">Ask the published documents</h2>
            <p>Try it now without an account. You get a few free questions each day.</p>
          </div>
          <GuestAskBox />
        </section>

        <section id="how" className="landing-section" aria-labelledby="how-heading">
          <div className="landing-section__head">
            <h2 id="how-heading">How it works</h2>
            <p>What happens between adding a file and getting an answer you can check.</p>
          </div>
          <ol className="home-steps">
            {STEPS.map(({ icon: Icon, title, text }, index) => (
              <li key={title} className="home-step glass">
                <span className="home-step__icon" aria-hidden="true">
                  <Icon size={20} />
                </span>
                <h3>
                  <span className="home-step__number">{index + 1}.</span> {title}
                </h3>
                <p>{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="stack" className="landing-stack" aria-labelledby="stack-heading">
          <div className="landing-section__head">
            <h2 id="stack-heading">Technologies we use</h2>
            <p>The tools behind Aether Link. Click one to visit its site.</p>
          </div>
          <LogoLoop
            className="home-logos"
            logos={AETHER_TECH_LOGOS}
            speed={38}
            direction="left"
            logoHeight={26}
            gap={16}
            pauseOnHover
            fadeOut={false}
            scaleOnHover={false}
            labels="inline"
            draggable={false}
            intro={false}
            ariaLabel="Technologies powering Aether Link"
          />
        </section>

        <section id="team" className="landing-section" aria-labelledby="team-heading">
          <div className="landing-section__head">
            <h2 id="team-heading">Meet the team</h2>
            <p>
              A Software Engineering project at{' '}
              <a className="home-link" href={UNIVERSITY_SITE} target="_blank" rel="noopener noreferrer">
                Final International University
              </a>
              . Say hello on GitHub.
            </p>
          </div>
          <ul className="team-grid">
            {TEAM.map((member) => (
              <li key={member.github}>
                <TeamCard {...member} />
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-footer__panel glass">
          <div className="landing-footer__start">
            <h2>Your documents have the answers.</h2>
            {isAuthenticated ? (
              <Link to="/chat" className="button button--primary button--pill">
                Go to your chats <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
              </Link>
            ) : (
              <Link to="/login" className="button button--primary button--pill">
                Continue with Google <ArrowRight size={16} className="button__arrow" aria-hidden="true" />
              </Link>
            )}
          </div>

          <div className="landing-footer__main">
            <div className="landing-footer__brand">
              <Logo showSubtitle={false} />
              <p>Ask questions about your own files and see where every answer comes from.</p>
              <a className="landing-footer__github" href={PROJECT_GITHUB} target="_blank" rel="noopener noreferrer">
                <GitHubMark size={18} /> Aether Link on GitHub
              </a>
            </div>
            <nav className="landing-footer__nav" aria-label="Footer">
              <div>
                <h3>Explore</h3>
                <a href="#guest-qa">Ask a question</a>
                <a href="#how">How it works</a>
                <a href="#stack">Technologies</a>
                <a href="#team">Team</a>
              </div>
              <div>
                <h3>Your workspace</h3>
                {isAuthenticated ? (
                  <>
                    <Link to="/chat">Chat</Link>
                    <Link to="/documents">Documents</Link>
                    <Link to="/chats">All chats</Link>
                  </>
                ) : (
                  <Link to="/login">Sign in</Link>
                )}
              </div>
            </nav>
          </div>

          <div className="landing-footer__end">
            <span>© {new Date().getFullYear()} Aether Link</span>
            <a className="home-link" href={UNIVERSITY_SITE} target="_blank" rel="noopener noreferrer">
              Final International University
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
