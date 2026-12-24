import { useCallback, useSyncExternalStore } from 'react';

// Pinned chats are kept in this browser only (per user), so pinning needs no
// backend change. Newest pin first.

const PREFIX = 'aether.pinnedChats.';
const listeners = new Set<() => void>();
const cache = new Map<string, string[]>();
const EMPTY: string[] = [];

function keyFor(userId: string) {
  return `${PREFIX}${userId}`;
}

function read(userId: string): string[] {
  const cached = cache.get(userId);
  if (cached) return cached;
  let ids: string[] = EMPTY;
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(keyFor(userId)) ?? '[]');
    if (Array.isArray(parsed)) ids = parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    ids = EMPTY;
  }
  cache.set(userId, ids);
  return ids;
}

function write(userId: string, ids: string[]) {
  cache.set(userId, ids);
  try {
    window.localStorage.setItem(keyFor(userId), JSON.stringify(ids));
  } catch {
    // Storage can be blocked; pins then last for this visit only.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Keep other tabs in step.
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(PREFIX)) {
      cache.clear();
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function usePinnedChats(userId: string | null | undefined) {
  const pinned = useSyncExternalStore(
    subscribe,
    () => (userId ? read(userId) : EMPTY),
    () => EMPTY,
  );

  const togglePin = useCallback(
    (id: string) => {
      if (!userId) return;
      const current = read(userId);
      write(userId, current.includes(id) ? current.filter((x) => x !== id) : [id, ...current]);
    },
    [userId],
  );

  const unpin = useCallback(
    (id: string) => {
      if (!userId) return;
      const current = read(userId);
      if (current.includes(id)) write(userId, current.filter((x) => x !== id));
    },
    [userId],
  );

  return { pinned, togglePin, unpin };
}

/** Split chats into pinned (in pin order) and the rest (in their given order). */
export function splitPinned<T extends { id: string }>(items: T[], pinned: string[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const pinnedItems = pinned.map((id) => byId.get(id)).filter((item): item is T => Boolean(item));
  const pinnedSet = new Set(pinned);
  return { pinnedItems, others: items.filter((item) => !pinnedSet.has(item.id)) };
}
