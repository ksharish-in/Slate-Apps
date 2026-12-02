/**
 * Reset Password Page (/reset-password).
 * Reached after Supabase Auth recovery callback establishes a verified server session.
 */

import React, { useMemo, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function ResetPasswordPage() {
  const { session, refreshSession } = useAuth();
  const { navigate } = useRouter();

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [invalidField, setInvalidField] = useState<'password' | 'confirm' | null>(null);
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInvalidField(null);

    if (!passwordValid) {
      setInvalidField('password');
      setError('Meet all password requirements before saving.');
      return;
    }
    if (password !== confirm) {
      setInvalidField('confirm');
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await slateApi.resetPassword(password);
      const updated = await refreshSession();
      if (updated?.authenticated) {
        navigate(updated.needsOnboarding ? '/onboarding' : '/command-center', { replace: true });
      } else {
        navigate('/login?reset=success', { replace: true });
      }
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to update password. Request a fresh reset link if this session expired.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FuturisticAuthShell
      mode="password"
      title="Set a new password"
      subtitle="Choose a strong password for your Slate AI account."
      footer={
        <AppLink
          href="/login"
          className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950"
        >
          Back to sign in
        </AppLink>
      }
    >
      <div className="space-y-4">
        {session && session.configured && !session.authenticated && (
          <FeedbackBanner
            surface="light"
            variant="warning"
            title="Recovery session required"
            message="Open the password reset link sent to your email to verify your recovery session before setting a new password."
            action={
              <AppLink
                href="/forgot-password"
                className="text-xs font-medium text-amber-950 underline underline-offset-4"
              >
                Request a new reset link
              </AppLink>
            }
          />
        )}

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="reset-password" className="block text-sm font-medium text-slate-800">
              New password
            </label>
            <input
              id="reset-password"
              type="password"
              autoComplete="new-password"
              required
              aria-invalid={invalidField === 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (invalidField === 'password') setInvalidField(null);
              }}
              placeholder="Enter new password"
              className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                invalidField === 'password'
                  ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                  : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
              }`}
            />
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1 pt-1.5 text-xs">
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

          <div className="space-y-1.5">
            <label htmlFor="reset-confirm" className="block text-sm font-medium text-slate-800">
              Confirm new password
            </label>
            <input
              id="reset-confirm"
              type="password"
              autoComplete="new-password"
              required
              aria-invalid={invalidField === 'confirm'}
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
                if (invalidField === 'confirm') setInvalidField(null);
              }}
              placeholder="Re-enter new password"
              className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                invalidField === 'confirm'
                  ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                  : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
              }`}
            />
          </div>

          {error && <FeedbackBanner surface="light" variant="error" message={error} />}

          <button
            type="submit"
            disabled={submitting || !session?.authenticated}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Update password</span>
          </button>
        </form>
      </div>
    </FuturisticAuthShell>
  );
}
