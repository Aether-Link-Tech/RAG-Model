import { useCallback, useEffect, useRef, useState } from 'react';

const OPEN_DELAY = 90;
const CLOSE_DELAY = 220;
// The mouse may be on any of these without closing the sidebar.
const KEEP_OPEN = '.ws-sidebar, .ws-sidebar-resizer, [data-sidebar-toggle], [data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"]';

/**
 * While the sidebar is hidden, moving the mouse onto its button (or the window's left edge) slides
 * it in over the page. It slides out again soon after the mouse leaves. Mouse only: on touch
 * screens the button simply opens it.
 */
export function useSidebarPeek(collapsed: boolean) {
  const [peek, setPeek] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const plan = useCallback((next: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setPeek(next), next ? OPEN_DELAY : CLOSE_DELAY);
  }, []);

  useEffect(() => {
    if (!collapsed) {
      window.clearTimeout(timer.current);
      setPeek(false);
      return;
    }
    let inside = false;
    const follow = (now: boolean) => {
      if (now === inside) return;
      inside = now;
      plan(now);
    };
    const onOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target = event.target as Element | null;
      if (!target?.closest) return;
      // Menus and pop-ups only keep an open sidebar open; they never open it.
      follow(Boolean(target.closest(inside ? KEEP_OPEN : '.ws-sidebar, .ws-sidebar-resizer, [data-sidebar-toggle]')));
    };
    const onLeaveWindow = () => follow(false);
    document.addEventListener('pointerover', onOver);
    document.documentElement.addEventListener('pointerleave', onLeaveWindow);
    return () => {
      window.clearTimeout(timer.current);
      document.removeEventListener('pointerover', onOver);
      document.documentElement.removeEventListener('pointerleave', onLeaveWindow);
    };
  }, [collapsed, plan]);

  return collapsed && peek;
}
