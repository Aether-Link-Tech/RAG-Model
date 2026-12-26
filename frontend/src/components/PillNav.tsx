import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

export interface PillNavItem {
  id: string;
  label: string;
  href: string;
  icon?: ReactNode;
  /** True for client-side React Router routes; false/omitted for anchor links like #ask. */
  isRoute?: boolean;
}

interface PillNavProps {
  items: PillNavItem[];
  activeId: string;
  onSelect?: (id: string) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * Capsule navigation strip with a sliding background pill anchored to the active item.
 * Works with both section anchors (#ask) and React Router links (/documents, /chat).
 */
export default function PillNav({
  items,
  activeId,
  onSelect,
  ariaLabel = 'Navigation',
  className = '',
}: PillNavProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number; shown: boolean; ready: boolean }>({
    left: 0,
    width: 0,
    shown: false,
    ready: false,
  });

  const measure = useCallback(() => {
    const activeEl = itemRefs.current[activeId];
    const container = listRef.current;
    if (!activeEl || !container) {
      // Nothing is active: keep the place, so the pill fades out there and in at the next item.
      setIndicator((prev) => (prev.shown ? { ...prev, shown: false } : prev));
      return;
    }
    const left = activeEl.offsetLeft;
    const width = activeEl.offsetWidth;
    setIndicator((prev) => ({
      left,
      width,
      shown: width > 0,
      // Slide only from one item to another, not from an empty place.
      ready: prev.shown,
    }));
  }, [activeId]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items]);

  useEffect(() => {
    let alive = true;
    const onResize = () => alive && measure();

    window.addEventListener('resize', onResize);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && listRef.current) {
      observer = new ResizeObserver(onResize);
      observer.observe(listRef.current);
    }

    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (alive) measure();
      });
    }

    return () => {
      alive = false;
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, [measure]);

  return (
    <nav className={`pill-nav ${className}`.trim()} aria-label={ariaLabel} ref={listRef}>
      {indicator.width > 0 && (
        <span
          aria-hidden="true"
          className={`pill-nav__indicator${indicator.ready ? ' is-ready' : ''}${indicator.shown ? '' : ' is-hidden'}`}
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
        />
      )}
      {items.map((item) => {
        const isActive = item.id === activeId;
        const itemClass = `pill-nav__item${isActive ? ' is-active' : ''}${
          indicator.width === 0 && isActive ? ' is-fallback' : ''
        }`;
        if (item.isRoute) {
          return (
            <Link
              key={item.id}
              ref={(el) => {
                itemRefs.current[item.id] = el;
              }}
              to={item.href}
              className={itemClass}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelect?.(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </Link>
          );
        }
        return (
          <a
            key={item.id}
            ref={(el) => {
              itemRefs.current[item.id] = el;
            }}
            href={item.href}
            className={itemClass}
            aria-current={isActive ? 'true' : undefined}
            onClick={() => onSelect?.(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
