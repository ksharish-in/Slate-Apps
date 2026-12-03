/**
 * Slate AI Login Page (/login).
 * Passwordless Supabase Email OTP authentication with inline Interactive Demo access.
 */

import React, { useState } from 'react';
import { ArrowRight, KeyRound, Loader2, Mail, Play } from 'lucide-react';
import { EmailOtpStep } from '../../components/auth/EmailOtpStep';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { InteractiveDemoPanel } from '../../components/auth/InteractiveDemoPanel';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import {
  ClientApiError,
  setReviewAuthToken,
  setSupabaseAuthToken,
  slateApi,
} from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function LoginPage() {
  const { session, applySession } = useAuth();
  const { navigate, searchParams } = useRouter();

  const nextParam = searchParams.get('next');
  const callbackError = searchParams.get('error');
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
  const [otpStep, setOtpStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [demoInlineOpen, setDemoInlineOpen] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<'email' | 'password' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(
    callbackError ? decodeURIComponent(callbackError) : null,
  );
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const demoAccessEnabled = session?.demoAccessEnabled !== false;
  const disabled =
    submitting ||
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
    setInfoMessage(null);
    setInvalidField(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail) {
      setInvalidField('email');
      setError('Enter your email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setInvalidField('email');
      setError('Enter a valid email address.');
      return;
    }

    // Preview-only Screen Review Mode (only active when Supabase env vars are not configured)
    if (reviewAvailable) {
      if (!password) {
        setInvalidField('password');
        setError('Enter your review password.');
        return;
      }
      if (needsFirstRunClaim) {
        if (password.length < 8) {
          setInvalidField('password');
          setError('Choose a review password of at least 8 characters.');
          return;
        }
        if (password !== confirmPassword) {
          setInvalidField('confirm');
          setError('Passwords do not match. Re-enter your review password to confirm.');
          return;
        }
      }

      setSubmitting(true);
      try {
        const res = needsFirstRunClaim
          ? await slateApi.claimReviewAccess({ email: trimmedEmail, password })
          : await slateApi.loginReviewAccess({ email: trimmedEmail, password });
        setReviewAuthToken(res.token);
        applySession(res.session);
        redirectAfterAuth(res.session);
      } catch (err) {
        setError(
          err instanceof ClientApiError
            ? err.message
            : 'Unable to sign in right now. Please try again.',
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Passwordless Supabase Email OTP flow
    setSubmitting(true);
    try {
      const res = await slateApi.sendEmailOtp({
        email: trimmedEmail,
        intent: 'login',
        next: nextParam ?? undefined,
      });
      setEmail(res.email);
      setInfoMessage(res.message);
      setOtpStep(true);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to send a verification code right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (token: string) => {
    setError(null);
    setInfoMessage(null);
    setSubmitting(true);
    try {
      const nextSession = await slateApi.verifyEmailOtp({
        email: email.trim().toLowerCase(),
        token,
        intent: 'login',
        next: nextParam ?? undefined,
      });
      setSupabaseAuthToken(nextSession.accessToken ?? null);
      applySession(nextSession);
      redirectAfterAuth(nextSession);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'That verification code is invalid or has expired. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    setError(null);
    setInfoMessage(null);
    setResending(true);
    try {
      const res = await slateApi.sendEmailOtp({
        email: email.trim().toLowerCase(),
        intent: 'login',
        next: nextParam ?? undefined,
      });
      setInfoMessage(res.message);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to resend verification code right now. Please wait a moment.',
      );
    } finally {
      setResending(false);
    }
  };

  const handleOpenInlineDemo = () => {
    setError(null);
    setDemoError(null);
    setDemoInlineOpen(true);
  };

  const handleDemoSubmit = async (payload: {
    fullName: string;
    email: string;
    acceptedSampleDataNotice: boolean;
  }) => {
    setDemoError(null);
    setDemoLoading(true);
    try {
      const { token, session: nextSession } = await slateApi.loginDemo({
        fullName: payload.fullName,
        email: payload.email,
        source: 'login_interactive_demo',
        acceptedSampleDataNotice: payload.acceptedSampleDataNotice,
      });
      setReviewAuthToken(token);
      applySession(nextSession);
      navigate('/command-center', { replace: true });
    } catch (err) {
      setDemoError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to launch the interactive demo right now. Please try again.',
      );
      setDemoLoading(false);
    }
  };

  const signupHref = nextParam ? `/signup?next=${encodeURIComponent(nextParam)}` : '/signup';

  const cardTitle = demoInlineOpen
    ? 'Explore Slate AI Demo'
    : needsFirstRunClaim
      ? 'Set up Screen Review access'
      : otpStep
        ? 'Enter verification code'
        : 'Welcome back';

  const cardSubtitle = demoInlineOpen
    ? 'Enter your name and email to open the interactive demo workspace with sample enterprise data.'
    : needsFirstRunClaim
      ? 'Claim one-time reviewer credentials on the server to open all developed Slate AI dashboard screens.'
      : otpStep
        ? 'Verify your one-time email code to sign straight into your Slate AI workspace.'
        : 'Sign in passwordlessly with a one-time verification code sent to your work email.';

  return (
    <FuturisticAuthShell
      mode={otpStep ? 'verify' : 'login'}
      nextParam={nextParam}
      hideModeSwitch={reviewAvailable}
      onModeTabClick={() => {
        if (!demoLoading) {
          setDemoInlineOpen(false);
          setDemoError(null);
          setOtpStep(false);
          setError(null);
          setInfoMessage(null);
        }
      }}
      title={cardTitle}
      subtitle={cardSubtitle}
      footer={
        demoInlineOpen ? undefined : !reviewAvailable ? (
          <p className="flex items-center justify-between gap-4">
            <span>New to Slate AI?</span>
            <AppLink
              href={signupHref}
              className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950 whitespace-nowrap shrink-0"
            >
              Create an account
            </AppLink>
          </p>
        ) : (
          <div className="space-y-2">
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
      {demoInlineOpen ? (
        <InteractiveDemoPanel
          initialEmail={email}
          backLabel="Back to sign in"
          loading={demoLoading}
          error={demoError}
          onBack={() => {
            if (!demoLoading) {
              setDemoInlineOpen(false);
              setDemoError(null);
            }
          }}
          onSubmit={handleDemoSubmit}
        />
      ) : otpStep ? (
        <EmailOtpStep
          email={email}
          submitLabel="Verify & Sign in"
          submittingLabel="Verifying code..."
          backLabel="Change email"
          verifying={submitting}
          resending={resending}
          error={error}
          infoMessage={infoMessage}
          onVerify={handleVerifyOtp}
          onResend={handleResendOtp}
          onBack={() => {
            setOtpStep(false);
            setError(null);
            setInfoMessage(null);
          }}
        />
      ) : (
        <div className="space-y-4">
          {verifiedSuccess && (
            <FeedbackBanner
              surface="light"
              variant="success"
              message="Your email address has been verified. Enter your email below for a one-time sign-in code."
            />
          )}

          {reviewAvailable && (
            <FeedbackBanner
              surface="light"
              variant="info"
              title={needsFirstRunClaim ? 'First-run reviewer setup' : 'Screen Review Mode active'}
              message={
                needsFirstRunClaim
                  ? 'Enter your email and choose your password once to unlock interactive access to Command Center, Ask Slate, AI Agents, Vault, Verify, Flow, and all other modules.'
                  : 'Sign in with your configured reviewer email and password to inspect all developed Slate AI screens.'
              }
            />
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
                aria-invalid={invalidField === 'email'}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (invalidField === 'email') setInvalidField(null);
                }}
                placeholder="name@company.com"
                className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                  invalidField === 'email'
                    ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                    : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
                }`}
              />
              {!reviewAvailable && (
                <p className="text-xs text-slate-500">
                  We&apos;ll email a 6-digit verification code — no password required.
                </p>
              )}
            </div>

            {reviewAvailable && (
              <>
                <div className="space-y-1.5">
                  <label htmlFor="login-password" className="block text-sm font-medium text-slate-800">
                    {needsFirstRunClaim ? 'Create review password' : 'Review password'}
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    autoComplete={needsFirstRunClaim ? 'new-password' : 'current-password'}
                    required
                    aria-invalid={invalidField === 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (invalidField === 'password') setInvalidField(null);
                    }}
                    placeholder={needsFirstRunClaim ? 'Minimum 8 characters' : 'Enter your password'}
                    className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                      invalidField === 'password'
                        ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                        : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
                    }`}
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
                      aria-invalid={invalidField === 'confirm'}
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value);
                        if (invalidField === 'confirm') setInvalidField(null);
                      }}
                      placeholder="Re-enter your password"
                      className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                        invalidField === 'confirm'
                          ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                          : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
                      }`}
                    />
                  </div>
                )}
              </>
            )}

            {error && <FeedbackBanner surface="light" variant="error" message={error} />}

            <button
              type="submit"
              disabled={disabled}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>
                    {needsFirstRunClaim
                      ? 'Securing access...'
                      : reviewAvailable
                        ? 'Signing in...'
                        : 'Sending verification code...'}
                  </span>
                </>
              ) : needsFirstRunClaim ? (
                <>
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  <span>Claim review access &amp; open dashboard</span>
                </>
              ) : reviewAvailable ? (
                <>
                  <span>Sign in</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </>
              ) : (
                <>
                  <Mail className="h-4 w-4" aria-hidden="true" />
                  <span>Send verification code</span>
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
                onClick={handleOpenInlineDemo}
                disabled={submitting || demoLoading}
                className="group flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-[#0C0E12]/[0.03] px-4 text-sm font-medium text-slate-950 transition-colors hover:border-[#86BC25] hover:bg-[#86BC25]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/50 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
              >
                <Play
                  className="h-4 w-4 text-[#4B6E10] transition-transform duration-150 group-hover:translate-x-0.5"
                  aria-hidden="true"
                />
                <span>Try Interactive Demo</span>
              </button>
              <p className="text-center text-xs text-slate-500">
                Enter your name and email for instant sandbox access — no verification required.
              </p>
            </div>
          )}
        </div>
      )}
    </FuturisticAuthShell>
  );
}
