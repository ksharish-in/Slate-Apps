/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect } from 'react';
import { Loader2 } from 'lucide-react';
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

function AppRoutes() {
  const { session, loading } = useAuth();
  const { pathname, search, navigate } = useRouter();

  const normalizedPath =
    pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname || '/';

  useRouteSeo(normalizedPath);

  const isCallbackRoute =
    normalizedPath === '/auth/callback' ||
    normalizedPath === '/auth/confirm' ||
    normalizedPath === '/auth/verify' ||
    normalizedPath === '/verify' ||
    (normalizedPath === '/' && hasSupabaseAuthHash());

  const isAuthGuestRoute =
    normalizedPath === '/login' ||
    normalizedPath === '/signin' ||
    normalizedPath === '/sign-in' ||
    normalizedPath === '/signup' ||
    normalizedPath === '/register' ||
    normalizedPath === '/sign-up' ||
    normalizedPath === '/review-login';
  const isProtectedRoute =
    normalizedPath === '/onboarding' || normalizedPath.startsWith('/command-center');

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
      const next = encodeURIComponent(`${normalizedPath}${search}`);
      const authTarget = session.reviewAccess?.available ? '/review-login' : '/login';
      navigate(`${authTarget}?next=${next}`, { replace: true });
      return;
    }

    // Force onboarding when authenticated user has no organizations yet
    if (
      normalizedPath.startsWith('/command-center') &&
      session.authenticated &&
      session.needsOnboarding
    ) {
      navigate('/onboarding', { replace: true });
      return;
    }

    // Redirect already-authenticated users away from login/signup/register/review-login
    if (isAuthGuestRoute && session.authenticated) {
      navigate(session.needsOnboarding ? '/onboarding' : '/command-center', {
        replace: true,
      });
    }
  }, [loading, session, normalizedPath, search, isCallbackRoute, isProtectedRoute, isAuthGuestRoute, navigate]);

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
    case '/command-center':
      return session?.authenticated && !session.needsOnboarding ? (
        <CommandCenterPage />
      ) : (
        <FullScreenLoading />
      );
    default:
      if (normalizedPath.startsWith('/command-center')) {
        return session?.authenticated && !session.needsOnboarding ? (
          <CommandCenterPage />
        ) : (
          <FullScreenLoading />
        );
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
