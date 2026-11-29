/**
 * Organization Onboarding Page (/onboarding).
 * Steps:
 *   1. Select Individual vs Business workspace
 *   2. Collect organization / workspace name & unique URL slug
 *   3. Create organization, initial workspace, and owner role via server-verified RPC
 *   4. Redirect directly to the Slate Command Center
 */

import React, { useState } from 'react';
import { ArrowRight, Building2, Loader2, LogOut, User } from 'lucide-react';
import { AuthLayout } from '../../components/auth/AuthLayout';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';
import { isValidSlug, slugifyName } from '../../../lib/supabase/slug';

export function OnboardingPage() {
  const { session, applySession, logout } = useAuth();
  const { navigate } = useRouter();

  const [accountType, setAccountType] = useState<'individual' | 'business'>('business');
  const [organizationName, setOrganizationName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [workspaceName, setWorkspaceName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleNameChange = (value: string) => {
    setOrganizationName(value);
    if (!slugTouched) {
      setSlug(slugifyName(value));
    }
  };

  const handleSlugChange = (value: string) => {
    setSlugTouched(true);
    setSlug(
      value
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '')
        .slice(0, 63),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = organizationName.trim();
    const resolvedSlug = (slug || slugifyName(trimmedName)).trim();

    if (trimmedName.length < 2) {
      setError(
        accountType === 'individual'
          ? 'Enter a name for your personal workspace.'
          : 'Enter your organization name.',
      );
      return;
    }

    if (resolvedSlug.length >= 3 && !isValidSlug(resolvedSlug)) {
      setError('Slug must start and end with a lowercase letter or number (hyphens allowed).');
      return;
    }

    setSubmitting(true);
    try {
      const result = await slateApi.onboardOrganization({
        accountType,
        organizationName: trimmedName,
        slug: resolvedSlug.length >= 3 ? resolvedSlug : undefined,
        workspaceName:
          accountType === 'business' && workspaceName.trim().length >= 2
            ? workspaceName.trim()
            : undefined,
      });

      applySession(result.session);
      navigate('/command-center', { replace: true });
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to create your organization right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const hasExistingOrgs = (session?.organizations.length ?? 0) > 0;

  return (
    <AuthLayout
      title="Set up your workspace"
      subtitle="Create your isolated Slate AI organization. You will be assigned as organization owner automatically."
      footer={
        <div className="flex items-center justify-between gap-4">
          {hasExistingOrgs ? (
            <AppLink
              href="/command-center"
              className="font-medium text-slate-900 underline decoration-slate-300 underline-offset-4 hover:decoration-slate-900"
            >
              Return to Command Center
            </AppLink>
          ) : (
            <span className="truncate text-xs text-slate-500">
              Signed in as {session?.user?.email}
            </span>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-6" noValidate>
        {error && <FeedbackBanner variant="error" message={error} />}

        {/* Step 1: Individual vs Business Selection */}
        <fieldset className="space-y-2.5">
          <legend className="text-sm font-medium text-slate-800">
            1. Choose account type
          </legend>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setAccountType('individual')}
              aria-pressed={accountType === 'individual'}
              className={`flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                accountType === 'individual'
                  ? 'border-slate-900 bg-slate-50 text-slate-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <User className="h-4 w-4 text-slate-900" aria-hidden="true" />
              <div>
                <p className="text-sm font-medium text-slate-900">Individual</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Solo research, personal vault, and private workflows.
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setAccountType('business')}
              aria-pressed={accountType === 'business'}
              className={`flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                accountType === 'business'
                  ? 'border-slate-900 bg-slate-50 text-slate-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <Building2 className="h-4 w-4 text-slate-900" aria-hidden="true" />
              <div>
                <p className="text-sm font-medium text-slate-900">Business</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  Multi-workspace teams, invitations, and role controls.
                </p>
              </div>
            </button>
          </div>
        </fieldset>

        {/* Step 2: Organization / Workspace Name & Slug */}
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="onboard-org-name" className="block text-sm font-medium text-slate-800">
              {accountType === 'individual' ? '2. Workspace name' : '2. Organization name'}
            </label>
            <input
              id="onboard-org-name"
              type="text"
              required
              value={organizationName}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder={
                accountType === 'individual' ? 'Alex Rivera Research' : 'Acme Intelligence Group'
              }
              className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="onboard-slug" className="block text-sm font-medium text-slate-800">
              Workspace URL slug
            </label>
            <div className="flex h-11 items-center overflow-hidden rounded-lg border border-slate-300 bg-white focus-within:border-slate-900 focus-within:ring-2 focus-within:ring-blue-600/20">
              <span className="border-r border-slate-200 bg-slate-50 px-3 font-mono text-xs text-slate-500 whitespace-nowrap shrink-0 leading-[42px]">
                slate.ai/w/
              </span>
              <input
                id="onboard-slug"
                type="text"
                value={slug}
                onChange={(e) => handleSlugChange(e.target.value)}
                placeholder="acme-intelligence"
                className="h-full w-full bg-white px-3 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
            </div>
            <p className="text-xs text-slate-500">
              Unique identifier allocated automatically if already taken.
            </p>
          </div>

          {accountType === 'business' && (
            <div className="space-y-1.5">
              <label
                htmlFor="onboard-ws-name"
                className="block text-sm font-medium text-slate-800"
              >
                Initial workspace name <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="onboard-ws-name"
                type="text"
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="General"
                className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
          )}
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
        >
          {submitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Creating workspace...</span>
            </>
          ) : (
            <>
              <span>Continue to Command Center</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </button>
      </form>
    </AuthLayout>
  );
}
