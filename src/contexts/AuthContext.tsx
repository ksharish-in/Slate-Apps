/**
 * React Auth & Tenant Context backed strictly by server-verified Supabase Auth sessions.
 * Never stores tokens or auth state in localStorage.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { SessionBootstrap } from '../../server/session-context';
import { setReviewAuthToken, setSupabaseAuthToken, slateApi } from '../lib/api';

interface AuthContextValue {
  session: SessionBootstrap | null;
  loading: boolean;
  error: string | null;
  refreshSession: () => Promise<SessionBootstrap | null>;
  applySession: (next: SessionBootstrap) => void;
  logout: () => Promise<void>;
  hasPermission: (permissionKey: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionBootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshSession = useCallback(async (): Promise<SessionBootstrap | null> => {
    try {
      setError(null);
      const data = await slateApi.getSession();
      setSession(data);
      return data;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to verify session.';
      setError(msg);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const applySession = useCallback((next: SessionBootstrap) => {
    setSession(next);
    setError(null);
    setLoading(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await slateApi.logout();
    } finally {
      setReviewAuthToken(null);
      setSupabaseAuthToken(null);
      const fresh = await slateApi.getSession().catch(() => null);
      if (fresh) {
        setSession(fresh);
      } else {
        setSession((prev) => ({
          authenticated: false,
          configured: prev?.configured ?? true,
          googleOAuthEnabled: prev?.googleOAuthEnabled ?? false,
          needsOnboarding: false,
          theme: prev?.theme ?? 'light',
          user: null,
          organizations: [],
          activeOrganization: null,
          workspaces: [],
          activeWorkspace: null,
          permissions: [],
          reviewAccess: prev?.reviewAccess
            ? { ...prev.reviewAccess, active: false }
            : undefined,
        }));
      }
    }
  }, []);

  const hasPermission = useCallback(
    (permissionKey: string) => Boolean(session?.permissions.includes(permissionKey)),
    [session],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      loading,
      error,
      refreshSession,
      applySession,
      logout,
      hasPermission,
    }),
    [session, loading, error, refreshSession, applySession, logout, hasPermission],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
