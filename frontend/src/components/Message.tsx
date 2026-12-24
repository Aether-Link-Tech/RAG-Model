import { useEffect, useState, type ReactNode } from 'react';

export interface MessageProps {
  from: 'user' | 'assistant';
  children: ReactNode;
  className?: string;
}

export function Message({ from, children, className }: MessageProps) {
  if (from === 'user') {
    return (
      <div className={`ws-turn-user ${className ?? ''}`.trim()}>
        {children}
      </div>
    );
  }

  return (
    <div className={`ws-turn-assistant ${className ?? ''}`.trim()}>
      {children}
    </div>
  );
}

export interface MessageAvatarProps {
  src?: string | null;
  name?: string | null;
  alt?: string;
  size?: number;
}

function getInitials(name?: string | null): string {
  const trimmed = name?.trim();
  if (!trimmed) return 'U';
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

export function MessageAvatar({ src, name, alt, size = 28 }: MessageAvatarProps) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (src && !imgError) {
    return (
      <img
        src={src}
        alt={alt ?? name ?? 'User avatar'}
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        style={{
          width: size,
          height: size,
          borderRadius: '999px',
          objectFit: 'cover',
          border: '1px solid var(--ws-border)',
          flexShrink: 0,
        }}
      />
    );
  }

  return (
    <span
      aria-label={alt ?? name ?? 'User avatar'}
      style={{
        width: size,
        height: size,
        borderRadius: '999px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: Math.max(10, Math.round(size * 0.4)),
        fontWeight: 600,
        background: 'var(--ws-violet-soft)',
        color: 'var(--ws-violet)',
        border: '1px solid var(--ws-border)',
        flexShrink: 0,
      }}
    >
      {getInitials(name)}
    </span>
  );
}

export interface MessageContentProps {
  children: ReactNode;
  className?: string;
}

export function MessageContent({ children, className }: MessageContentProps) {
  return <div className={className}>{children}</div>;
}

export interface MessageActionsProps {
  children: ReactNode;
  className?: string;
}

export function MessageActions({ children, className }: MessageActionsProps) {
  return (
    <div className={`ws-card__actions ${className ?? ''}`.trim()}>
      {children}
    </div>
  );
}
