/**
 * Email Verification Handoff & Resend Page (/verify-email).
 */

import React, { useState } from 'react';
import { Loader2, MailCheck, RefreshCw } from 'lucide-react';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { ClientApiError, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function VerifyEmailPage() {
  const { searchParams } = useRouter();
  const initialEmail = searchParams.get('email') ?? '';

  const [email, setEmail] = useState(initialEmail);
  const [sending, setSending] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setEmailInvalid(false);

    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailInvalid(true);
      setError('Enter the valid email address you registered with.');
      return;
    }

    setSending(true);
    try {
      const res = await slateApi.resendVerification(email.trim());
      setSuccess(res.message);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to resend verification email right now.',
      );
    } finally {
      setSending(false);
    }
  };

  return (
    <FuturisticAuthShell
      mode="verify"
      title="Check your email"
      subtitle="Confirm your email address to activate your Slate AI account and continue to workspace setup."
      footer={
        <p className="flex items-center justify-between gap-4">
          <span>Already verified your email?</span>
          <AppLink
            href="/login"
            className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950 whitespace-nowrap shrink-0"
          >
            Return to sign in
          </AppLink>
        </p>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-4 text-sm text-slate-700">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#0C0E12] text-[#A4D847]">
              <MailCheck className="h-4.5 w-4.5" aria-hidden="true" />
            </div>
            <div className="min-w-0 space-y-1">
              <p className="font-semibold text-slate-950">Verification link sent</p>
              <p className="text-xs leading-relaxed text-slate-600 sm:text-sm">
                {initialEmail ? (
                  <>
                    We sent a confirmation link to{' '}
                    <span className="break-all font-mono text-xs font-medium text-slate-950">
                      {initialEmail}
                    </span>
                    . Open the link in your inbox to verify your account automatically.
                  </>
                ) : (
                  'Open the confirmation link sent to your email address to verify your account.'
                )}
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleResend} className="space-y-3.5" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="verify-email" className="block text-sm font-medium text-slate-800">
              Need another link?
            </label>
            <input
              id="verify-email"
              type="email"
              autoComplete="email"
              aria-invalid={emailInvalid}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailInvalid) setEmailInvalid(false);
              }}
              placeholder="name@company.com"
              className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                emailInvalid
                  ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                  : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
              }`}
            />
          </div>

          {error && <FeedbackBanner surface="light" variant="error" message={error} />}
          {success && <FeedbackBanner surface="light" variant="success" message={success} />}

          <button
            type="submit"
            disabled={sending}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {sending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Sending verification email...</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Resend verification email</span>
              </>
            )}
          </button>
        </form>
      </div>
    </FuturisticAuthShell>
  );
}
