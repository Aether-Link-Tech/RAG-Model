import { CircleAlert, CircleCheck, Clock, Globe, Loader2, Lock, ShieldAlert, Users } from 'lucide-react';
import type { DocumentStatus, DocumentVisibility } from '../types';

const STATUS = {
  pending: { label: 'Queued', Icon: Clock, spinning: false },
  queued: { label: 'Queued', Icon: Clock, spinning: false },
  scanning: { label: 'Scanning', Icon: Loader2, spinning: true },
  processing: { label: 'Processing', Icon: Loader2, spinning: true },
  indexed: { label: 'Ready', Icon: CircleCheck, spinning: false },
  failed: { label: 'Failed', Icon: CircleAlert, spinning: false },
  rejected: { label: 'Rejected', Icon: ShieldAlert, spinning: false },
} as const;

export function StatusBadge({ status }: { status: DocumentStatus }) {
  const { label, Icon, spinning } = STATUS[status];
  return (
    <span className={`badge badge--${status} tabular-nums`} data-testid="status-badge">
      <Icon
        className={spinning ? 'size-3 shrink-0 animate-spin' : 'size-3 shrink-0'}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}

export function VisibilityBadge({ visibility, isOwner }: { visibility: DocumentVisibility; isOwner: boolean }) {
  if (visibility === 'private') {
    return (
      <span className="badge badge--private">
        <Lock className="size-3 shrink-0" aria-hidden="true" />
        <span>Private</span>
      </span>
    );
  }
  return (
    <span className="badge badge--public">
      {isOwner ? <Globe className="size-3 shrink-0" aria-hidden="true" /> : <Users className="size-3 shrink-0" aria-hidden="true" />}
      <span>{isOwner ? 'Public' : 'Shared'}</span>
    </span>
  );
}
