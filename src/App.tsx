/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { resolveCommandCenterPathAlias } from '../lib/supabase/navigation';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { RouterProvider, useRouter } from './lib/router';
import { useRouteSeo } from './lib/seo';
import { SlateBrandIcon, SlateWordmark } from './components/auth/AuthLayout';
import { AuthCallbackPage } from './pages/auth/AuthCallbackPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { InviteAcceptPage } from './pages/auth/InviteAcceptPage';
import { LoginPage } from './pages/auth/LoginPage';
import { ResetPasswordPage } from './pages/auth/ResetPasswordPage';
import { ReviewLoginPage } from './pages/auth/ReviewLoginPage';
import { SignupPage } from './pages/auth/SignupPage';
import { VerifyEmailPage } from './pages/auth/VerifyEmailPage';
import { CommandCenterPage } from './pages/command-center/CommandCenterPage';
import { OnboardingPage } from './pages/onboarding/OnboardingPage';

function FullScreenLoading() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F6F7F8] text-zinc-600 dark:bg-[#0B0D10] dark:text-zinc-400">
      <div className="flex flex-col items-center gap-4">
        <div className="flex items-center gap-3">
          <SlateBrandIcon size={44} className="rounded-xl shadow-sm" />
          <SlateWordmark size="lg" />
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
          <span>Verifying session...</span>
        </div>
      </div>
    </div>
  );
}

function hasSupabaseAuthHash(): boolean {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash || '';
  return (
    hash.includes('access_token=') ||
    hash.includes('token_hash=') ||
    hash.includes('error_description=') ||
    (hash.includes('type=') && hash.includes('refresh_token='))
  );
}

function hasAuthCallbackParams(search: string): boolean {
  const params = new URLSearchParams(search);
  return Boolean(
    params.get('code') ||
      params.get('token_hash') ||
      params.get('error') ||
      params.get('error_description'),
  );
}

function AppRoutes() {
  const { session, loading } = useAuth();
  const { pathname, search, navigate } = useRouter();

  const collapsedPath = (pathname || '/').replace(/\/{2,}/g, '/');
  const normalizedPath =
    collapsedPath.length > 1 ? collapsedPath.replace(/\/+$/, '') : collapsedPath || '/';

  const isCallbackRoute =
    normalizedPath === '/auth/callback' ||
    normalizedPath === '/auth/confirm' ||
    normalizedPath === '/auth/verify' ||
    (normalizedPath === '/verify' && (hasAuthCallbackParams(search) || hasSupabaseAuthHash())) ||
    (normalizedPath === '/' && hasSupabaseAuthHash());

  const resolvedDashboardPath = isCallbackRoute
    ? null
    : resolveCommandCenterPathAlias(normalizedPath);

  useRouteSeo(resolvedDashboardPath ?? normalizedPath);

  const isAuthGuestRoute =
    normalizedPath === '/login' ||
    normalizedPath === '/signin' ||
    normalizedPath === '/sign-in' ||
    normalizedPath === '/signup' ||
    normalizedPath === '/register' ||
    normalizedPath === '/sign-up' ||
    normalizedPath === '/review-login';
  const isProtectedRoute =
    normalizedPath === '/onboarding' || resolvedDashboardPath !== null;

  useEffect(() => {
    if (loading || !session || isCallbackRoute) return;

    // Root route redirects based on verified session state
    if (normalizedPath === '/') {
      if (!session.authenticated) {
        navigate(session.reviewAccess?.available ? '/review-login' : '/login', { replace: true });
      } else if (session.needsOnboarding) {
        navigate('/onboarding', { replace: true });
      } else {
        navigate('/command-center', { replace: true });
      }
      return;
    }

    // Protected route guard
    if (isProtectedRoute && !session.authenticated) {
      const targetPath = resolvedDashboardPath ?? normalizedPath;
      const next = encodeURIComponent(`${targetPath}${search}`);
      const authTarget = session.reviewAccess?.available ? '/review-login' : '/login';
      navigate(`${authTarget}?next=${next}`, { replace: true });
      return;
    }

    // Force onboarding when authenticated user has no organizations yet
    if (resolvedDashboardPath !== null && session.authenticated && session.needsOnboarding) {
      navigate('/onboarding', { replace: true });
      return;
    }

    // Canonicalize shorthand or alias dashboard URLs (e.g. /vault -> /command-center/vault)
    if (
      resolvedDashboardPath !== null &&
      resolvedDashboardPath !== normalizedPath &&
      session.authenticated &&
      !session.needsOnboarding
    ) {
      navigate(`${resolvedDashboardPath}${search}`, { replace: true });
      return;
    }

    // Redirect already-authenticated users away from login/signup/register/review-login
    if (isAuthGuestRoute && session.authenticated) {
      if (session.needsOnboarding) {
        navigate('/onboarding', { replace: true });
      } else {
        const nextParam = new URLSearchParams(search).get('next');
        const safeNext =
          nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')
            ? resolveCommandCenterPathAlias(nextParam.split('?')[0]) ?? nextParam
            : '/command-center';
        navigate(safeNext, { replace: true });
      }
    }
  }, [
    loading,
    session,
    normalizedPath,
    resolvedDashboardPath,
    search,
    isCallbackRoute,
    isProtectedRoute,
    isAuthGuestRoute,
    navigate,
  ]);

  if (isCallbackRoute) {
    return <AuthCallbackPage />;
  }

  if (loading) {
    return <FullScreenLoading />;
  }

  // Dynamic invitation route: /invite/:token
  const inviteMatch = normalizedPath.match(/^\/invite\/([^/]+)$/);
  if (inviteMatch?.[1]) {
    return <InviteAcceptPage token={decodeURIComponent(inviteMatch[1])} />;
  }

  if (resolvedDashboardPath !== null) {
    return session?.authenticated && !session.needsOnboarding ? (
      <CommandCenterPage />
    ) : (
      <FullScreenLoading />
    );
  }

  switch (normalizedPath) {
    case '/login':
    case '/signin':
    case '/sign-in':
      return <LoginPage />;
    case '/review-login':
      return <ReviewLoginPage />;
    case '/signup':
    case '/register':
    case '/sign-up':
      return <SignupPage />;
    case '/verify-email':
    case '/auth/verify-email':
      return <VerifyEmailPage />;
    case '/forgot-password':
    case '/auth/forgot-password':
      return <ForgotPasswordPage />;
    case '/reset-password':
    case '/auth/reset-password':
      return <ResetPasswordPage />;
    case '/onboarding':
      return session?.authenticated ? <OnboardingPage /> : <FullScreenLoading />;
    default:
      if (session?.authenticated) {
        return session.needsOnboarding ? <OnboardingPage /> : <CommandCenterPage />;
      }
      return <LoginPage />;
  }
}

export default function App() {
  return (
    <RouterProvider>
      <AuthProvider>
        <ThemeProvider>
          <AppRoutes />
        </ThemeProvider>
      </AuthProvider>
    </RouterProvider>
  );
}
