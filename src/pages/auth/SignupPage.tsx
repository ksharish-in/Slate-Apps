/**
 * Slate AI Registration Page (/signup).
 * Enforces password rules, handles email verification handoff, and provides inline Interactive Demo access (no popup, no Google OAuth).
 */

import React, { useMemo, useState } from 'react';
import { ArrowRight, Check, Loader2, Play } from 'lucide-react';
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

export function SignupPage() {
  const { session, applySession } = useAuth();
  const { navigate, searchParams } = useRouter();
  const nextParam = searchParams.get('next');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [demoInlineOpen, setDemoInlineOpen] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<'name' | 'email' | 'password' | null>(null);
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
  const disabled = submitting || demoLoading || (session !== null && !session.configured);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInvalidField(null);

    if (fullName.trim().length < 2) {
      setInvalidField('name');
      setError('Enter your full name (at least 2 characters).');
      return;
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setInvalidField('email');
      setError('Enter a valid work email address.');
      return;
    }
    if (!passwordValid) {
      setInvalidField('password');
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

      setSupabaseAuthToken(result.accessToken ?? null);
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

  const handleOpenInlineDemo = () => {
    setError(null);
    setDemoError(null);
    setDemoInlineOpen(true);
  };

  const handleDemoSubmit = async (payload: { fullName: string; email: string }) => {
    setDemoError(null);
    setDemoLoading(true);
    try {
      const { token, session: nextSession } = await slateApi.loginDemo({
        fullName: payload.fullName,
        email: payload.email,
        source: 'signup_interactive_demo',
      });
      setReviewAuthToken(token);
      applySession(nextSession);
      const target =
        nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')
          ? nextParam
          : '/command-center';
      navigate(target, { replace: true });
    } catch (err) {
      setDemoError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to launch the interactive demo right now. Please try again.',
      );
      setDemoLoading(false);
    }
  };

  const loginHref = nextParam ? `/login?next=${encodeURIComponent(nextParam)}` : '/login';

  return (
    <FuturisticAuthShell
      mode="signup"
      nextParam={nextParam}
      onModeTabClick={() => {
        if (!demoLoading) {
          setDemoInlineOpen(false);
          setDemoError(null);
        }
      }}
      title={demoInlineOpen ? 'Explore Slate AI Demo' : 'Create your account'}
      subtitle={
        demoInlineOpen
          ? 'Enter your name and email to open the interactive demo workspace with sample enterprise data.'
          : 'Start with a verified account, then configure your individual or business workspace.'
      }
      footer={
        demoInlineOpen ? undefined : (
          <p className="flex items-center justify-between gap-4">
            <span>Already have an account?</span>
            <AppLink
              href={loginHref}
              className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950 whitespace-nowrap shrink-0"
            >
              Sign in
            </AppLink>
          </p>
        )
      }
    >
      {demoInlineOpen ? (
        <InteractiveDemoPanel
          initialFullName={fullName}
          initialEmail={email}
          backLabel="Back to create account"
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
      ) : (
        <div className="space-y-4">
          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            <div className="space-y-1.5">
              <label htmlFor="signup-name" className="block text-sm font-medium text-slate-800">
                Full name
              </label>
              <input
                id="signup-name"
                type="text"
                autoComplete="name"
                required
                aria-invalid={invalidField === 'name'}
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value);
                  if (invalidField === 'name') setInvalidField(null);
                }}
                placeholder="Alex Rivera"
                className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                  invalidField === 'name'
                    ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                    : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
                }`}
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
                aria-invalid={invalidField === 'email'}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (invalidField === 'email') setInvalidField(null);
                }}
                placeholder="alex@company.com"
                className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                  invalidField === 'email'
                    ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                    : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
                }`}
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
                aria-invalid={invalidField === 'password'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (invalidField === 'password') setInvalidField(null);
                }}
                placeholder="Create a strong password"
                className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                  invalidField === 'password'
                    ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                    : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
                }`}
              />
              <ul className="grid grid-cols-2 gap-x-4 gap-y-1 pt-1 text-xs">
                {checks.map((check) => (
                  <li
                    key={check.label}
                    className={`flex items-center gap-1.5 ${
                      check.ok ? 'text-emerald-700 font-medium' : 'text-slate-500'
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

            {error && <FeedbackBanner surface="light" variant="error" message={error} />}

            <button
              type="submit"
              disabled={disabled}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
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
