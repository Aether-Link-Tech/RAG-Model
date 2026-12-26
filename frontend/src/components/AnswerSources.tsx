import { useId, useState } from 'react';
import { BookOpen, ChevronDown, FileText, Image } from 'lucide-react';
import { fileKind } from '../utils/format';
import type { ChatSource } from '../types';

interface AnswerSourcesProps {
  sources: ChatSource[];
  /** Start with the cards in view (the latest answer). */
  defaultOpen: boolean;
  onOpen: (source: ChatSource) => void;
}

/** "Show sources" under an answer: opens the file cards with their page and match, smoothly. */
export default function AnswerSources({ sources, defaultOpen, onOpen }: AnswerSourcesProps) {
  const [open, setOpen] = useState(defaultOpen);
  const listId = useId();
  if (!sources.length) return null;

  return (
    <div className="answer-sources">
      <button
        type="button"
        className="answer-sources__toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((value) => !value)}
      >
        <BookOpen size={14} aria-hidden="true" />
        <span>
          {open ? 'Hide' : 'Show'} {sources.length === 1 ? '1 source' : `${sources.length} sources`}
        </span>
        <ChevronDown size={14} className="answer-sources__arrow" aria-hidden="true" />
      </button>
      <div id={listId} className={`answer-sources__fold${open ? ' is-open' : ''}`} inert={!open}>
        <ul>
          {sources.map((source, index) => {
            const match = Math.round(Math.max(0, Math.min(1, source.score)) * 100);
            const Icon = fileKind(source.document_name) === 'img' ? Image : FileText;
            const place = [source.page ? `Page ${source.page}` : null, source.section].filter(Boolean).join(' · ');
            return (
              <li key={source.marker} style={{ transitionDelay: open ? `${Math.min(index, 5) * 45}ms` : '0ms' }}>
                <button
                  type="button"
                  className="answer-source"
                  aria-label={`Open source ${source.marker}: ${source.document_name}`}
                  onClick={() => onOpen(source)}
                >
                  <span className="answer-source__icon" aria-hidden="true">
                    <Icon size={17} />
                  </span>
                  <span className="answer-source__text">
                    <strong title={source.document_name}>{source.document_name}</strong>
                    <small>{place || `Source ${source.marker}`}</small>
                    <span className="answer-source__meter" aria-hidden="true">
                      <span style={{ transform: `scaleX(${open ? match / 100 : 0})` }} />
                    </span>
                  </span>
                  <span className="answer-source__match" title="How well this passage matches the question">
                    {match}%
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
