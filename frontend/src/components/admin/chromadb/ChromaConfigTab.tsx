import { Layers, Server, ShieldCheck } from 'lucide-react';
import ContentSkeleton from '@/components/al-edrisy/content-skeleton';
import { CopyButton } from './CopyButton';
import type { ChromaStatus } from '@/types';

interface ChromaConfigTabProps {
  status: ChromaStatus | null;
  loading: boolean;
}

function ConfigRow({ label, value, copyable }: { label: string; value: string; copyable?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-black/[0.06] py-3.5 text-sm last:border-b-0 dark:border-white/[0.07]">
      <dt className="shrink-0 text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-zinc-900 dark:text-zinc-100">
        <span className="truncate">{value}</span>
        {copyable && value !== '—' && <CopyButton value={value} label={label} className="size-6" />}
      </dd>
    </div>
  );
}

export function ChromaConfigTab({ status, loading }: ChromaConfigTabProps) {
  if (loading && !status) {
    return (
      <div className="space-y-3 py-4">
        <ContentSkeleton className="h-44 w-full rounded-2xl" />
      </div>
    );
  }

  const endpoint = status ? `${status.host}:${status.port}` : '—';

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section className="rounded-2xl border border-black/[0.08] bg-white/65 px-6 py-5 backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.03]">
        <header className="mb-3 flex items-center gap-2">
          <Server className="size-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Connection
          </h2>
        </header>
        <dl>
          <ConfigRow label="Endpoint" value={endpoint} copyable />
          <ConfigRow label="Host" value={status?.host ?? '—'} copyable />
          <ConfigRow label="Port" value={status ? String(status.port) : '—'} />
          <ConfigRow label="Latency" value={status?.latency_ms != null ? `${status.latency_ms} ms` : '—'} />
          <ConfigRow label="Status" value={status?.status ?? '—'} />
        </dl>
      </section>

      <section className="rounded-2xl border border-black/[0.08] bg-white/65 px-6 py-5 backdrop-blur-xl dark:border-white/[0.08] dark:bg-white/[0.03]">
        <header className="mb-3 flex items-center gap-2">
          <Layers className="size-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Embeddings & Collections
          </h2>
        </header>
        <dl>
          <ConfigRow label="Embedding model" value={status?.embedding_model ?? '—'} copyable />
          <ConfigRow
            label="Embedding dim"
            value={status?.embedding_dim != null ? String(status.embedding_dim) : '—'}
          />
          <ConfigRow label="Public collection" value={status?.public_collection ?? '—'} copyable />
          <ConfigRow
            label="Private template"
            value={status?.private_collection_template ?? '—'}
            copyable
          />
        </dl>
      </section>

      <section className="rounded-2xl border border-black/[0.08] bg-white/65 px-6 py-5 backdrop-blur-xl md:col-span-2 dark:border-white/[0.08] dark:bg-white/[0.03]">
        <header className="mb-3 flex items-center gap-2">
          <ShieldCheck className="size-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Server & Heartbeat
          </h2>
        </header>
        <dl className="md:grid md:grid-cols-2 md:gap-x-10">
          <ConfigRow label="Server version" value={status?.version ?? '—'} />
          <ConfigRow
            label="Heartbeat"
            value={status?.heartbeat != null ? String(status.heartbeat) : '—'}
          />
        </dl>
      </section>
    </div>
  );
}
