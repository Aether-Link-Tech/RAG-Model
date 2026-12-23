// FR-097 / AL-408: search while the user types. Waits until typing pauses (debounce) and
// cancels the previous request, so only the latest query's results are ever shown.
import { useEffect, useState } from 'react';
import { getErrorMessage } from '../services/api';
import { liveSearch } from '../services/searchService';
import type { LiveSearchHit } from '../types';

export const LIVE_SEARCH_DEBOUNCE_MS = 300;
export const LIVE_SEARCH_MIN_CHARS = 2;

export interface LiveSearchState {
  status: 'idle' | 'loading' | 'done' | 'error';
  results: LiveSearchHit[];
  message: string | null; // e.g. "showing keyword matches" when embeddings are down
  error: string | null;
}

const IDLE: LiveSearchState = { status: 'idle', results: [], message: null, error: null };

export function useLiveSearch(query: string): LiveSearchState {
  const q = query.trim();
  const [state, setState] = useState<LiveSearchState>(IDLE);

  useEffect(() => {
    if (q.length < LIVE_SEARCH_MIN_CHARS) {
      setState(IDLE);
      return;
    }
    // Keep the previous results on screen while the next ones load.
    setState((previous) => ({ ...previous, status: 'loading', error: null }));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      liveSearch(q, controller.signal)
        .then((response) => {
          if (controller.signal.aborted) return;
          setState({ status: 'done', results: response.results, message: response.message, error: null });
        })
        .catch((error) => {
          if (controller.signal.aborted) return; // replaced by a newer query
          setState({ status: 'error', results: [], message: null, error: getErrorMessage(error, 'Search is unavailable right now.') });
        });
    }, LIVE_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q]);

  return state;
}
