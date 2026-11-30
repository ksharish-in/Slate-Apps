/**
 * Client-side Auth Callback & Email Verification Handler
 * Handles /auth/callback, /auth/confirm, /auth/verify, and /verify
 * when Supabase email templates redirect with ?code=..., ?token_hash=...&type=...,
 * or hash fragments (#access_token=...&refresh_token=...&type=signup|recovery).
 */

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { AppLink, useRouter } from '../../lib/router';
import { createBrowserSupabaseClient } from '../../../lib/supabase/client';
import { getSupabaseConfigStatus } from '../../../lib/supabase/env';

type CallbackStatus = 'verifying' | 'verified' | 'error';

const ALLOWED_OTP_TYPES = new Set([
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
  const { refreshSession } = useAuth();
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

      const code = searchParams.get('code');
      const tokenHash = searchParams.get('token_hash') ?? hashParams.get('token_hash');
      const type = (searchParams.get('type') ?? hashParams.get('type') ?? '').toLowerCase();
      const accessToken = hashParams.get('access_token');
      const refreshToken = hashParams.get('refresh_token');
      const nextParam = searchParams.get('next');
      const safeNext =
        nextParam && nextParam.startsWith('/') && !nextParam.startsWith('//')
          ? nextParam
          : null;

      const config = getSupabaseConfigStatus();
      if (!config.publicReady) {
        if (!active) return;
        setStatus('error');
        setMessage(
          'Email verification could not complete because Supabase environment variables are not configured on this host.',
        );
        return;
      }

      try {
        const supabase = createBrowserSupabaseClient();

        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) throw error;
        } else if (tokenHash && type) {
          if (!ALLOWED_OTP_TYPES.has(type)) {
            throw new Error('Unsupported email verification link type.');
          }
          const { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: type as 'signup' | 'recovery' | 'email' | 'invite' | 'magiclink' | 'email_change',
          });
          if (error) throw error;
        } else if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          });
          if (error) throw error;
        } else {
          // Check if Supabase already established a session automatically via URL detection
          const { data } = await supabase.auth.getSession();
          if (!data.session) {
            throw new Error(
              'This verification link is missing its security token or has already been used.',
            );
          }
        }

        // Scrub tokens from the address bar immediately
        if (window.location.hash || window.location.search) {
          window.history.replaceState({}, '', window.location.pathname);
        }

        const updatedSession = await refreshSession();
        if (!active) return;

        if (type === 'recovery' || safeNext === '/reset-password') {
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
          err instanceof Error
            ? err.message
            : 'This verification link is invalid or has expired. Please request a new link.',
        );
      }
    }

    void completeVerification();
    return () => {
      active = false;
    };
  }, [searchParams, refreshSession, navigate]);

  return (
    <AuthLayout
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
        <div className="flex items-center justify-center gap-4">
          <AppLink
            href="/login"
            className="font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900"
          >
            Go to sign in
          </AppLink>
          <span className="text-slate-300" aria-hidden="true">
            ·
          </span>
          <AppLink
            href="/verify-email"
            className="font-medium text-slate-700 underline decoration-slate-300 underline-offset-4 hover:text-slate-900"
          >
            Resend verification email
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

        {status === 'error' && <FeedbackBanner variant="error" message={message} />}
      </div>
    </AuthLayout>
  );
}
