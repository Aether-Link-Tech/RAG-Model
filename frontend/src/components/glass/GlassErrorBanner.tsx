import { AlertTriangle, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';

interface GlassErrorBannerProps {
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export function GlassErrorBanner({
  message,
  onRetry,
  retryLabel = 'Retry',
  className,
}: GlassErrorBannerProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-start justify-between gap-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger)] sm:flex-row sm:items-center',
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        <span>{message}</span>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--danger-border)] bg-card px-3.5 py-1.5 text-xs font-medium text-foreground transition-[transform,background-color] duration-150 ease-[var(--ease-out)] hover:bg-accent active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {retryLabel}
        </button>
      )}
    </div>
  );
}
