import { useSyncExternalStore } from 'react';
import { themeStore, type ResolvedTheme, type ThemePreference } from '../services/theme';

export type { ResolvedTheme, ThemePreference };

export function useTheme() {
  const preference = useSyncExternalStore(
    themeStore.subscribe,
    themeStore.getPreference,
    () => 'system' as ThemePreference,
  );
  const resolved = useSyncExternalStore(
    themeStore.subscribe,
    themeStore.getResolved,
    () => 'light' as ResolvedTheme,
  );

  return {
    preference,
    resolved,
    setTheme: themeStore.setPreference,
  };
}
