import type { ReactNode } from 'react';

export interface AdminStat {
  label: string;
  value: string;
  icon: ReactNode;
  tone?: 'normal' | 'danger' | 'success' | 'warn';
  /** Small line under the number. */
  note?: string;
  /** Makes the card a button, for example to filter the table below. */
  onClick?: () => void;
  active?: boolean;
}

/** The row of number cards at the top of an admin page. */
export default function AdminStats({ stats, label }: { stats: AdminStat[]; label: string }) {
  return (
    <section className="admin-stats" aria-label={label}>
      {stats.map((stat) => {
        const className = `admin-stat admin-stat--${stat.tone ?? 'normal'}${stat.active ? ' is-active' : ''}`;
        const content = (
          <>
            <span className="admin-stat__icon" aria-hidden="true">
              {stat.icon}
            </span>
            <span className="admin-stat__text">
              <span>{stat.label}</span>
              <strong data-testid={`stat-${stat.label}`}>{stat.value}</strong>
              {stat.note && <small>{stat.note}</small>}
            </span>
          </>
        );
        return stat.onClick ? (
          <button key={stat.label} type="button" className={className} aria-pressed={stat.active} onClick={stat.onClick}>
            {content}
          </button>
        ) : (
          <div key={stat.label} className={className}>
            {content}
          </div>
        );
      })}
    </section>
  );
}
