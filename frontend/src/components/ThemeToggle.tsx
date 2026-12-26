import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../hooks/useTheme';

interface ThemeToggleProps {
  className?: string;
}

/** One switch for light and dark mode, shown in the top right of each page. */
export default function ThemeToggle({ className = '' }: ThemeToggleProps) {
  const { resolved, setTheme } = useTheme();
  const dark = resolved === 'dark';
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={label}
      title={label}
      className={`ws-theme-toggle${dark ? ' is-dark' : ''}${className ? ` ${className}` : ''}`}
      onClick={() => setTheme(dark ? 'light' : 'dark')}
    >
      <span className="ws-theme-toggle__track" aria-hidden="true">
        <Sun className="ws-theme-toggle__icon ws-theme-toggle__icon--sun" size={13} />
        <Moon className="ws-theme-toggle__icon ws-theme-toggle__icon--moon" size={13} />
      </span>
      <span className="ws-theme-toggle__knob" aria-hidden="true">
        <Sun className="ws-theme-toggle__knob-icon ws-theme-toggle__knob-icon--sun" size={12} />
        <Moon className="ws-theme-toggle__knob-icon ws-theme-toggle__knob-icon--moon" size={12} />
      </span>
    </button>
  );
}
