import { useCallback, useEffect, useRef, useState } from 'react';

/** Long enough to see that the page is loading again, short enough not to wait for it. */
const MIN_VISIBLE_MS = 700;

/**
 * For Refresh buttons. The server often answers in a few milliseconds, so the loading state
 * would flash by unseen; this keeps it on screen for a short, fixed minimum.
 */
export function useRefresh(action: () => Promise<unknown> | void): [boolean, () => void] {
  const [refreshing, setRefreshing] = useState(false);
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    if (running.current) return;
    running.current = true;
    setRefreshing(true);
    void Promise.allSettled([action(), new Promise((resolve) => setTimeout(resolve, MIN_VISIBLE_MS))]).then(() => {
      running.current = false;
      if (mounted.current) setRefreshing(false);
    });
  }, [action]);

  return [refreshing, refresh];
}
