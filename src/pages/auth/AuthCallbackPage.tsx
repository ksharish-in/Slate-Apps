/**
 * Client-side Auth Callback & Email Verification Handler
 * Handles /auth/callback, /auth/confirm, /auth/verify, and /verify
 * when Supabase email templates redirect with ?code=..., ?token_hash=...&type=...,
 * or hash fragments (#access_token=...&refresh_token=...&type=signup|recovery).
 */

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, setSupabaseAuthToken, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

type CallbackStatus = 'verifying' | 'verified' | 'error';
type AllowedOtpType = 'signup' | 'recovery' | 'email' | 'invite' | 'magiclink' | 'email_change';

const ALLOWED_OTP_TYPES = new Set<AllowedOtpType>([
  'signup',
  'recovery',
  'email',
  'invite',
  'magiclink',
  'email_change',
]);

function parseHashParams(hash: string): URLSearchParams {
  const cleaned = hash.startsWith('#') ? hash.slice(1) : hash;
  return new URLSearchParams(cleaned);
}

export function AuthCallbackPage() {
  const { applySession, refreshSession } = useAuth();
  const { searchParams, navigate } = useRouter();

  const [status, setStatus] = useState<CallbackStatus>('verifying');
  const [message, setMessage] = useState<string>('Verifying your confirmation link...');

  useEffect(() => {
    let active = true;

    async function completeVerification() {
      const hashParams = parseHashParams(window.location.hash || '');
      const errorParam =
        searchParams.get('error_description') ||
        hashParams.get('error_description') ||
        searchParams.get('error') ||
        hashParams.get('error');

      if (errorParam) {
        if (!active) return;
        setStatus('error');
        setMessage(decodeURIComponent(errorParam.replace(/\+/g, ' ')));
        return;
      }

      const code = searchParams.get('code') ?? undefined;
      const tokenHash =
        searchParams.get('token_hash') ?? hashParams.get('token_hash') ?? undefined;
      const rawType = (searchParams.get('type') ?? hashParams.get('type') ?? '').toLowerCase();
      const otpType = ALLOWED_OTP_TYPES.has(rawType as AllowedOtpType)
        ? (rawType as AllowedOtpType)
        : undefined;
      const accessToken = hashParams.get('access_token') ?? undefined;
      const refreshToken = hashParams.get('refresh_token') ?? undefined;
      const nextParam = searchParams.get('next');
      const safeNext =
        nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')
          ? nextParam
          : null;

      try {
        let updatedSession = null;

        if ((accessToken && refreshToken) || tokenHash || code) {
          const exchanged = await slateApi.exchangeAuthCallback({
            code,
            tokenHash,
            type: otpType,
            accessToken,
            refreshToken,
          });
          setSupabaseAuthToken(exchanged.accessToken);
          applySession(exchanged.session);
          updatedSession = exchanged.session;
        } else {
          // If the server already completed verification via HttpOnly cookies before SPA mount
          updatedSession = await refreshSession();
          if (!updatedSession?.authenticated) {
            throw new Error(
              'This verification link is missing its security token or has already been used.',
            );
          }
        }

        // Scrub sensitive tokens from the address bar immediately
        if (window.location.hash || window.location.search) {
          window.history.replaceState({}, '', window.location.pathname);
        }

        if (!active) return;

        if (rawType === 'recovery' || safeNext === '/reset-password') {
          navigate('/reset-password', { replace: true });
          return;
        }

        if (safeNext && safeNext.startsWith('/invite/')) {
          navigate(safeNext, { replace: true });
          return;
        }

        if (updatedSession?.authenticated) {
          if (updatedSession.needsOnboarding) {
            navigate('/onboarding', { replace: true });
          } else {
            navigate(safeNext ?? '/command-center', { replace: true });
          }
          return;
        }

        setStatus('verified');
        setMessage('Your email address has been verified. You can now sign in to Slate AI.');
      } catch (err) {
        if (!active) return;
        setStatus('error');
        setMessage(
          err instanceof ClientApiError || err instanceof Error
            ? err.message
            : 'This verification link is invalid or has expired. Please request a new link.',
        );
      }
    }

    void completeVerification();
    return () => {
      active = false;
    };
  }, [searchParams, applySession, refreshSession, navigate]);

  return (
    <FuturisticAuthShell
      mode="verify"
      title={
        status === 'verifying'
          ? 'Verifying your account'
          : status === 'verified'
            ? 'Email verified'
            : 'Verification could not complete'
      }
      subtitle={
        status === 'verifying'
          ? 'Confirming your secure Supabase authentication link...'
          : status === 'verified'
            ? 'Your Slate AI account is confirmed and ready to use.'
            : 'The confirmation link may have expired or already been used.'
      }
      footer={
        <div className="flex items-center justify-between gap-4">
          <AppLink
            href="/login"
            className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950 whitespace-nowrap"
          >
            Go to sign in
          </AppLink>
          <AppLink
            href="/verify-email"
            className="font-medium text-slate-700 underline decoration-slate-300 underline-offset-4 hover:text-slate-950 whitespace-nowrap"
          >
            Verify with OTP code
          </AppLink>
        </div>
      }
    >
      <div className="space-y-4">
        {status === 'verifying' && (
          <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
            <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#4B6E10]" aria-hidden="true" />
            <span>{message}</span>
          </div>
        )}

        {status === 'verified' && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700" aria-hidden="true" />
              <span>{message}</span>
            </div>
            <AppLink
              href="/login?verified=1"
              className="flex h-11 w-full items-center justify-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800"
            >
              Continue to sign in
            </AppLink>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-4">
            <FeedbackBanner surface="light" variant="error" message={message} />
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <AppLink
                href="/login"
                className="flex h-11 items-center justify-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
              >
                Sign in with OTP
              </AppLink>
              <AppLink
                href="/verify-email"
                className="flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 whitespace-nowrap"
              >
                Enter email code
              </AppLink>
            </div>
          </div>
        )}
      </div>
    </FuturisticAuthShell>
  );
}
