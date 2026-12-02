/**
 * Email Verification Handoff & Resend Page (/verify-email).
 */

import React, { useState } from 'react';
import { Loader2, MailCheck } from 'lucide-react';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { ClientApiError, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function VerifyEmailPage() {
  const { searchParams } = useRouter();
  const initialEmail = searchParams.get('email') ?? '';

  const [email, setEmail] = useState(initialEmail);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!email.trim()) {
      setError('Enter the email address you registered with.');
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
    <AuthLayout
      title="Check your email"
      subtitle="Confirm your email address to activate your Slate AI account and continue to workspace setup."
      footer={
        <AppLink
          href="/login"
          className="font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900"
        >
          Return to sign in
        </AppLink>
      }
    >
      <div className="space-y-5">
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-700">
          <div className="flex items-start gap-3">
            <MailCheck className="mt-0.5 h-5 w-5 shrink-0 text-slate-900" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-medium text-slate-900">Verification link sent</p>
              <p className="text-slate-600">
                {initialEmail ? (
                  <>
                    We sent a confirmation link to{' '}
                    <span className="font-mono text-xs text-slate-900">{initialEmail}</span>. Open
                    the link in your inbox to verify your account automatically.
                  </>
                ) : (
                  'Open the confirmation link sent to your email address to verify your account.'
                )}
              </p>
            </div>
          </div>
        </div>

        {error && <FeedbackBanner surface="light" variant="error" message={error} />}
        {success && <FeedbackBanner surface="light" variant="success" message={success} />}

        <form onSubmit={handleResend} className="space-y-3" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="verify-email" className="block text-sm font-medium text-slate-800">
              Need another link?
            </label>
            <input
              id="verify-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <button
            type="submit"
            disabled={sending}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:opacity-50 whitespace-nowrap"
          >
            {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Resend verification email</span>
          </button>
        </form>
      </div>
    </AuthLayout>
  );
}
