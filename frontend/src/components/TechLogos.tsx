import type { LogoItem } from './LogoLoop';

/* Authentic SVG marks for core Aether Link technologies + clean typographic badges for local AI models. */

export function FastApiIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.477 2 2 6.477 2 12s4.477 10 10 10 10-4.477 10-10S17.523 2 12 2zm-.6 15.5v-4.4H8.5l4.9-6.6v4.4h2.9l-4.9 6.6z" />
    </svg>
  );
}

export function PythonIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <path d="M11.914 2C7.834 2 8.089 3.768 8.089 3.768l.004 1.832h3.896v.55H6.548S3 5.747 3 10.941c0 5.195 3.1 5.012 3.1 5.012h1.85v-2.412s-.1-3.1 3.05-3.1h5.25s2.95.048 2.95-2.852V4.718S19.654 2 11.914 2zm-1.69 1.652a.72.72 0 1 1 0 1.44.72.72 0 0 1 0-1.44z" />
      <path d="M12.086 22c4.08 0 3.825-1.768 3.825-1.768l-.004-1.832h-3.896v-.55h5.441S21 18.253 21 13.059c0-5.195-3.1-5.012-3.1-5.012h-1.85v2.412s.1 3.1-3.05 3.1H7.75s-2.95-.048-2.95 2.852v2.871S4.346 22 12.086 22zm1.69-1.652a.72.72 0 1 1 0-1.44.72.72 0 0 1 0 1.44z" />
    </svg>
  );
}

export function ReactIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none" />
      <ellipse cx="12" cy="12" rx="9.5" ry="3.8" />
      <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(60 12 12)" />
      <ellipse cx="12" cy="12" rx="9.5" ry="3.8" transform="rotate(120 12 12)" />
    </svg>
  );
}

export function PostgresIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="12" cy="6.2" rx="7" ry="3.2" />
      <path d="M5 6.2v5.4c0 1.77 3.13 3.2 7 3.2s7-1.43 7-3.2V6.2" />
      <path d="M5 11.6v5.2c0 1.77 3.13 3.2 7 3.2s7-1.43 7-3.2v-5.2" />
    </svg>
  );
}

export function ChromaIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
      <circle cx="9.2" cy="12" r="5.2" fillOpacity="0.45" />
      <circle cx="14.8" cy="12" r="5.2" fillOpacity="0.85" />
    </svg>
  );
}

export function RedisIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.5 3.5 7.5 12 11.5 20.5 7.5 12 3.5Z" />
      <path d="M3.5 12 12 16 20.5 12" />
      <path d="M3.5 16.5 12 20.5 20.5 16.5" />
    </svg>
  );
}

export function OllamaIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8.5 7V4.5a1.5 1.5 0 0 1 2.7-.9l1.1 1.4 1.1-1.4a1.5 1.5 0 0 1 2.7.9V7" />
      <rect x="6" y="7" width="12" height="12.5" rx="5.5" />
      <circle cx="9.8" cy="12.2" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="14.2" cy="12.2" r="0.9" fill="currentColor" stroke="none" />
      <path d="M10.5 15.2h3" />
    </svg>
  );
}

function ModelWordmark({ name, kind }: { name: string; kind: string }) {
  return (
    <span className="tech-wordmark">
      <span className="tech-wordmark__kind">{kind}</span>
      <span className="tech-wordmark__name">{name}</span>
    </span>
  );
}

export const AETHER_TECH_LOGOS: LogoItem[] = [
  {
    node: <FastApiIcon />,
    title: 'FastAPI',
    ariaLabel: 'FastAPI',
    href: 'https://fastapi.tiangolo.com',
  },
  {
    node: <PythonIcon />,
    title: 'Python',
    ariaLabel: 'Python',
    href: 'https://www.python.org',
  },
  {
    node: <ReactIcon />,
    title: 'React',
    ariaLabel: 'React',
    href: 'https://react.dev',
  },
  {
    node: <PostgresIcon />,
    title: 'PostgreSQL (RLS)',
    ariaLabel: 'PostgreSQL with Row-Level Security',
    href: 'https://www.postgresql.org',
  },
  {
    node: <ChromaIcon />,
    title: 'ChromaDB',
    ariaLabel: 'ChromaDB',
    href: 'https://www.trychroma.com',
  },
  {
    node: <RedisIcon />,
    title: 'Redis',
    ariaLabel: 'Redis',
    href: 'https://redis.io',
  },
  {
    node: <OllamaIcon />,
    title: 'Ollama',
    ariaLabel: 'Ollama',
    href: 'https://ollama.com',
  },
  {
    node: <ModelWordmark kind="Embed" name="nomic-embed-text" />,
    ariaLabel: 'nomic-embed-text embedding model',
    href: 'https://ollama.com/library/nomic-embed-text',
  },
  {
    node: <ModelWordmark kind="LLM" name="Qwen 2.5" />,
    ariaLabel: 'Qwen 2.5 language model',
    href: 'https://ollama.com/library/qwen2.5',
  },
  {
    node: <ModelWordmark kind="OCR" name="Florence-2 OCR" />,
    ariaLabel: 'Florence-2 OCR model',
    href: 'https://huggingface.co/microsoft/Florence-2-base',
  },
];
