import { useCallback, useMemo, useSyncExternalStore } from 'react';

// Chat names, unread marks and sections, kept in this browser only (per user),
// the same way as pinned chats. No backend change is needed.

export interface ChatSection {
  id: string;
  name: string;
}

export interface ChatOrganizerData {
  /** Chats marked as unread by the user. */
  unread: string[];
  /** New names given to chats: chat id -> name. */
  titles: Record<string, string>;
  sections: ChatSection[];
  /** Chat id -> section id. */
  sectionOf: Record<string, string>;
}

export const CHAT_NAME_MAX = 80;
export const SECTION_NAME_MAX = 40;

const PREFIX = 'aether.chatOrganizer.';
const EMPTY: ChatOrganizerData = { unread: [], titles: {}, sections: [], sectionOf: {} };
const listeners = new Set<() => void>();
const cache = new Map<string, ChatOrganizerData>();

function textMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

function read(userId: string): ChatOrganizerData {
  const cached = cache.get(userId);
  if (cached) return cached;
  let data = EMPTY;
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFIX + userId) ?? 'null') as Record<string, unknown> | null;
    if (saved && typeof saved === 'object') {
      data = {
        unread: Array.isArray(saved.unread) ? saved.unread.filter((id): id is string => typeof id === 'string') : [],
        titles: textMap(saved.titles),
        sections: Array.isArray(saved.sections)
          ? saved.sections.filter(
              (s): s is ChatSection => typeof s?.id === 'string' && typeof s?.name === 'string',
            )
          : [],
        sectionOf: textMap(saved.sectionOf),
      };
    }
  } catch {
    data = EMPTY;
  }
  cache.set(userId, data);
  return data;
}

function write(userId: string, data: ChatOrganizerData) {
  cache.set(userId, data);
  try {
    window.localStorage.setItem(PREFIX + userId, JSON.stringify(data));
  } catch {
    // Storage can be blocked; changes then last for this visit only.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Keep other tabs in step (key is null when all storage is cleared).
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) {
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

function without(map: Record<string, string>, id: string) {
  const next = { ...map };
  delete next[id];
  return next;
}

export function useChatOrganizer(userId: string | null | undefined) {
  const data = useSyncExternalStore(
    subscribe,
    () => (userId ? read(userId) : EMPTY),
    () => EMPTY,
  );

  const change = useCallback(
    (update: (current: ChatOrganizerData) => ChatOrganizerData) => {
      if (!userId) return;
      const current = read(userId);
      const next = update(current);
      if (next !== current) write(userId, next);
    },
    [userId],
  );

  const actions = useMemo(
    () => ({
      setUnread: (id: string, unread: boolean) =>
        change((d) => {
          if (d.unread.includes(id) === unread) return d;
          return { ...d, unread: unread ? [...d.unread, id] : d.unread.filter((x) => x !== id) };
        }),
      renameChat: (id: string, name: string) =>
        change((d) => {
          const clean = name.trim().slice(0, CHAT_NAME_MAX);
          return clean ? { ...d, titles: { ...d.titles, [id]: clean } } : d;
        }),
      /** Put a chat in a section; null takes it out. */
      moveToSection: (id: string, sectionId: string | null) =>
        change((d) => ({
          ...d,
          sectionOf: sectionId ? { ...d.sectionOf, [id]: sectionId } : without(d.sectionOf, id),
        })),
      /** Make a section and put this chat in it. A name already in use reuses that section. */
      addSection: (name: string, chatId: string) =>
        change((d) => {
          const clean = name.trim().slice(0, SECTION_NAME_MAX);
          if (!clean) return d;
          const same = d.sections.find((s) => s.name.toLowerCase() === clean.toLowerCase());
          const section = same ?? {
            id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
            name: clean,
          };
          return {
            ...d,
            sections: same ? d.sections : [...d.sections, section],
            sectionOf: { ...d.sectionOf, [chatId]: section.id },
          };
        }),
      renameSection: (sectionId: string, name: string) =>
        change((d) => {
          const clean = name.trim().slice(0, SECTION_NAME_MAX);
          if (!clean) return d;
          return { ...d, sections: d.sections.map((s) => (s.id === sectionId ? { ...s, name: clean } : s)) };
        }),
      /** Remove a section only; its chats go back to the normal list. */
      removeSection: (sectionId: string) =>
        change((d) => ({
          ...d,
          sections: d.sections.filter((s) => s.id !== sectionId),
          sectionOf: Object.fromEntries(Object.entries(d.sectionOf).filter(([, s]) => s !== sectionId)),
        })),
      /** Drop everything saved about a deleted chat. */
      forgetChat: (id: string) =>
        change((d) => ({
          ...d,
          unread: d.unread.filter((x) => x !== id),
          titles: without(d.titles, id),
          sectionOf: without(d.sectionOf, id),
        })),
    }),
    [change],
  );

  return { ...data, ...actions };
}

/** Split chats into the user's sections and the ones in no section. */
export function splitSections<T extends { id: string }>(
  items: T[],
  sections: ChatSection[],
  sectionOf: Record<string, string>,
) {
  const known = new Set(sections.map((s) => s.id));
  return {
    groups: sections.map((section) => ({ section, items: items.filter((i) => sectionOf[i.id] === section.id) })),
    rest: items.filter((i) => !known.has(sectionOf[i.id])),
  };
}
