/**
 * Inline Interactive Demo Access Panel.
 * Renders directly inside the Sign In / Create Account form card (no popup/modal),
 * collects visitor full name and email address, shows high-contrast inline validation,
 * persists the lead, and opens the interactive demo dashboard without email verification.
 */

import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Loader2, Play } from 'lucide-react';
import { FeedbackBanner } from '../ui/FeedbackBanner';

export interface InteractiveDemoPanelProps {
  initialFullName?: string;
  initialEmail?: string;
  backLabel: string;
  loading: boolean;
  error: string | null;
  onBack: () => void;
  onSubmit: (payload: {
    fullName: string;
    email: string;
    acceptedSampleDataNotice: boolean;
  }) => Promise<void> | void;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function InteractiveDemoPanel({
  initialFullName = '',
  initialEmail = '',
  backLabel,
  loading,
  error,
  onBack,
  onSubmit,
}: InteractiveDemoPanelProps) {
  const [fullName, setFullName] = useState(initialFullName);
  const [email, setEmail] = useState(initialEmail);
  const [acceptedSampleDataNotice, setAcceptedSampleDataNotice] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<'name' | 'email' | 'consent' | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      nameInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, []);

  const displayedError = localError || error;

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setInvalidField(null);

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim().toLowerCase();

    if (trimmedName.length < 2) {
      setInvalidField('name');
      setLocalError('Please enter your full name (at least 2 characters).');
      return;
    }
    if (trimmedName.length > 120) {
      setInvalidField('name');
      setLocalError('Name must be 120 characters or fewer.');
      return;
    }
    if (!SIMPLE_EMAIL_RE.test(trimmedEmail) || trimmedEmail.length > 200) {
      setInvalidField('email');
      setLocalError('Please enter a valid email address.');
      return;
    }
    if (!acceptedSampleDataNotice) {
      setInvalidField('consent');
      setLocalError(
        'Please check the confirmation box acknowledging that this interactive demo displays sample data only.',
      );
      return;
    }

    await onSubmit({
      fullName: trimmedName,
      email: trimmedEmail,
      acceptedSampleDataNotice: true,
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4B6E10]">
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Isolated sample sandbox · No verification required</span>
        </span>
      </div>

      <form onSubmit={handleFormSubmit} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <label htmlFor="demo-full-name" className="block text-sm font-medium text-slate-800">
            Full name
          </label>
          <input
            ref={nameInputRef}
            id="demo-full-name"
            type="text"
            autoComplete="name"
            required
            aria-invalid={invalidField === 'name'}
            disabled={loading}
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              if (invalidField === 'name') {
                setInvalidField(null);
                setLocalError(null);
              }
            }}
            placeholder="Alex Rivera"
            className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 disabled:opacity-60 ${
              invalidField === 'name'
                ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
            }`}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="demo-email" className="block text-sm font-medium text-slate-800">
            Email address
          </label>
          <input
            id="demo-email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={invalidField === 'email'}
            disabled={loading}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (invalidField === 'email') {
                setInvalidField(null);
                setLocalError(null);
              }
            }}
            placeholder="alex@company.com"
            className={`h-11 w-full rounded-lg border bg-white px-3.5 text-base sm:text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:outline-none focus:ring-2 disabled:opacity-60 ${
              invalidField === 'email'
                ? 'border-red-400 focus:border-red-600 focus:ring-red-500/20'
                : 'border-slate-300 focus:border-slate-900 focus:ring-[#86BC25]/25'
            }`}
          />
        </div>

        <label
          htmlFor="demo-sample-data-consent"
          className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 text-xs leading-relaxed transition-colors ${
            invalidField === 'consent'
              ? 'border-red-300 bg-red-50/70 text-red-900'
              : 'border-slate-200 bg-slate-50/80 text-slate-700 hover:border-slate-300'
          }`}
        >
          <input
            id="demo-sample-data-consent"
            type="checkbox"
            checked={acceptedSampleDataNotice}
            disabled={loading}
            onChange={(e) => {
              setAcceptedSampleDataNotice(e.target.checked);
              if (invalidField === 'consent') {
                setInvalidField(null);
                setLocalError(null);
              }
            }}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-[#86BC25] focus:ring-2 focus:ring-[#86BC25]/35"
          />
          <span>
            <strong className="font-medium text-slate-900">Sample data confirmation:</strong> I
            understand this interactive demo displays sample data only so I can explore how Slate AI
            works, and does not access live workspace records.
          </span>
        </label>

        {displayedError && (
          <FeedbackBanner surface="light" variant="error" message={displayedError} />
        )}

        <button
          type="submit"
          disabled={loading || !acceptedSampleDataNotice}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Launching demo workspace...</span>
            </>
          ) : (
            <>
              <span>Enter Interactive Demo</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onBack}
          disabled={loading}
          className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-4 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 disabled:opacity-50 whitespace-nowrap"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{backLabel}</span>
        </button>
      </form>
    </div>
  );
}
