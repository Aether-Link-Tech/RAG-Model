import { cn } from '@/lib/utils';

export interface GlassFilterOption<T extends string> {
  id: T;
  label: string;
  count?: number;
}

interface GlassFilterPillsProps<T extends string> {
  options: GlassFilterOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}

export function GlassFilterPills<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: GlassFilterPillsProps<T>) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'inline-flex w-fit max-w-full flex-wrap items-center gap-1 rounded-xl border border-border bg-muted/70 p-1',
        className,
      )}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            aria-label={opt.label}
            aria-pressed={active}
            onClick={() => onChange(opt.id)}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium whitespace-nowrap',
              'transition-[transform,background-color,color,box-shadow] duration-150 ease-[var(--ease-out)] active:scale-[0.97]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
              active
                ? 'bg-brand text-brand-foreground shadow-xs'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <span>{opt.label}</span>
            {typeof opt.count === 'number' && (
              <span
                aria-hidden="true"
                className={cn(
                  'rounded-md px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums',
                  active
                    ? 'bg-white/20 text-brand-foreground'
                    : 'bg-background/80 text-muted-foreground',
                )}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
