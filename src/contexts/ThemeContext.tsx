/**
 * Application Theme Context (Light / Dark / System).
 * Persists user preference directly to Supabase `user_preferences.theme` via authenticated API
 * and respects OS `prefers-color-scheme` when set to `system`.
 * Never uses browser web storage.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ThemePreference } from '../../lib/supabase/types';
import { slateApi } from '../lib/api';
import { useAuth } from './AuthContext';

export type ResolvedTheme = 'light' | 'dark';

interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  saving: boolean;
  setTheme: (next: ThemePreference) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const [preference, setPreference] = useState<ThemePreference>('system');
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const [saving, setSaving] = useState(false);

  // Sync theme preference from server-verified session when it loads or changes
  useEffect(() => {
    if (session?.theme) {
      setPreference(session.theme);
    }
  }, [session?.theme]);

  // Listen for OS theme changes
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? 'dark' : 'light');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: ResolvedTheme = preference === 'system' ? systemTheme : preference;

  // Apply Tailwind v4 `.dark` class on root html element
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', resolvedTheme === 'dark');
    root.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  const setTheme = useCallback(
    async (next: ThemePreference) => {
      setPreference(next);
      if (!session?.authenticated) {
        return;
      }
      setSaving(true);
      try {
        await slateApi.updateThemePreference(next);
      } catch {
        // Keep optimistic UI state; server preference will sync on next update
      } finally {
        setSaving(false);
      }
    },
    [session?.authenticated],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ preference, resolvedTheme, saving, setTheme }),
    [preference, resolvedTheme, saving, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used inside ThemeProvider');
  }
  return ctx;
}
