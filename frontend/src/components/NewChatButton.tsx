import { MessageSquarePlus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const NEW_CHAT_SHORTCUT_LABEL = isMac ? '⌘ ⇧ O' : 'Ctrl Shift O';

// Clumps that drop when the snow is shaken off: place, size, delay and time.
const CLUMPS = [
  { right: 46, top: 5, size: 5, delay: 0, time: 0.75 },
  { right: 38, top: -1, size: 7, delay: 0.05, time: 0.65 },
  { right: 29, top: -4, size: 5, delay: 0.12, time: 0.8 },
  { right: 21, top: -3, size: 8, delay: 0.02, time: 0.7 },
  { right: 13, top: 0, size: 5, delay: 0.1, time: 0.62 },
  { right: 6, top: 6, size: 6, delay: 0.04, time: 0.78 },
];

/**
 * Round button in the bottom right corner that starts a new chat from any other page.
 * While snow is on it wears a cap of snow, which falls off when the mouse is over it.
 */
export default function NewChatButton({ snowOn = false }: { snowOn?: boolean }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="ws-newchat-fab"
      onClick={() => navigate(`/chat?new=${Date.now()}`)}
      title={`New chat (${NEW_CHAT_SHORTCUT_LABEL})`}
      aria-label="New chat"
      aria-keyshortcuts={isMac ? 'Meta+Shift+O' : 'Control+Shift+O'}
    >
      <MessageSquarePlus size={22} aria-hidden="true" />
      <span className="ws-newchat-fab__label" aria-hidden="true">
        New chat
      </span>
      {snowOn && (
        <span className="ws-newchat-fab__snow" aria-hidden="true">
          <svg className="ws-newchat-fab__cap" viewBox="0 0 56 56" width="56" height="56">
            <path d="M3 15 C4 5 11 -1 17 -3.5 C21 -6 25 -4.6 29 -5.6 C34 -6.6 38 -3.6 42 -1.5 C48 2 52 7 53 15 C50.5 16.5 48.5 11 45 10.5 C41.5 10 41 14 37.5 13 C34 12 33 7.5 29 8 C25 8.5 25 12.5 21 12 C17.5 11.5 16.5 8.5 13 10 C9.5 11.5 6 18 3 15 Z" />
          </svg>
          {CLUMPS.map((c) => (
            <i
              key={c.right}
              style={{
                right: c.right,
                top: c.top,
                width: c.size,
                height: c.size * 0.85,
                animationDelay: `${c.delay}s`,
                animationDuration: `${c.time}s`,
              }}
            />
          ))}
        </span>
      )}
    </button>
  );
}
