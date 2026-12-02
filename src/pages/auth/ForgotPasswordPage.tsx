/**
 * Forgot Password Page (/forgot-password).
 */

import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, slateApi } from '../../lib/api';
import { AppLink } from '../../lib/router';

export function ForgotPasswordPage() {
  const { session } = useAuth();
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setEmailInvalid(false);

    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setEmailInvalid(true);
      setError('Enter a valid account email address.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await slateApi.forgotPassword(email.trim());
      setSuccess(res.message);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to process password reset request.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FuturisticAuthShell
      mode="password"
      title="Reset your password"
      subtitle="Enter your work email and we will send a secure link to choose a new password."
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
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="forgot-email" className="block text-sm font-medium text-slate-800">
              Work email
            </label>
            <input
              id="forgot-email"
              type="email"
              autoComplete="email"
              required
              aria-invalid={emailInvalid}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailInvalid) setEmailInvalid(false);
              }}
              placeholder="name@company.com"
              className={`h-11 w-full rounded-lg border bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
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
            disabled={submitting || (session !== null && !session.configured)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            <span>Send reset link</span>
          </button>
        </form>
      </div>
    </FuturisticAuthShell>
  );
}
