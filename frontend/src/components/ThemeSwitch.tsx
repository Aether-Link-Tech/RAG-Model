import { useEffect, useRef, useState } from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { ThemeSelector, type ThemeMode } from '@/components/al-edrisy/theme-selector';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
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
      <div ref={wrapRef} className={cn('relative inline-flex', className)}>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-8 rounded-lg border-border bg-card text-foreground hover:bg-accent"
          aria-label={`Appearance: ${activeOpt.label}`}
          aria-haspopup="menu"
          aria-expanded={open}
          title={`Appearance: ${activeOpt.label}`}
          onClick={() => setOpen((v) => !v)}
        >
          <ActiveIcon className="size-3.5" aria-hidden="true" />
        </Button>
        {open && (
          <div
            role="menu"
            aria-label="Appearance"
            className="absolute end-0 top-full z-50 mt-1.5 min-w-36 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[var(--shadow-float)]"
          >
            {OPTIONS.map(({ id, label, Icon }) => {
              const selected = preference === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    selected
                      ? 'bg-brand-subtle text-[var(--accent-text)]'
                      : 'text-foreground hover:bg-accent'
                  )}
                  onClick={() => {
                    setTheme(id);
                    setOpen(false);
                  }}
                >
                  <span className="flex items-center gap-2">
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span>{label}</span>
                  </span>
                  {selected && <Check className="size-3.5" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <ThemeSelector
      value={preference as ThemeMode}
      onValueChange={(mode) => setTheme(mode)}
      optionAriaLabel={(opt) => `${opt.label} appearance`}
      aria-label="Appearance"
      className={cn(
        'w-fit border-border bg-muted p-1',
        variant === 'labeled' && 'w-full justify-between',
        className
      )}
    />
  );
}
