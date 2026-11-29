import { useEffect, useRef, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme, type ThemePreference } from '../hooks/useTheme';

const OPTIONS: { id: ThemePreference; label: string; Icon: typeof Sun }[] = [
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark', Icon: Moon },
  { id: 'system', label: 'System', Icon: Monitor },
];

interface ThemeSwitchProps {
  /** 'segmented' = 3 direct radio buttons; 'menu' = compact trigger button with dropdown; 'labeled' = icons + labels */
  variant?: 'segmented' | 'menu' | 'labeled';
  className?: string;
}

export default function ThemeSwitch({ variant = 'segmented', className = '' }: ThemeSwitchProps) {
  const { preference, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (variant === 'menu') {
    const activeOpt = OPTIONS.find((o) => o.id === preference) ?? OPTIONS[2];
    const ActiveIcon = activeOpt.Icon;
    return (
      <div ref={wrapRef} className={`theme-menu ${className}`.trim()}>
        <button
          type="button"
          className="icon-button theme-menu__trigger"
          aria-label={`Appearance: ${activeOpt.label}`}
          aria-haspopup="menu"
          aria-expanded={open}
          title={`Appearance: ${activeOpt.label}`}
          onClick={() => setOpen((v) => !v)}
        >
          <ActiveIcon size={15} aria-hidden="true" />
        </button>
        {open && (
          <div className="theme-menu__popover" role="menu" aria-label="Appearance">
            {OPTIONS.map(({ id, label, Icon }) => {
              const selected = preference === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`theme-menu__item${selected ? ' is-active' : ''}`}
                  onClick={() => {
                    setTheme(id);
                    setOpen(false);
                  }}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`theme-switch${variant === 'labeled' ? ' theme-switch--labeled' : ''} ${className}`.trim()}
      role="radiogroup"
      aria-label="Appearance"
    >
      {OPTIONS.map(({ id, label, Icon }) => {
        const active = preference === id;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`${label} appearance`}
            title={`${label} mode`}
            className={`theme-switch__btn${active ? ' is-active' : ''}`}
            onClick={() => setTheme(id)}
          >
            <Icon size={14} aria-hidden="true" />
            {variant === 'labeled' && <span>{label}</span>}
          </button>
        );
      })}
    </div>
  );
}
