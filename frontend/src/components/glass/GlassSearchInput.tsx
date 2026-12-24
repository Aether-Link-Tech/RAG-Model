import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface GlassSearchInputProps {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}

export function GlassSearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
  className,
  inputRef,
}: GlassSearchInputProps) {
  return (
    <div className={cn('relative w-full sm:max-w-xs md:max-w-sm', className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault();
            onChange('');
          }
        }}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={cn(
          'h-9 w-full rounded-lg border border-border bg-card pl-10 text-sm text-foreground placeholder:text-muted-foreground',
          'transition-[border-color,box-shadow,background-color] duration-150 ease-[var(--ease-out)]',
          'hover:border-border-strong focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/25',
          value ? 'pr-9' : 'pr-3.5',
        )}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute top-1/2 right-1.5 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground transition-[transform,background-color,color] duration-150 ease-[var(--ease-out)] hover:bg-accent hover:text-foreground active:scale-[0.95] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
