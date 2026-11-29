// Global appearance preference store: 'light' | 'dark' | 'system'.
// Persists the explicit choice (keeping 'system' as 'system') and tracks live OS changes.

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'aether.theme';

function isPreference(value: string | null): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readStoredPreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return isPreference(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
}

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemPrefersDark() ? 'dark' : 'light';
}

function applyToDocument(resolved: ResolvedTheme) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

let preference: ThemePreference = readStoredPreference();
let resolved: ResolvedTheme = resolveTheme(preference);
applyToDocument(resolved);

const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

function syncResolved() {
  const next = resolveTheme(preference);
  resolved = next;
  applyToDocument(next);
  notify();
}

if (typeof window !== 'undefined') {
  if (typeof window.matchMedia === 'function') {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = () => {
      if (preference === 'system') syncResolved();
    };
    mql.addEventListener?.('change', onSystemChange);
  }

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY) return;
    preference = isPreference(event.newValue) ? event.newValue : 'system';
    syncResolved();
  });
}

export const themeStore = {
  getPreference(): ThemePreference {
    return preference;
  },

  getResolved(): ResolvedTheme {
    return resolved;
  },

  setPreference(next: ThemePreference) {
    preference = next;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* private mode */
    }
    syncResolved();
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
