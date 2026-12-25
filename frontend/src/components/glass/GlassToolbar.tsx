import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface GlassToolbarProps {
  left?: ReactNode;
  center?: ReactNode;
  right?: ReactNode;
  className?: string;
}

export function GlassToolbar({ left, center, right, className }: GlassToolbarProps) {
  return (
    <header
      className={cn(
        'sticky top-3 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/90 px-4 py-2.5 shadow-[var(--shadow-pill)] backdrop-blur-md',
        className,
      )}
    >
      {left && <div className="flex min-w-0 items-center gap-3">{left}</div>}
      {center && (
        <div className="order-3 flex w-full items-center gap-1 overflow-x-auto sm:order-2 sm:w-auto">
          {center}
        </div>
      )}
      {right && (
        <div className="order-2 flex shrink-0 items-center gap-2 sm:order-3">{right}</div>
      )}
    </header>
  );
}
