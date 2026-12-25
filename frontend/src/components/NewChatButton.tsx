import { MessageSquarePlus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const NEW_CHAT_SHORTCUT_LABEL = isMac ? '⌘ ⇧ O' : 'Ctrl Shift O';

/** Round button in the bottom right corner that starts a new chat from any other page. */
export default function NewChatButton() {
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
      <span aria-hidden="true">New chat</span>
    </button>
  );
}
