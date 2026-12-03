/**
 * Email OTP Verification & Code Entry Page (/verify-email).
 * Allows users to enter their 6-digit email OTP code directly or request a fresh code.
 */

import React, { useState } from 'react';
import { ArrowRight, Loader2, Mail } from 'lucide-react';
import { EmailOtpStep } from '../../components/auth/EmailOtpStep';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, setSupabaseAuthToken, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function VerifyEmailPage() {
  const { applySession } = useAuth();
  const { navigate, searchParams } = useRouter();
  const initialEmail = (searchParams.get('email') ?? '').trim().toLowerCase();

  const [email, setEmail] = useState(initialEmail);
  const [otpSent, setOtpSent] = useState(Boolean(initialEmail));
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [emailInvalid, setEmailInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const handleSendCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);
    setInfoMessage(null);
    setEmailInvalid(false);

    const trimmed = email.trim().toLowerCase();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setEmailInvalid(true);
      setError('Enter the valid email address you registered with.');
      return;
    }

    setSending(true);
    try {
      const res = await slateApi.sendEmailOtp({
        email: trimmed,
        intent: 'signup',
      });
      setEmail(res.email);
      setInfoMessage(res.message);
      setOtpSent(true);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to send verification code right now.',
      );
    } finally {
      setSending(false);
    }
  };

  const handleVerifyOtp = async (token: string) => {
    setError(null);
    setInfoMessage(null);
    setVerifying(true);
    try {
      const nextSession = await slateApi.verifyEmailOtp({
        email: email.trim().toLowerCase(),
        token,
        intent: 'signup',
      });
      setSupabaseAuthToken(nextSession.accessToken ?? null);
      applySession(nextSession);
      if (nextSession.needsOnboarding) {
        navigate('/onboarding', { replace: true });
      } else {
        navigate('/command-center', { replace: true });
      }
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'That verification code is invalid or has expired. Request a fresh code and try again.',
      );
    } finally {
      setVerifying(false);
    }
  };

  return (
    <FuturisticAuthShell
      mode="verify"
      title={otpSent ? 'Verify with email code' : 'Check your email'}
      subtitle={
        otpSent
          ? 'Enter the 6-digit verification code sent to your inbox to activate your Slate AI account.'
          : 'Enter your work email and we will send a one-time 6-digit verification code.'
      }
      footer={
        <p className="flex items-center justify-between gap-4">
          <span>Already verified?</span>
          <AppLink
            href="/login"
            className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950 whitespace-nowrap shrink-0"
          >
            Return to sign in
          </AppLink>
        </p>
      }
    >
      {otpSent ? (
        <EmailOtpStep
          email={email}
          submitLabel="Verify & Continue"
          submittingLabel="Verifying code..."
          backLabel="Change email"
          verifying={verifying}
          resending={sending}
          error={error}
          infoMessage={infoMessage}
          onVerify={handleVerifyOtp}
          onResend={() => handleSendCode()}
          onBack={() => {
            setOtpSent(false);
            setError(null);
            setInfoMessage(null);
          }}
        />
      ) : (
        <form onSubmit={handleSendCode} className="space-y-4" noValidate>
          <div className="space-y-1.5">
            <label htmlFor="verify-email" className="block text-sm font-medium text-slate-800">
              Work email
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
              className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
                emailInvalid
                  ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                  : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
              }`}
            />
          </div>

          {error && <FeedbackBanner surface="light" variant="error" message={error} />}
          {infoMessage && <FeedbackBanner surface="light" variant="success" message={infoMessage} />}

          <button
            type="submit"
            disabled={sending}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            {sending ? (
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
