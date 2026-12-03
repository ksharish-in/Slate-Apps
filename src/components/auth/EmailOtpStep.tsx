/**
 * Shared Email OTP Verification Step for Slate AI authentication screens.
 * Uses numeric one-time-code input (6-8 digits) with paste normalization and 60s resend cooldown.
 */

import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Loader2, MailCheck, RefreshCw } from 'lucide-react';
import { FeedbackBanner } from '../ui/FeedbackBanner';

interface EmailOtpStepProps {
  email: string;
  submitLabel: string;
  submittingLabel?: string;
  backLabel?: string;
  verifying: boolean;
  resending: boolean;
  error: string | null;
  infoMessage?: string | null;
  onVerify: (code: string) => void | Promise<void>;
  onResend: () => void | Promise<void>;
  onBack: () => void;
}

export function EmailOtpStep({
  email,
  submitLabel,
  submittingLabel = 'Verifying code...',
  backLabel = 'Use a different email',
  verifying,
  resending,
  error,
  infoMessage,
  onVerify,
  onResend,
  onBack,
}: EmailOtpStepProps) {
  const [code, setCode] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(60);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const handleCodeChange = (raw: string) => {
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 8);
    setCode(digitsOnly);
    if (localError) setLocalError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = code.replace(/\D/g, '');
    if (cleaned.length < 6) {
      setLocalError('Enter the verification code sent to your email.');
      return;
    }
    setLocalError(null);
    void onVerify(cleaned);
  };

  const handleResendClick = async () => {
    if (cooldown > 0 || resending || verifying) return;
    setLocalError(null);
    await onResend();
    setCooldown(60);
  };

  const displayError = localError ?? error;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200/90 bg-slate-50/80 p-3.5 text-sm text-slate-700">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#0C0E12] text-[#A4D847]">
            <MailCheck className="h-4.5 w-4.5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-slate-950">Verification code sent</p>
            <p className="text-xs leading-relaxed text-slate-600">
              Enter the one-time code sent to{' '}
              <span className="break-all font-mono font-medium text-slate-950">{email}</span>.
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="email-otp-code" className="block text-sm font-medium text-slate-800">
              Verification code
            </label>
            <button
              type="button"
              onClick={onBack}
              disabled={verifying}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 underline-offset-4 hover:text-slate-950 hover:underline disabled:opacity-50"
            >
              <ArrowLeft className="h-3 w-3" aria-hidden="true" />
              <span>{backLabel}</span>
            </button>
          </div>

          <input
            ref={inputRef}
            id="email-otp-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={8}
            required
            aria-invalid={Boolean(displayError)}
            value={code}
            onChange={(e) => handleCodeChange(e.target.value)}
            placeholder="Enter code"
            className={`h-12 w-full rounded-lg border bg-white px-4 text-center font-mono text-lg font-semibold tracking-[0.28em] text-slate-950 placeholder:font-sans placeholder:text-sm placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 ${
              displayError
                ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
            }`}
          />
          <p className="text-xs text-slate-500">
            Check your inbox or spam folder and enter the verification code from Slate AI.
          </p>
        </div>

        {infoMessage && !displayError && (
          <FeedbackBanner surface="light" variant="success" message={infoMessage} />
        )}
        {displayError && <FeedbackBanner surface="light" variant="error" message={displayError} />}

        <button
          type="submit"
          disabled={verifying || code.length < 6}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
        >
          {verifying ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>{submittingLabel}</span>
            </>
          ) : (
            <>
              <span>{submitLabel}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </button>

        <div className="flex items-center justify-between gap-2 pt-0.5 text-xs text-slate-600">
          <span>Didn&apos;t receive the code?</span>
          <button
            type="button"
            onClick={() => void handleResendClick()}
            disabled={cooldown > 0 || resending || verifying}
            className="inline-flex items-center gap-1.5 font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 transition-colors hover:decoration-slate-950 disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline"
          >
            {resending ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Sending...</span>
              </>
            ) : cooldown > 0 ? (
              <span>Resend in {cooldown}s</span>
            ) : (
              <>
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>Resend code</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
