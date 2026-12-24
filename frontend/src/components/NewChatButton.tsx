import { MessageSquarePlus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const NEW_CHAT_SHORTCUT_LABEL = isMac ? '⌘ ⇧ O' : 'Ctrl Shift O';

/** Quick way back to a new chat from any other page (top right). */
export default function NewChatButton() {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="ws-newchat-btn"
      onClick={() => navigate(`/chat?new=${Date.now()}`)}
      title={`New chat (${NEW_CHAT_SHORTCUT_LABEL})`}
      aria-keyshortcuts={isMac ? 'Meta+Shift+O' : 'Control+Shift+O'}
    >
      <span>New chat</span>
      <MessageSquarePlus size={15} aria-hidden="true" />
    </button>
  );
}
