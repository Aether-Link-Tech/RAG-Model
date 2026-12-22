import type { ChatSource } from '../types';

export interface AICitationProps {
  source: ChatSource;
  onSelect?: (source: ChatSource) => void;
}

export function AICitation({ source, onSelect }: AICitationProps) {
  const label = `${source.document_name}${source.page ? ` · p.${source.page}` : ''}`;

  return (
    <button
      type="button"
      className="ws-cite-chip"
      title={label}
      onClick={() => onSelect?.(source)}
    >
      {source.marker}
    </button>
  );
}
