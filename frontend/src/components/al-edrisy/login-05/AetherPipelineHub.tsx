import * as React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { BookOpenCheck, FileText, Lock, ScanText } from 'lucide-react';
import logo from '@/assets/images/aether-link-logo.jpg';
import { AnimatedBeam02, AnimatedBeam02Node } from '@/components/al-edrisy/animated-beam-02';
import { ChromaIcon, FastApiIcon, OllamaIcon, PostgresIcon } from '@/components/TechLogos';
import { cn } from '@/lib/utils';

interface PipelineStage {
  id: number;
  label: string;
  description: string;
}

const STAGES: PipelineStage[] = [
  {
    id: 0,
    label: 'Ingest & OCR',
    description: 'Sandboxed parsing and adaptive OCR for PDF, DOCX, TXT, PNG & JPG.',
  },
  {
    id: 1,
    label: 'Hybrid RLS Retrieval',
    description: 'Dense vectors and keyword search scoped strictly to your permissions.',
  },
  {
    id: 2,
    label: 'Verifiable Citations',
    description: 'Local LLM answers linked directly to page numbers and passages.',
  },
];

type NodeKey = 'pdf' | 'ocr' | 'api' | 'llm' | 'pg' | 'chroma' | 'vault' | 'cite';

interface NodeMeta {
  key: NodeKey;
  label: string;
  tone: 'light' | 'dark';
  stage: number;
  curvature: number;
  reverse?: boolean;
  seed: number;
  duration: number;
  renderIcon: () => React.ReactNode;
}

const NODE_ORDER: NodeMeta[] = [
  {
    key: 'pdf',
    label: 'PDF & DOCX',
    tone: 'light',
    stage: 0,
    curvature: 18,
    seed: 1,
    duration: 4.2,
    renderIcon: () => <FileText className="size-5 text-[var(--accent-text)]" aria-hidden="true" />,
  },
  {
    key: 'ocr',
    label: 'Florence-2 OCR',
    tone: 'dark',
    stage: 0,
    curvature: 0,
    seed: 2,
    duration: 4.55,
    renderIcon: () => <ScanText className="size-5 text-white" aria-hidden="true" />,
  },
  {
    key: 'api',
    label: 'FastAPI Engine',
    tone: 'light',
    stage: 1,
    curvature: 18,
    seed: 3,
    duration: 4.9,
    renderIcon: () => (
      <span className="text-[var(--success)]">
        <FastApiIcon />
      </span>
    ),
  },
  {
    key: 'llm',
    label: 'Ollama Local LLM',
    tone: 'dark',
    stage: 2,
    curvature: 0,
    seed: 4,
    duration: 5.25,
    renderIcon: () => <OllamaIcon />,
  },
  {
    key: 'pg',
    label: 'PostgreSQL RLS',
    tone: 'dark',
    stage: 1,
    curvature: 0,
    seed: 5,
    duration: 5.6,
    renderIcon: () => <PostgresIcon />,
  },
  {
    key: 'chroma',
    label: 'ChromaDB Vectors',
    tone: 'light',
    stage: 1,
    curvature: -18,
    seed: 6,
    duration: 5.95,
    renderIcon: () => (
      <span className="text-[var(--accent-text)]">
        <ChromaIcon />
      </span>
    ),
  },
  {
    key: 'vault',
    label: 'Private Isolation',
    tone: 'dark',
    stage: 0,
    curvature: 0,
    seed: 7,
    duration: 6.3,
    renderIcon: () => <Lock className="size-5 text-white" aria-hidden="true" />,
  },
  {
    key: 'cite',
    label: 'Cited Answers',
    tone: 'light',
    stage: 2,
    curvature: -18,
    reverse: true,
    seed: 8,
    duration: 6.65,
    renderIcon: () => <BookOpenCheck className="size-5 text-foreground" aria-hidden="true" />,
  },
];

