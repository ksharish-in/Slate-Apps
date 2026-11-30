/**
 * Slate AI Registration Page (/signup).
 * Enforces password rules, handles email verification handoff, and supports Google OAuth when enabled.
 */

import React, { useMemo, useState } from 'react';
import { ArrowRight, Check, Loader2, Play } from 'lucide-react';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, setReviewAuthToken, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function SignupPage() {
  const { session, applySession } = useAuth();
  const { navigate, searchParams } = useRouter();
  const nextParam = searchParams.get('next');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checks = useMemo(
    () => [
      { label: 'At least 8 characters', ok: password.length >= 8 },
      { label: 'One uppercase letter', ok: /[A-Z]/.test(password) },
      { label: 'One lowercase letter', ok: /[a-z]/.test(password) },
      { label: 'One number', ok: /[0-9]/.test(password) },
    ],
    [password],
  );

  const passwordValid = checks.every((c) => c.ok);
  const demoAccessEnabled = session?.demoAccessEnabled !== false;
  const disabled =
    submitting || oauthLoading || demoLoading || (session !== null && !session.configured);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (fullName.trim().length < 2) {
      setError('Enter your full name.');
      return;
    }
    if (!email.trim()) {
      setError('Enter a valid work email address.');
      return;
    }
    if (!passwordValid) {
      setError('Please meet all password requirements before continuing.');
      return;
    }

    setSubmitting(true);
    try {
      const result = await slateApi.signup({
        fullName: fullName.trim(),
        email: email.trim(),
        password,
        next: nextParam ?? undefined,
      });

      if (result.requiresEmailVerification || !result.session) {
        navigate(`/verify-email?email=${encodeURIComponent(result.email)}`, { replace: true });
        return;
      }

      applySession(result.session);
      if (nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')) {
        navigate(nextParam, { replace: true });
      } else if (result.session.needsOnboarding) {
        navigate('/onboarding', { replace: true });
      } else {
        navigate('/command-center', { replace: true });
      }
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to create your account right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignup = async () => {
    setError(null);
    setOauthLoading(true);
    try {
      const { url } = await slateApi.startGoogleOAuth(nextParam ?? '/onboarding');
      window.location.assign(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Google sign-up.');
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
      const target =
        nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')
          ? nextParam
          : '/command-center';
      navigate(target, { replace: true });
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to launch the interactive demo right now. Please try again.',
      );
      setDemoLoading(false);
    }
  };

  const loginHref = nextParam ? `/login?next=${encodeURIComponent(nextParam)}` : '/login';

  return (
    <AuthLayout
      title="Create your Slate AI account"
      subtitle="Start with a verified account, then configure your individual or business workspace."
      footer={
        <p className="flex items-center justify-between gap-4">
          <span>Already have an account?</span>
          <AppLink
            href={loginHref}
            className="font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900 whitespace-nowrap shrink-0"
          >
            Sign in
          </AppLink>
        </p>
      }
    >
      <div className="space-y-5">
        {error && <FeedbackBanner variant="error" message={error} />}

        {session?.googleOAuthEnabled && (
          <>
            <button
              type="button"
              onClick={handleGoogleSignup}
              disabled={disabled}
              className="flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
            >
              {oauthLoading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>Continue with Google</span>
            </button>
            <div className="relative flex items-center">
              <div className="flex-grow border-t border-slate-200" />
              <span className="mx-3 text-xs text-slate-400">or register with email</span>
              <div className="flex-grow border-t border-slate-200" />
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="signup-name" className="block text-sm font-medium text-slate-800">
              Full name
            </label>
            <input
              id="signup-name"
              type="text"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Alex Rivera"
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="signup-email" className="block text-sm font-medium text-slate-800">
              Work email
            </label>
            <input
              id="signup-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alex@company.com"
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="signup-password" className="block text-sm font-medium text-slate-800">
              Password
            </label>
            <input
              id="signup-password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Create a strong password"
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1 pt-1.5 text-xs">
              {checks.map((check) => (
                <li
                  key={check.label}
                  className={`flex items-center gap-1.5 ${
                    check.ok ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  <Check
                    className={`h-3.5 w-3.5 shrink-0 ${
                      check.ok ? 'opacity-100' : 'opacity-30'
                    }`}
                    aria-hidden="true"
                  />
                  <span>{check.label}</span>
                </li>
              ))}
            </ul>
          </div>

          <button
            type="submit"
            disabled={disabled}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Creating account...</span>
              </>
            ) : (
              <>
                <span>Create account</span>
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
