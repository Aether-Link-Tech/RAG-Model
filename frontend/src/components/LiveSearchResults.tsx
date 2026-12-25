// FR-097 live search (AL-408 / AL-409): passages from the user's own and public documents,
// shown while typing in the sidebar search. Owners open PDF/TXT results in the viewer at the
// passage's page; any other result opens a passage preview (other users' files stay closed).
import { Fragment, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { FileText, Globe, Lock, Users } from 'lucide-react';
import Modal from './Modal';
import Button from './Button';
import { isViewableDocument } from '../services/documentService';
import type { LiveSearchState } from '../hooks/useLiveSearch';
import type { LiveSearchHit } from '../types';

interface Props {
  id: string;
  search: LiveSearchState;
  onExitTop: () => void; // ArrowUp on the first result: back to the search box
  onEscape: () => void;
  onOpened: () => void; // a result opened another page (e.g. close the mobile sidebar)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Marks every matched word (case-insensitive) in the text.
export function highlight(text: string, terms: string[]): ReactNode {
  const words = [...new Set(terms.filter((term) => term.length > 1))].sort((a, b) => b.length - a.length);
  if (!words.length) return text;
  const pattern = new RegExp(`(${words.map(escapeRegExp).join('|')})`, 'gi');
  return text.split(pattern).map((part, index) =>
    index % 2 === 1 ? <mark key={index}>{part}</mark> : <Fragment key={index}>{part}</Fragment>,
  );
}

export function canOpenFile(hit: LiveSearchHit): boolean {
  return hit.is_owner && isViewableDocument({ mime_type: '', filename: hit.filename ?? '' });
}

function Where({ hit }: { hit: LiveSearchHit }) {
  const Icon = hit.visibility === 'private' ? Lock : hit.is_owner ? Globe : Users;
  const label = hit.visibility === 'private' ? 'Private' : hit.is_owner ? 'Public' : 'Shared';
  return (
    <span className="ws-live__meta">
      <Icon size={11} aria-hidden="true" /> {label}
      {hit.page ? ` · p. ${hit.page}` : ''}
      {hit.source_type === 'ocr' ? ' · image text' : ''}
    </span>
  );
}

export default function LiveSearchResults({ id, search, onExitTop, onEscape, onOpened }: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const [preview, setPreview] = useState<LiveSearchHit | null>(null);

  function open(hit: LiveSearchHit) {
    if (canOpenFile(hit)) {
      const page = hit.page ? `?page=${hit.page}` : '';
      navigate(`/documents/${encodeURIComponent(hit.document_id)}/view${page}`, {
        state: { returnTo: `${location.pathname}${location.search}` },
      });
      onOpened();
    } else {
      setPreview(hit);
    }
  }

  // ArrowUp / ArrowDown move between results; Escape goes back to the search box.
  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-live-hit]'));
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[Math.min(buttons.length - 1, current + 1)]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (current <= 0) onExitTop();
      else buttons[current - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
    }
  }

  const { status, results, message, error } = search;

  return (
    <div className="ws-nav-group ws-live" role="region" aria-label="Results in documents">
      <div className="ws-nav-label">
        <span>In documents</span>
        {status === 'loading' && <span className="spinner spinner--xs" role="status" aria-label="Searching" />}
      </div>

      {status === 'error' && (
        <p className="ws-live__note ws-live__note--error" role="alert">
          {error}
        </p>
      )}
      {status === 'done' && !results.length && <p className="ws-live__note">No matches in your documents.</p>}

      {results.length > 0 && (
        <ul id={id} className="ws-live__list" aria-label="Document results" onKeyDown={onKeyDown}>
          {results.map((hit) => (
            <li key={hit.document_id}>
              <button
                type="button"
                className="ws-live__hit"
                data-live-hit
                data-testid="live-hit"
                onClick={() => open(hit)}
                title={canOpenFile(hit) ? 'Open in the document viewer' : 'Show this passage'}
              >
                <span className="ws-live__name">
                  <FileText size={13} aria-hidden="true" />
                  <span>{hit.filename ?? 'Untitled document'}</span>
                </span>
                <Where hit={hit} />
                <span className="ws-live__snippet">{highlight(hit.snippet, hit.matched_terms)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {status === 'done' && results.length > 0 && message && <p className="ws-live__note">{message}</p>}

      <Modal
        open={preview !== null}
        title={preview?.filename ?? 'Passage'}
        onClose={() => setPreview(null)}
        footer={
          preview?.is_owner ? (
            <Button
              variant="ghost"
              onClick={() => {
                setPreview(null);
                navigate('/documents');
                onOpened();
              }}
            >
              Go to My Documents
            </Button>
          ) : undefined
        }
      >
        {preview && (
          <div className="ws-live__preview" data-testid="live-preview">
            <Where hit={preview} />
            {preview.section && <p className="ws-live__section">{preview.section}</p>}
            <p className="ws-live__passage">{highlight(preview.text, preview.matched_terms)}</p>
            <p className="ws-live__note">
              {preview.is_owner
                ? 'The viewer opens PDF and TXT files. Other files can be downloaded from My Documents.'
                : 'This public document belongs to another user, so only the matching passage is shown.'}
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}
