import { useId } from 'react';
import { formatBytes } from '../utils/format';
import type { UploadCheckResponse } from '../types';

// Inside of the storage drum in the drawing: the level moves between these two.
const LEVEL_TOP = 11;
const LEVEL_BOTTOM = 51;

/** Storage in the sidebar: a drum that fills up, with the space used and left. */
export default function StorageCard({ quota }: { quota: UploadCheckResponse }) {
  const clipId = useId();
  const limited = quota.storage_limit > 0;
  const used = Math.max(0, quota.storage_used);
  const rawPct = limited ? Math.min(100, (used / quota.storage_limit) * 100) : 0;
  const pct = Math.round(rawPct);
  const pctLabel = used > 0 && rawPct < 1 ? '<1%' : `${pct}%`;
  const tone = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'normal';
  // Always show a little in the drum once something is stored.
  const shownPct = used > 0 ? Math.max(7, rawPct) : 0;
  const level = LEVEL_BOTTOM - ((LEVEL_BOTTOM - LEVEL_TOP) * shownPct) / 100;

  return (
    <div className={`storage-card storage-card--${tone}`}>
      <div
        className="storage-card__drum"
        {...(limited
          ? {
              role: 'progressbar',
              'aria-label': 'Storage used',
              'aria-valuenow': pct,
              'aria-valuemin': 0,
              'aria-valuemax': 100,
            }
          : { 'aria-hidden': true })}
      >
        <svg viewBox="0 0 48 60" width="48" height="60" aria-hidden="true">
          <defs>
            <clipPath id={clipId}>
              <path d="M3 11 V49 A21 8 0 0 0 45 49 V11 A21 8 0 0 1 3 11 Z" />
            </clipPath>
          </defs>
          <path className="storage-card__glass" d="M3 11 V49 A21 8 0 0 0 45 49 V11 A21 8 0 0 0 3 11 Z" />
          {shownPct > 0 && (
            <g clipPath={`url(#${clipId})`}>
              <g className="storage-card__level" style={{ transform: `translateY(${level}px)` }}>
                <path className="storage-card__fill" d="M3 0 A21 6 0 0 0 45 0 V60 H3 Z" />
                <ellipse className="storage-card__surface" cx="24" cy="0" rx="21" ry="6" />
              </g>
            </g>
          )}
          <path className="storage-card__ring" d="M3 24 A21 8 0 0 0 45 24 M3 37 A21 8 0 0 0 45 37" />
          <path className="storage-card__edge" d="M3 11 V49 A21 8 0 0 0 45 49 V11" />
          <ellipse className="storage-card__edge" cx="24" cy="11" rx="21" ry="8" />
        </svg>
      </div>
      <div className="storage-card__text">
        <div className="storage-card__head">
          <span className="storage-card__title">Storage</span>
          {limited && <span className="storage-card__pct">{pctLabel}</span>}
        </div>
        <dl className="storage-card__numbers">
          <div>
            <dt>Used</dt>
            <dd>{formatBytes(used)}</dd>
          </div>
          {limited && (
            <div>
              <dt>Left</dt>
              <dd>{formatBytes(Math.max(0, quota.storage_limit - used))}</dd>
            </div>
          )}
        </dl>
        {quota.uploads_left !== null && (
          <div className="storage-card__uploads">
            {quota.uploads_left} {quota.uploads_left === 1 ? 'upload' : 'uploads'} left
          </div>
        )}
      </div>
    </div>
  );
}
