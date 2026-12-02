/**
 * Invitation Acceptance Page (/invite/:token).
 * Displays safe preview details and requires a matching authenticated Supabase user to accept.
 */

import React, { useEffect, useState } from 'react';
import { ArrowRight, Loader2 } from 'lucide-react';
import { FuturisticAuthShell } from '../../components/auth/FuturisticAuthShell';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, slateApi, type InvitationPreview } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

export function InviteAcceptPage({ token }: { token: string }) {
  const { session, applySession } = useAuth();
  const { navigate } = useRouter();

  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    let active = true;
    const loadPreview = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await slateApi.previewInvitation(token);
        if (active) setPreview(res.preview);
      } catch (err) {
        if (active) {
          setError(
            err instanceof ClientApiError
              ? err.message
              : 'This invitation could not be loaded.',
          );
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadPreview();
    return () => {
      active = false;
    };
  }, [token]);

  const handleAccept = async () => {
    setError(null);
    setAccepting(true);
    try {
      const res = await slateApi.acceptInvitation(token);
      applySession(res.session);
      navigate('/command-center', { replace: true });
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to accept this invitation. Ensure you are signed in with the invited email address.',
      );
    } finally {
      setAccepting(false);
    }
  };

  const nextUrl = encodeURIComponent(`/invite/${token}`);
  const isActionable = preview?.status === 'pending';

  return (
    <FuturisticAuthShell
      mode="verify"
      title="Organization invitation"
      subtitle="Review the workspace invitation details below before joining."
      footer={
        <p className="flex items-center justify-between gap-4">
          <span>{session?.authenticated ? 'Already in your workspace?' : 'Need a different account?'}</span>
          <AppLink
            href={session?.authenticated ? '/command-center' : '/login'}
            className="font-medium text-slate-950 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-950 whitespace-nowrap shrink-0"
          >
            {session?.authenticated ? 'Go to Command Center' : 'Return to sign in'}
          </AppLink>
        </p>
      }
    >
      <div className="space-y-4">
        {loading && (
          <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-4 text-sm text-slate-600">
            <Loader2 className="h-4 w-4 animate-spin text-[#4B6E10]" aria-hidden="true" />
            <span>Verifying invitation link...</span>
          </div>
        )}

        {error && <FeedbackBanner surface="light" variant="error" message={error} />}

        {!loading && preview && (
          <div className="space-y-5">
            <dl className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/50 text-sm">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <dt className="text-slate-500">Organization</dt>
                <dd className="font-medium text-slate-900">{preview.organization_name}</dd>
              </div>
              {preview.workspace_name && (
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <dt className="text-slate-500">Workspace</dt>
                  <dd className="font-medium text-slate-900">{preview.workspace_name}</dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <dt className="text-slate-500">Assigned role</dt>
                <dd className="font-medium text-slate-900">{preview.role_name}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <dt className="text-slate-500">Invited account</dt>
                <dd className="font-mono text-xs text-slate-800">{preview.invited_email_masked}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <dt className="text-slate-500">Status</dt>
                <dd className="capitalize font-medium text-slate-900">{preview.status}</dd>
              </div>
            </dl>

            {!isActionable && (
              <FeedbackBanner
                surface="light"
                variant="warning"
                message={`This invitation is ${preview.status} and can no longer be accepted. Ask an organization administrator for a new invite link.`}
              />
            )}

            {isActionable && session?.authenticated && (
              <div className="space-y-3">
                <p className="text-xs text-slate-500">
                  Signed in as{' '}
                  <span className="font-mono text-slate-800">{session.user?.email}</span>.
                </p>
                <button
                  type="button"
                  onClick={handleAccept}
                  disabled={accepting}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {accepting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Joining organization...</span>
                    </>
                  ) : (
                    <>
                      <span>Accept invitation</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </>
                  )}
                </button>
              </div>
            )}

            {isActionable && !session?.authenticated && (
              <div className="space-y-3">
                <p className="text-sm text-slate-600">
                  Sign in or create an account using the invited email address to accept.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <AppLink
                    href={`/login?next=${nextUrl}`}
                    className="flex h-11 items-center justify-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
                  >
                    Sign in
                  </AppLink>
                  <AppLink
                    href={`/signup?next=${nextUrl}`}
                    className="flex h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-900 transition-colors hover:bg-slate-50 whitespace-nowrap"
                  >
                    Create account
                  </AppLink>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </FuturisticAuthShell>
  );
}
