/**
 * Slate AI Login Page (/login).
 * Uses real Supabase Auth email/password and optional Google OAuth when configured.
 */

import React, { useState } from 'react';
import { ArrowRight, KeyRound, Loader2, Play } from 'lucide-react';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, setReviewAuthToken, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

function GoogleMark() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.94-2.91l-3.88-3c-1.08.72-2.45 1.16-4.06 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.37-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.99-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function LoginPage() {
  const { session, applySession } = useAuth();
  const { navigate, searchParams } = useRouter();

  const nextParam = searchParams.get('next');
  const callbackError = searchParams.get('error');
  const resetSuccess = searchParams.get('reset') === 'success';
  const verifiedSuccess = searchParams.get('verified') === '1';

  const reviewAvailable = Boolean(
    session && !session.configured && session.reviewAccess?.available,
  );
  const needsFirstRunClaim = Boolean(
    reviewAvailable &&
      !session?.reviewAccess?.configuredByEnv &&
      !session?.reviewAccess?.claimed,
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    callbackError ? decodeURIComponent(callbackError) : null,
  );

  const demoAccessEnabled = session?.demoAccessEnabled !== false;
  const disabled =
    submitting ||
    oauthLoading ||
    demoLoading ||
    (session !== null && !session.configured && !reviewAvailable);

  const redirectAfterAuth = (nextSession: { needsOnboarding: boolean }) => {
    if (nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')) {
      navigate(nextParam, { replace: true });
    } else if (nextSession.needsOnboarding) {
      navigate('/onboarding', { replace: true });
    } else {
      navigate('/command-center', { replace: true });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!email.trim() || !password) {
      setError('Enter both your email address and password.');
      return;
    }

    if (needsFirstRunClaim) {
      if (password.length < 8) {
        setError('Choose a review password of at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match. Re-enter your review password to confirm.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (needsFirstRunClaim) {
        const { token, session: nextSession } = await slateApi.claimReviewAccess({
          email: email.trim(),
          password,
        });
        setReviewAuthToken(token);
        applySession(nextSession);
        redirectAfterAuth(nextSession);
        return;
      }

      if (reviewAvailable) {
        const { token, session: nextSession } = await slateApi.loginReviewAccess({
          email: email.trim(),
          password,
        });
        setReviewAuthToken(token);
        applySession(nextSession);
        redirectAfterAuth(nextSession);
        return;
      }

      const nextSession = await slateApi.login({ email: email.trim(), password });
      applySession(nextSession);
      redirectAfterAuth(nextSession);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setOauthLoading(true);
    try {
      const { url } = await slateApi.startGoogleOAuth(nextParam ?? '/command-center');
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Google sign-in.');
      setOauthLoading(false);
    }
  };

  const handleDemoLogin = async () => {
    setError(null);
    setDemoLoading(true);
    try {
      const { token, session: nextSession } = await slateApi.loginDemo();
      setReviewAuthToken(token);
      applySession(nextSession);
      redirectAfterAuth(nextSession);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to launch the interactive demo right now. Please try again.',
      );
      setDemoLoading(false);
    }
  };

  const signupHref = nextParam ? `/signup?next=${encodeURIComponent(nextParam)}` : '/signup';

  return (
    <AuthLayout
      title={needsFirstRunClaim ? 'Set up Screen Review access' : 'Sign in to Slate AI'}
      subtitle={
        needsFirstRunClaim
          ? 'Claim one-time reviewer credentials on the server to open all developed Slate AI dashboard screens.'
          : 'Access your organization workspaces and intelligence command center.'
      }
      footer={
        !reviewAvailable ? (
          <p className="flex items-center justify-between gap-4">
            <span>New to Slate AI?</span>
            <AppLink
              href={signupHref}
              className="font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900 whitespace-nowrap shrink-0"
            >
              Create an account
            </AppLink>
          </p>
        ) : (
          <div className="space-y-2.5">
            <AppLink
              href={nextParam ? `/review-login?next=${encodeURIComponent(nextParam)}` : '/review-login'}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900"
            >
              <span>Open dedicated /review-login screen</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </AppLink>
            <p className="text-xs leading-relaxed text-slate-500">
              Preview Screen Review Mode · Credentials are verified exclusively on the server and
              issue a temporary 4-hour in-memory session.
            </p>
          </div>
        )
      }
    >
      <div className="space-y-5">
        {resetSuccess && (
          <FeedbackBanner
            variant="success"
            message="Your password has been updated. Sign in with your new credentials."
          />
        )}

        {verifiedSuccess && (
          <FeedbackBanner
            variant="success"
            message="Your email address has been verified. Sign in to access your Slate AI workspace."
          />
        )}

        {reviewAvailable && (
          <FeedbackBanner
            variant="info"
            title={
              needsFirstRunClaim
                ? 'First-run reviewer setup'
                : 'Screen Review Mode active'
            }
            message={
              needsFirstRunClaim
                ? 'Enter your email and choose your password once to unlock interactive access to Command Center, Ask Slate, AI Agents, Vault, Verify, Flow, and all other modules.'
                : 'Sign in with your configured reviewer email and password to inspect all developed Slate AI screens.'
            }
          />
        )}

        {error && <FeedbackBanner variant="error" message={error} />}

        {session?.googleOAuthEnabled && (
          <>
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={disabled}
              className="flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              {oauthLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <GoogleMark />
              )}
              <span>Continue with Google</span>
            </button>

            <div className="relative flex items-center">
              <div className="flex-grow border-t border-slate-200" />
              <span className="mx-3 text-xs text-slate-400">or continue with email</span>
              <div className="flex-grow border-t border-slate-200" />
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="block text-sm font-medium text-slate-800">
              {reviewAvailable ? 'Reviewer email' : 'Work email'}
            </label>
            <input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="login-password" className="block text-sm font-medium text-slate-800">
                {needsFirstRunClaim ? 'Create review password' : 'Password'}
              </label>
              {!reviewAvailable && (
                <AppLink
                  href="/forgot-password"
                  className="text-xs font-medium text-slate-600 hover:text-slate-900 underline-offset-4 hover:underline whitespace-nowrap shrink-0"
                >
                  Forgot password?
                </AppLink>
              )}
            </div>
            <input
              id="login-password"
              type="password"
              autoComplete={needsFirstRunClaim ? 'new-password' : 'current-password'}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                needsFirstRunClaim
                  ? 'Minimum 8 characters'
                  : 'Enter your password'
              }
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          {needsFirstRunClaim && (
            <div className="space-y-1.5">
              <label
                htmlFor="login-confirm-password"
                className="block text-sm font-medium text-slate-800"
              >
                Confirm review password
              </label>
              <input
                id="login-confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={disabled}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{needsFirstRunClaim ? 'Securing access...' : 'Signing in...'}</span>
              </>
            ) : needsFirstRunClaim ? (
              <>
                <KeyRound className="h-4 w-4" aria-hidden="true" />
                <span>Claim review access & open dashboard</span>
              </>
            ) : (
              <>
                <span>Sign in</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </>
            )}
          </button>
        </form>

        {demoAccessEnabled && (
          <div className="space-y-2.5 pt-1">
            <div className="relative flex items-center">
              <div className="flex-grow border-t border-slate-200" />
              <span className="mx-3 text-xs text-slate-400">or explore instantly</span>
              <div className="flex-grow border-t border-slate-200" />
            </div>
            <button
              type="button"
              onClick={handleDemoLogin}
              disabled={submitting || oauthLoading || demoLoading}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-4 text-sm font-medium text-slate-900 transition-colors hover:border-[#86BC25] hover:bg-[#86BC25]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              {demoLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-[#4B6E10]" aria-hidden="true" />
                  <span>Launching demo workspace...</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 text-[#4B6E10]" aria-hidden="true" />
                  <span>Try Interactive Demo</span>
                </>
              )}
            </button>
            <p className="text-center text-xs text-slate-500">
              Isolated sandbox with sample enterprise data — no account required.
            </p>
          </div>
        )}
      </div>
    </AuthLayout>
  );
}

