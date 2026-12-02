/**
 * Slate AI Dedicated Screen Review Login Page (/review-login).
 *
 * Security invariants:
 * - Zero hardcoded passwords or credentials in client or server code.
 * - Verifies credentials exclusively on the server against `process.env.SLATE_REVIEW_PASSWORD`
 *   (configured in Settings -> Secrets) or a one-time atomic first-run scrypt claim.
 * - Issues a short-lived temporary HMAC-SHA256 Bearer session held strictly in JS memory
 *   (never written to localStorage or sessionStorage) and navigates via SPA routing.
 */

import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, KeyRound, Loader2, ShieldCheck } from 'lucide-react';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, setReviewAuthToken, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

function isSafeInternalNext(nextParam: string | null): nextParam is string {
  return Boolean(
    nextParam &&
      nextParam.startsWith('/') &&
      !nextParam.startsWith('//') &&
      !nextParam.includes('\\') &&
      nextParam !== '/review-login',
  );
}

export function ReviewLoginPage() {
  const { session, applySession } = useAuth();
  const { navigate, searchParams } = useRouter();

  const nextParam = searchParams.get('next');
  const reviewAvailable = Boolean(
    session && !session.configured && session.reviewAccess?.available,
  );
  const configuredByEnv = Boolean(session?.reviewAccess?.configuredByEnv);
  const needsFirstRunClaim = Boolean(
    reviewAvailable && !configuredByEnv && !session?.reviewAccess?.claimed,
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const redirectAfterAuth = (nextSession: { needsOnboarding: boolean }) => {
    if (isSafeInternalNext(nextParam)) {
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

    if (!reviewAvailable) {
      setError('Screen Review login is unavailable while live Supabase authentication is active.');
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Enter both your reviewer email address and password.');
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
          email: trimmedEmail,
          password,
        });
        setReviewAuthToken(token);
        applySession(nextSession);
        redirectAfterAuth(nextSession);
        return;
      }

      const { token, session: nextSession } = await slateApi.loginReviewAccess({
        email: trimmedEmail,
        password,
      });
      setReviewAuthToken(token);
      applySession(nextSession);
      redirectAfterAuth(nextSession);
    } catch (err) {
      if (err instanceof ClientApiError) {
        setError(err.message);
      } else {
        setError('Unable to verify review credentials right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FuturisticAuthShell
      mode="login"
      hideModeSwitch
      title={needsFirstRunClaim ? 'Set up Review Access' : 'Screen Review Sign In'}
      subtitle={
        !reviewAvailable
          ? 'Live Supabase authentication is active for this environment.'
          : needsFirstRunClaim
            ? 'Claim your one-time reviewer credentials on the server to launch a temporary session for viewing all Slate AI dashboard screens.'
            : 'Verify your reviewer credentials on the server to start a temporary 4-hour session across all Slate AI modules.'
      }
      footer={
        <div className="flex items-center justify-between gap-4">
          <AppLink
            href="/login"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 hover:text-slate-950 whitespace-nowrap"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Standard sign in</span>
          </AppLink>
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 text-[#4B6E10]" aria-hidden="true" />
            <span>Temporary in-memory session</span>
          </span>
        </div>
      }
    >
      <div className="space-y-4">
        {!reviewAvailable ? (
          <>
            <FeedbackBanner
              surface="light"
              variant="info"
              title="Screen Review Mode disabled"
              message="Supabase authentication is already configured on this server. Sign in through the standard login page to access your workspaces."
            />
            <AppLink
              href="/login"
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
            >
              <span>Go to Standard Sign In</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </AppLink>
          </>
        ) : (
          <>
            <FeedbackBanner
              surface="light"
              variant="info"
              title={
                needsFirstRunClaim
                  ? 'One-time reviewer credential setup'
                  : configuredByEnv
                    ? 'Environment-configured review access'
                    : 'Temporary review session'
              }
              message={
                needsFirstRunClaim
                  ? 'Enter your reviewer email and password once. The server hashes and locks this credential automatically, or you can set SLATE_REVIEW_EMAIL and SLATE_REVIEW_PASSWORD in environment secrets.'
                  : 'Credentials are verified exclusively on the server and issue a temporary 4-hour review session for Command Center, Ask Slate, AI Agents, Vault, Verify, and Flow.'
              }
            />

            {error && <FeedbackBanner surface="light" variant="error" message={error} />}

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <label
                  htmlFor="review-login-email"
                  className="block text-sm font-medium text-slate-800"
                >
                  Reviewer email
                </label>
                <input
                  id="review-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="reviewer@company.com"
                  className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-[#86BC25]/30"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="review-login-password"
                  className="block text-sm font-medium text-slate-800"
                >
                  {needsFirstRunClaim ? 'Create review password' : 'Review password'}
                </label>
                <input
                  id="review-login-password"
                  type="password"
                  autoComplete={needsFirstRunClaim ? 'new-password' : 'current-password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    needsFirstRunClaim ? 'Minimum 8 characters' : 'Enter your review password'
                  }
                  className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-[#86BC25]/30"
                />
              </div>

              {needsFirstRunClaim && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="review-login-confirm-password"
                    className="block text-sm font-medium text-slate-800"
                  >
                    Confirm review password
                  </label>
                  <input
                    id="review-login-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your review password"
                    className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-[#86BC25]/30"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>
                      {needsFirstRunClaim ? 'Securing review session...' : 'Verifying credentials...'}
                    </span>
                  </>
                ) : needsFirstRunClaim ? (
                  <>
                    <KeyRound className="h-4 w-4 text-[#86BC25]" aria-hidden="true" />
                    <span>Claim review access & open dashboard</span>
                  </>
                ) : (
                  <>
                    <span>Start temporary review session</span>
                    <ArrowRight className="h-4 w-4 text-[#86BC25]" aria-hidden="true" />
                  </>
                )}
              </button>
            </form>
          </>
        )}
      </div>
    </FuturisticAuthShell>
  );
}
