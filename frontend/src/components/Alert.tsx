import { TriangleAlert } from 'lucide-react';

export default function Alert({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div
      className="flex items-start gap-2.5 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--danger)]"
      role="alert"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
