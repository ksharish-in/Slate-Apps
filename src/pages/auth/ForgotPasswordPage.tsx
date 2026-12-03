/**
 * Passwordless Email OTP Access Page (/forgot-password).
 * Replaces password recovery with instant one-time email OTP verification.
 */

import React, { useState } from 'react';
import { ArrowRight, Loader2, Mail } from 'lucide-react';
import { EmailOtpStep } from '../../components/auth/EmailOtpStep';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, setSupabaseAuthToken, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function ForgotPasswordPage() {
  const { session, applySession } = useAuth();
  const { navigate } = useRouter();

  const [email, setEmail] = useState('');
  const [otpStep, setOtpStep] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const handleSendOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);
    setInfoMessage(null);
    setEmailInvalid(false);

    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailInvalid(true);
      setError('Enter a valid account email address.');
      return;
    }

    if (otpStep) {
      setResending(true);
    } else {
      setSubmitting(true);
    }
    try {
      const res = await slateApi.sendEmailOtp({
        email: trimmed,
        intent: 'login',
      });
      setEmail(res.email);
      setInfoMessage(res.message);
      setOtpStep(true);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to send a verification code right now.',
      );
    } finally {
      setSubmitting(false);
      setResending(false);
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
      });
      setSupabaseAuthToken(nextSession.accessToken ?? null);
      applySession(nextSession);
      navigate(nextSession.needsOnboarding ? '/onboarding' : '/command-center', { replace: true });
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'That verification code is invalid or has expired. Request a new code and try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FuturisticAuthShell
      mode={otpStep ? 'verify' : 'password'}
      title={otpStep ? 'Enter verification code' : 'Sign in with Email OTP'}
      subtitle={
        otpStep
          ? 'Verify your one-time code to access your Slate AI account without a password.'
          : 'No password needed — enter your work email and we will send a 6-digit verification code to sign you in.'
      }
      footer={
        <AppLink
          href="/login"
          className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950"
        >
          Back to sign in
        </AppLink>
      }
    >
      {otpStep ? (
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
          onResend={() => handleSendOtp()}
          onBack={() => {
            setOtpStep(false);
            setError(null);
            setInfoMessage(null);
          }}
        />
      ) : (
        <form onSubmit={handleSendOtp} className="space-y-4" noValidate>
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
              className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 ${
                emailInvalid
                  ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                  : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
              }`}
            />
          </div>

          {error && <FeedbackBanner surface="light" variant="error" message={error} />}

          <button
            type="submit"
            disabled={submitting || (session !== null && !session.configured)}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Sending verification code...</span>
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
      )}
    </FuturisticAuthShell>
  );
}
