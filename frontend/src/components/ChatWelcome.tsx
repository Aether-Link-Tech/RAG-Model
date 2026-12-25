import { useEffect, useState } from 'react';
import { ArrowRight, FileText, Quote } from 'lucide-react';
import AetherMark from './AetherMark';
import { displayNameOf, greetingFor } from '../utils/greeting';
import type { User } from '../types';

interface ChatWelcomeProps {
  user: User | null;
  /** File names of the indexed documents. */
  documents: string[];
  onAsk: (question: string) => void;
}

/** First view of a new chat: a greeting, what is ready to ask about, and starter questions. */
export default function ChatWelcome({ user, documents, onAsk }: ChatWelcomeProps) {
  // Picked once per new chat, so the words do not change while the page is open.
  const [pick] = useState(() => Math.random());
  const [now, setNow] = useState(() => new Date());

  // Follow the clock if the page stays open from evening into the night.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const count = documents.length;
  return (
    <div className="chat-welcome">
      <h1 className="chat-welcome__greeting">
        <AetherMark size={40} />
        <span>{greetingFor(displayNameOf(user), now, pick)}</span>
      </h1>
      <p className="chat-welcome__lead">
        {count > 0
          ? 'Ask your knowledge base anything.'
          : 'Upload a PDF, DOCX, TXT, or image to start asking questions.'}
      </p>
      {count > 0 && (
        <>
          <ul className="chat-welcome__facts">
            <li>
              <FileText size={13} aria-hidden="true" />
              {count} {count === 1 ? 'document' : 'documents'} ready
            </li>
            <li>
              <Quote size={13} aria-hidden="true" />
              Answers show their sources
            </li>
          </ul>
          <div className="ws-pills chat-welcome__starters">
            {documents.slice(0, 3).map((name) => (
              <button
                key={name}
                type="button"
                className="ws-pill-btn"
                onClick={() => onAsk(`Summarize the key points in ${name}`)}
              >
                <span>Summarize {name}</span>
                <ArrowRight size={13} />
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