export function AetherPipelineHub() {
  const prefersReducedMotion = useReducedMotion();
  const [activeStage, setActiveStage] = React.useState(0);
  const [hoveredNode, setHoveredNode] = React.useState<NodeMeta | null>(null);
  const [paused, setPaused] = React.useState(false);

  const containerRef = React.useRef<HTMLDivElement>(null);
  const hubRef = React.useRef<HTMLDivElement>(null);
  const pdfRef = React.useRef<HTMLDivElement>(null);
  const ocrRef = React.useRef<HTMLDivElement>(null);
  const apiRef = React.useRef<HTMLDivElement>(null);
  const llmRef = React.useRef<HTMLDivElement>(null);
  const pgRef = React.useRef<HTMLDivElement>(null);
  const chromaRef = React.useRef<HTMLDivElement>(null);
  const vaultRef = React.useRef<HTMLDivElement>(null);
  const citeRef = React.useRef<HTMLDivElement>(null);

  const nodeRefs: Record<NodeKey, React.RefObject<HTMLDivElement | null>> = {
    pdf: pdfRef,
    ocr: ocrRef,
    api: apiRef,
    llm: llmRef,
    pg: pgRef,
    chroma: chromaRef,
    vault: vaultRef,
    cite: citeRef,
  };

  React.useEffect(() => {
    if (prefersReducedMotion || paused) return;
    const timer = window.setInterval(() => {
      setActiveStage((prev) => (prev + 1) % STAGES.length);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [prefersReducedMotion, paused]);

  const stage = STAGES[activeStage];

  const renderTile = (node: NodeMeta) => {
    const isActive = hoveredNode ? hoveredNode.key === node.key : node.stage === activeStage;
    return (
      <AnimatedBeam02Node
        key={node.key}
        ref={nodeRefs[node.key]}
        role="img"
        aria-label={node.label}
        title={node.label}
        onMouseEnter={() => setHoveredNode(node)}
        onMouseLeave={() => setHoveredNode(null)}
        onFocus={() => setHoveredNode(node)}
        onBlur={() => setHoveredNode(null)}
        className={cn(
          'size-12 cursor-default rounded-2xl transition-[border-color,box-shadow,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] sm:size-[54px]',
          node.tone === 'dark'
            ? 'border-[var(--tile-dark-border)] bg-[var(--tile-dark)] text-white shadow-[var(--shadow-tile)]'
            : 'border-border bg-card text-foreground shadow-[var(--shadow-node)]',
          isActive &&
            'ring-2 ring-[var(--accent-border)] scale-[1.05] motion-reduce:scale-100',
        )}
      >
        {node.renderIcon()}
      </AnimatedBeam02Node>
    );
  };

  return (
    <div
      className="flex w-full flex-1 flex-col items-center justify-between gap-8"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => {
        setPaused(false);
        setHoveredNode(null);
      }}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      {/* 3x3 Constellation with AnimatedBeam02 connectors */}
      <div
        ref={containerRef}
        className="relative mx-auto my-auto aspect-square w-full max-w-[340px] sm:max-w-[372px]"
      >
        {/* Subtle architectural dashed frame lines */}
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          className="pointer-events-none absolute inset-0 h-full w-full text-foreground/10"
        >
          <path
            d="M 16.7 16.7 L 83.3 16.7 L 83.3 83.3 L 16.7 83.3 Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.4"
            strokeDasharray="1.6 1.6"
          />
          <path
            d="M 16.7 16.7 L 83.3 83.3 M 83.3 16.7 L 16.7 83.3 M 50 16.7 L 50 83.3 M 16.7 50 L 83.3 50"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.35"
            strokeDasharray="1.4 1.8"
          />
        </svg>

        {/* Fibre-optic light-packet beams */}
        {NODE_ORDER.map((node) => (
          <AnimatedBeam02
            key={node.key}
            containerRef={containerRef}
            fromRef={nodeRefs[node.key]}
            toRef={hubRef}
            curvature={node.curvature}
            reverse={node.reverse}
            seed={node.seed}
            duration={node.duration}
            pulses={1}
            tail={0.36}
            glow={hoveredNode?.key === node.key || node.stage === activeStage ? 0.72 : 0.38}
            pathWidth={1.75}
          />
        ))}

        {/* 3x3 Node Grid */}
        <div className="relative z-10 grid h-full w-full grid-cols-3 place-items-center gap-4 sm:gap-6">
          {renderTile(NODE_ORDER[0])}
          {renderTile(NODE_ORDER[1])}
          {renderTile(NODE_ORDER[2])}
          {renderTile(NODE_ORDER[3])}

          {/* Center Glossy Hub */}
          <AnimatedBeam02Node
            ref={hubRef}
            size="lg"
            role="img"
            aria-label="Aether Link Hub"
            className="size-16 rounded-[20px] border border-[var(--tile-dark-border)] bg-[var(--tile-dark)] p-2 text-white shadow-[var(--shadow-tile)] ring-[6px] ring-[var(--bg-stage)] sm:size-[72px]"
          >
            <img
              src={logo}
              alt="Aether Link"
              className="size-full rounded-[12px] object-cover"
            />
          </AnimatedBeam02Node>

          {renderTile(NODE_ORDER[4])}
          {renderTile(NODE_ORDER[5])}
          {renderTile(NODE_ORDER[6])}
          {renderTile(NODE_ORDER[7])}
        </div>
      </div>

      {/* Live Caption + 3-Dot Stage Switcher */}
      <div className="flex w-full max-w-sm flex-col items-center gap-4">
        <div className="min-h-[46px] text-center">
          <AnimatePresence mode="wait">
            {hoveredNode ? (
              <motion.div
                key={`node-${hoveredNode.key}`}
                initial={prefersReducedMotion ? false : { opacity: 0, y: 4, filter: 'blur(2px)' }}
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4, filter: 'blur(2px)' }}
                transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                className="flex flex-col items-center gap-1"
              >
                <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-semibold text-foreground shadow-2xs">
                  {hoveredNode.label}
                </span>
                <span className="text-xs text-muted-foreground">
                  {STAGES[hoveredNode.stage].label}
                </span>
              </motion.div>
            ) : (
              <motion.div
                key={`stage-${stage.id}`}
                initial={prefersReducedMotion ? false : { opacity: 0, y: 4, filter: 'blur(2px)' }}
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4, filter: 'blur(2px)' }}
                transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
                className="space-y-1"
              >
                <p className="text-xs font-semibold text-foreground">{stage.label}</p>
                <p className="text-xs leading-relaxed text-muted-foreground">{stage.description}</p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <div
          className="inline-flex items-center gap-2 rounded-full border border-border bg-card/80 px-2.5 py-1.5 backdrop-blur-sm"
          role="tablist"
          aria-label="Pipeline stages"
        >
          {STAGES.map((s) => {
            const selected = s.id === activeStage;
            return (
              <button
                key={s.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={`Stage ${s.id + 1}: ${s.label}`}
                onClick={() => setActiveStage(s.id)}
                className={cn(
                  'h-1.5 cursor-pointer rounded-full transition-[width,background-color,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none',
                  selected
                    ? 'w-5 bg-[var(--ink)]'
                    : 'w-1.5 bg-foreground/20 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-foreground/45',
                )}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

export default AetherPipelineHub;
