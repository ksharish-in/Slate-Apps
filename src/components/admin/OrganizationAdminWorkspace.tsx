/**
 * Organization Administration & Commercial Subscriptions Workspace.
 *
 * Unifies:
 * - Commercial Subscriptions & Billing (Plans, Monthly/Annual, Trial, Checkout, Invoices, Billing Audit)
 * - Live Usage & Entitlements Metering (Users, Workspaces, AI Tokens/Requests, Storage, Workflow Runs)
 * - Members & Invitations (reuses verified MembersPanel)
 * - Teams & Departments management
 * - Roles & Permissions catalog
 * - Workspaces management (reuses verified WorkspacesPanel)
 * - Organization Integrations
 * - Organization Audit History
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Building2,
  Check,
  CreditCard,
  FileText,
  History,
  KeyRound,
  Layers,
  Loader2,
  Plug,
  RefreshCw,
  Shield,
  Users,
  X,
} from 'lucide-react';
import type {
  BillingInterval,
  ModuleKey,
  OrgAdminPayload,
  OrgIntegrationRecord,
  SubscriptionPlanRecord,
} from '../../../lib/billing/types';
import type { OrganizationOverviewPayload } from '../../../server/session-context';
import { ClientApiError, slateApi } from '../../lib/api';
import { MembersPanel } from '../command-center/MembersPanel';
import { WorkspacesPanel } from '../command-center/WorkspacesPanel';
import { FeedbackBanner } from '../ui/FeedbackBanner';

export type OrgAdminTab =
  | 'subscription'
  | 'usage'
  | 'members'
  | 'teams'
  | 'roles'
  | 'workspaces'
  | 'integrations'
  | 'audit';

const MODULE_LABELS: Record<ModuleKey, string> = {
  vault: 'Slate Vault',
  scout: 'Slate Scout',
  signal: 'Slate Signal',
  pulse: 'Slate Pulse',
  flow: 'Slate Flow',
  verify: 'Slate Verify',
  agents: 'AI Agents',
};

function formatCurrencyCents(cents: number, currency = 'usd'): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency.toUpperCase(),
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
}

function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatStatusTone(status: string): string {
  switch (status) {
    case 'active':
    case 'paid':
    case 'connected':
    case 'ok':
      return 'text-[#4B6E10] dark:text-[#86BC25]';
    case 'trialing':
    case 'pending_payment':
    case 'open':
    case 'warning':
    case 'degraded':
      return 'text-amber-700 dark:text-amber-400';
    case 'past_due':
    case 'failed':
    case 'exceeded':
    case 'canceled':
    case 'expired':
    case 'suspended':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-zinc-500 dark:text-zinc-400';
  }
}

export function OrganizationAdminWorkspace({
  initialTab = 'subscription',
  overview,
  currentUserId,
  activeWorkspaceId,
  permissions,
  canManageWorkspaces,
  canInvite,
  canManageRoles,
  onOverviewUpdated,
  onSelectWorkspace,
}: {
  initialTab?: OrgAdminTab;
  overview: OrganizationOverviewPayload | null;
  currentUserId: string;
  activeWorkspaceId: string | null;
  permissions: ReadonlyArray<string>;
  canManageWorkspaces: boolean;
  canInvite: boolean;
  canManageRoles: boolean;
  onOverviewUpdated: (next: OrganizationOverviewPayload) => void;
  onSelectWorkspace: (workspaceId: string) => Promise<void>;
}) {
  const [activeTab, setActiveTab] = useState<OrgAdminTab>(initialTab);
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const [data, setData] = useState<OrgAdminPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    variant: 'success' | 'info' | 'warning';
    title?: string;
    message: string;
  } | null>(null);

  const [selectedInterval, setSelectedInterval] = useState<BillingInterval>('annual');

  // Department & Team forms
  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptLead, setDeptLead] = useState('');
  const [deptDesc, setDeptDesc] = useState('');

  const [teamName, setTeamName] = useState('');
  const [teamDeptId, setTeamDeptId] = useState('');
  const [teamDesc, setTeamDesc] = useState('');

  // Integration form
  const [intKey, setIntKey] = useState('');
  const [intName, setIntName] = useState('');
  const [intCategory, setIntCategory] = useState<OrgIntegrationRecord['category']>('webhook');
  const [intStatus, setIntStatus] = useState<OrgIntegrationRecord['status']>('connected');
  const [intHost, setIntHost] = useState('');

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const canManageOrg = permissions.includes('org.manage');
  const canManageBilling = permissions.includes('billing.manage') || canManageOrg;
  const canManageTeams = permissions.includes('team.manage') || canManageOrg;

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await slateApi.getOrgAdminWorkspace();
      setData(payload);
      if (payload.billing.subscription?.billingInterval) {
        setSelectedInterval(payload.billing.subscription.billingInterval);
      }
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to load organization administration data.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleStartTrial = async (plan: SubscriptionPlanRecord) => {
    setBusyAction(`trial:${plan.planKey}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.startSubscriptionTrial({
        planKey: plan.planKey,
        billingInterval: selectedInterval,
      });
      setData((prev) => (prev ? { ...prev, billing: res.workspace } : prev));
      setFeedback({
        variant: 'success',
        title: 'Free trial started',
        message: `${plan.trialDays}-day trial initialized for ${plan.name} (${selectedInterval}).`,
      });
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to start free trial.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInitiateCheckout = async (plan: SubscriptionPlanRecord) => {
    setBusyAction(`checkout:${plan.planKey}`);
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.initiateSubscriptionCheckout({
        planKey: plan.planKey,
        billingInterval: selectedInterval,
      });
      setData((prev) => (prev ? { ...prev, billing: res.workspace } : prev));
      if (res.result.mode === 'external_checkout' && res.result.checkoutUrl) {
        setFeedback({
          variant: 'info',
          title: 'Payment provider checkout ready',
          message: `${res.result.message} External checkout URL generated by Stripe.`,
        });
      } else {
        setFeedback({
          variant: 'warning',
          title: 'Awaiting verified payment settlement',
          message: res.result.message,
        });
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to initiate checkout.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleCancelSchedule = async () => {
    const sub = data?.billing.subscription;
    if (!sub) return;
    setBusyAction('cancel-schedule');
    setError(null);
    setFeedback(null);
    try {
      const nextCancel = !sub.cancelAtPeriodEnd;
      const res = await slateApi.setSubscriptionCancelSchedule(nextCancel);
      setData((prev) => (prev ? { ...prev, billing: res.workspace } : prev));
      setFeedback({
        variant: 'info',
        message: nextCancel
          ? 'Subscription scheduled to cancel at the end of the current billing period.'
          : 'Scheduled cancellation reverted. Subscription will remain active through renewal.',
      });
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update cancellation schedule.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRecordUsageSnapshot = async () => {
    setBusyAction('usage-snapshot');
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.recordUsageSnapshot();
      setData((prev) => (prev ? { ...prev, billing: res.workspace } : prev));
      setFeedback({
        variant: 'success',
        message: 'Recorded verified billing usage snapshot for the current period.',
      });
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to record usage snapshot.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deptName.trim() || !deptCode.trim()) return;
    setBusyAction('create-dept');
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.createOrgDepartment({
        name: deptName.trim(),
        code: deptCode.trim().toUpperCase(),
        leadName: deptLead.trim() || null,
        description: deptDesc.trim() || null,
      });
      setData(res.workspace);
      setDeptName('');
      setDeptCode('');
      setDeptLead('');
      setDeptDesc('');
      setFeedback({ variant: 'success', message: `Department "${res.department.name}" created.` });
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create department.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teamName.trim()) return;
    setBusyAction('create-team');
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.createOrgTeam({
        name: teamName.trim(),
        departmentId: teamDeptId || null,
        workspaceId: activeWorkspaceId,
        description: teamDesc.trim() || null,
      });
      setData(res.workspace);
      setTeamName('');
      setTeamDeptId('');
      setTeamDesc('');
      setFeedback({ variant: 'success', message: `Team "${res.team.name}" created.` });
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create team.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!intKey.trim() || !intName.trim()) return;
    setBusyAction('save-int');
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.upsertOrgIntegration({
        integrationKey: intKey.trim().toLowerCase(),
        displayName: intName.trim(),
        category: intCategory,
        status: intStatus,
        endpointHost: intHost.trim() || null,
      });
      setData(res.workspace);
      setIntKey('');
      setIntName('');
      setIntHost('');
      setFeedback({
        variant: 'success',
        message: `Saved integration "${res.integration.displayName}" (${res.integration.status}).`,
      });
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to save integration.');
    } finally {
      setBusyAction(null);
    }
  };

  const tabs: Array<{
    id: OrgAdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = useMemo(
    () => [
      { id: 'subscription', label: 'Subscription & Billing', icon: CreditCard },
      { id: 'usage', label: 'Usage & Entitlements', icon: Activity },
      { id: 'members', label: 'Members & Invites', icon: Users },
      { id: 'teams', label: 'Teams & Departments', icon: Building2 },
      { id: 'roles', label: 'Roles & Permissions', icon: KeyRound },
      { id: 'workspaces', label: 'Workspaces', icon: Layers },
      { id: 'integrations', label: 'Integrations', icon: Plug },
      { id: 'audit', label: 'Audit History', icon: History },
    ],
    [],
  );

  const billing = data?.billing ?? null;
  const sub = billing?.subscription ?? null;
  const entitlements = billing?.entitlements ?? null;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              Organization Administration
            </h1>
            {data?.organization && (
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                {data.organization.slug} · {data.organization.planTier}
              </span>
            )}
          </div>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Manage commercial subscriptions, metered quotas, members, departments, teams, roles, workspaces, integrations, and audit logs.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadWorkspace()}
          disabled={loading}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {error && <FeedbackBanner variant="error" message={error} />}
      {feedback && (
        <FeedbackBanner
          variant={feedback.variant}
          title={feedback.title}
          message={feedback.message}
        />
      )}

      {data?.migrationPending && (
        <FeedbackBanner
          variant="warning"
          title="Commercial SaaS database migration pending"
          message="Apply migration 20261129001300_commercial_saas_billing_and_admin.sql to enable database-backed plans, subscriptions, billing audit records, departments, and integrations."
        />
      )}

      {/* Navigation Tabs */}
      <div
        ref={tabBarRef}
        className="flex scroll-mt-20 items-center gap-1 overflow-x-auto border-b border-zinc-200 dark:border-zinc-800"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={(event) => {
                setActiveTab(tab.id);
                event.currentTarget.scrollIntoView({
                  behavior: 'smooth',
                  block: 'nearest',
                  inline: 'center',
                });
                tabBarRef.current?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'nearest',
                });
              }}
              className={`relative inline-flex shrink-0 items-center gap-2 px-3.5 py-2.5 text-xs font-medium transition-colors ${
                active
                  ? 'text-zinc-950 dark:text-zinc-50'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Icon
                className={`h-3.5 w-3.5 ${active ? 'text-[#86BC25]' : 'text-zinc-400'}`}
                aria-hidden="true"
              />
              {tab.label}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute right-0 bottom-0 left-0 h-[2px] bg-[#86BC25]"
                />
              )}
            </button>
          );
        })}
      </div>

      {loading && !data ? (
        <div className="flex items-center justify-center rounded-lg border border-zinc-200 bg-white py-16 text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#13161B]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#86BC25]" aria-hidden="true" />
          Loading organization administration workspace...
        </div>
      ) : (
        <>
          {/* ============================================================== */}
          {/* TAB 1: SUBSCRIPTION & BILLING                                  */}
          {/* ============================================================== */}
          {activeTab === 'subscription' && billing && (
            <div className="space-y-6">
              {/* Active Subscription Summary Bar */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="rounded-lg border border-zinc-200 bg-white p-5 lg:col-span-8 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Active Subscription
                      </p>
                      <div className="flex items-baseline gap-3">
                        <h2 className="text-lg font-semibold text-zinc-950 dark:text-zinc-50">
                          {sub ? sub.planName : 'No subscription initialized'}
                        </h2>
                        <span
                          className={`font-mono text-xs font-semibold uppercase ${formatStatusTone(
                            sub?.status ?? 'unconfigured',
                          )}`}
                        >
                          {sub?.status ?? 'uninitialized'}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        {sub
                          ? `Interval: ${sub.billingInterval} · Period: ${formatDateShort(
                              sub.currentPeriodStart,
                            )} to ${formatDateShort(sub.currentPeriodEnd)}${
                              sub.trialEndsAt && sub.status === 'trialing'
                                ? ` · Trial ends ${formatDateShort(sub.trialEndsAt)}`
                                : ''
                            }`
                          : 'Select a database-backed plan below to begin a free trial or initiate payment provider checkout.'}
                      </p>
                    </div>

                    {sub && canManageBilling && sub.status !== 'canceled' && (
                      <button
                        type="button"
                        disabled={busyAction === 'cancel-schedule'}
                        onClick={() => void handleToggleCancelSchedule()}
                        className="inline-flex h-8 items-center rounded-md border border-zinc-300 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        {sub.cancelAtPeriodEnd
                          ? 'Resume auto-renewal'
                          : 'Cancel at period end'}
                      </button>
                    )}
                  </div>

                  {sub?.cancelAtPeriodEnd && (
                    <div className="mt-4 border-t border-zinc-200 pt-3 text-xs text-amber-700 dark:border-zinc-800 dark:text-amber-400">
                      Scheduled to cancel at the end of the current billing period ({formatDateShort(sub.currentPeriodEnd)}).
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-zinc-200 bg-white p-5 lg:col-span-4 dark:border-zinc-800 dark:bg-[#13161B]">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Payment Provider
                  </p>
                  <p className="mt-1.5 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    {billing.providerStatus.stripeConfigured
                      ? 'Stripe Live Abstraction'
                      : 'Provider Unconfigured (Pending Mode)'}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {billing.providerStatus.stripeConfigured
                      ? `Webhook signature validation: ${
                          billing.providerStatus.webhookSecretConfigured ? 'Enabled' : 'Secret required'
                        }. Paid status activates strictly on verified webhook settlement.`
                      : 'Configure STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET on the server to process live payments. Checkout records pending_payment without fabricating payments.'}
                  </p>
                </div>
              </div>

              {/* Configurable Plan Catalog */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Database-Backed Subscription Plans
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Pricing, quotas, and module entitlements are configured dynamically in PostgreSQL.
                    </p>
                  </div>

                  <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
                    <button
                      type="button"
                      onClick={() => setSelectedInterval('monthly')}
                      className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                        selectedInterval === 'monthly'
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                          : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                      }`}
                    >
                      Monthly
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedInterval('annual')}
                      className={`rounded px-3 py-1.5 text-xs font-medium transition-colors ${
                        selectedInterval === 'annual'
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                          : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                      }`}
                    >
                      Annual
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {billing.plans
                    .filter((p) => p.isActive)
                    .map((plan) => {
                      const isCurrent = sub?.planKey === plan.planKey;
                      const priceCents =
                        selectedInterval === 'annual'
                          ? plan.annualPriceCents
                          : plan.monthlyPriceCents;
                      const monthlyEquiv =
                        selectedInterval === 'annual'
                          ? Math.round(plan.annualPriceCents / 12)
                          : plan.monthlyPriceCents;

                      return (
                        <div
                          key={plan.id}
                          className={`flex flex-col justify-between rounded-lg border bg-white p-5 dark:bg-[#13161B] ${
                            isCurrent
                              ? 'border-[#86BC25]'
                              : 'border-zinc-200 dark:border-zinc-800'
                          }`}
                        >
                          <div className="space-y-4">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                                  {plan.name}
                                </h3>
                                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                                  {plan.description}
                                </p>
                              </div>
                              {isCurrent && (
                                <span className="font-mono text-[10px] font-semibold uppercase text-[#4B6E10] dark:text-[#86BC25]">
                                  Current
                                </span>
                              )}
                            </div>

                            <div className="border-y border-zinc-200 py-3 dark:border-zinc-800">
                              <div className="flex items-baseline gap-1.5">
                                <span className="text-2xl font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-zinc-50">
                                  {formatCurrencyCents(monthlyEquiv, plan.currency)}
                                </span>
                                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                                  / month
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                                {selectedInterval === 'annual'
                                  ? `Billed ${formatCurrencyCents(priceCents, plan.currency)} annually`
                                  : `Billed ${formatCurrencyCents(priceCents, plan.currency)} monthly`}
                                {plan.trialDays > 0 ? ` · ${plan.trialDays}d trial` : ''}
                              </p>
                            </div>

                            <dl className="grid grid-cols-2 gap-y-2 text-xs">
                              <dt className="text-zinc-500 dark:text-zinc-400">Users</dt>
                              <dd className="text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                {plan.maxUsers.toLocaleString()}
                              </dd>
                              <dt className="text-zinc-500 dark:text-zinc-400">Workspaces</dt>
                              <dd className="text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                {plan.maxWorkspaces.toLocaleString()}
                              </dd>
                              <dt className="text-zinc-500 dark:text-zinc-400">AI Tokens / mo</dt>
                              <dd className="text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                {(plan.aiTokensMonthlyLimit / 1_000_000).toFixed(1)}M
                              </dd>
                              <dt className="text-zinc-500 dark:text-zinc-400">Storage</dt>
                              <dd className="text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                {(plan.storageLimitMb / 1024).toFixed(0)} GB
                              </dd>
                              <dt className="text-zinc-500 dark:text-zinc-400">Flow Runs / mo</dt>
                              <dd className="text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                                {plan.workflowRunsMonthlyLimit.toLocaleString()}
                              </dd>
                            </dl>

                            <div className="space-y-1.5 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                              <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                                Module Entitlements
                              </p>
                              <div className="grid grid-cols-2 gap-1.5 text-xs">
                                {(Object.keys(MODULE_LABELS) as ModuleKey[]).map((mk) => {
                                  const enabled = plan.moduleEntitlements[mk];
                                  return (
                                    <div key={mk} className="flex items-center gap-1.5">
                                      {enabled ? (
                                        <Check className="h-3.5 w-3.5 text-[#86BC25]" aria-hidden="true" />
                                      ) : (
                                        <X className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-600" aria-hidden="true" />
                                      )}
                                      <span
                                        className={
                                          enabled
                                            ? 'text-zinc-800 dark:text-zinc-200'
                                            : 'text-zinc-400 line-through dark:text-zinc-600'
                                        }
                                      >
                                        {MODULE_LABELS[mk]}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </div>

                          <div className="mt-5 flex flex-col gap-2">
                            {!sub?.trialStartsAt && plan.trialDays > 0 && canManageBilling && (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => void handleStartTrial(plan)}
                                className="inline-flex h-9 w-full items-center justify-center rounded-md border border-zinc-300 bg-white px-3 text-xs font-semibold text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                              >
                                {busyAction === `trial:${plan.planKey}`
                                  ? 'Starting trial...'
                                  : `Start ${plan.trialDays}-day free trial`}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={!canManageBilling || busyAction !== null}
                              onClick={() => void handleInitiateCheckout(plan)}
                              className="inline-flex h-9 w-full items-center justify-center rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                            >
                              {busyAction === `checkout:${plan.planKey}`
                                ? 'Initiating checkout...'
                                : isCurrent && sub?.billingInterval === selectedInterval
                                  ? 'Initiate payment checkout'
                                  : `Select ${plan.name} (${selectedInterval})`}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Billing History (Invoices) */}
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Billing History &amp; Invoices
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Invoices transition to paid strictly upon cryptographically verified payment webhooks.
                    </p>
                  </div>
                  <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                    {billing.invoices.length} records
                  </span>
                </div>
                {billing.invoices.length === 0 ? (
                  <div className="px-5 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    No invoices issued yet for this organization.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5">Invoice</th>
                          <th className="px-5 py-2.5">Status</th>
                          <th className="px-5 py-2.5">Provider</th>
                          <th className="px-5 py-2.5 text-right">Amount Due</th>
                          <th className="px-5 py-2.5 text-right">Amount Paid</th>
                          <th className="px-5 py-2.5">Issued</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {billing.invoices.map((inv) => (
                          <tr key={inv.id} className="hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]">
                            <td className="px-5 py-3 font-mono font-medium text-zinc-900 dark:text-zinc-100">
                              {inv.invoiceNumber}
                            </td>
                            <td
                              className={`px-5 py-3 font-mono uppercase ${formatStatusTone(
                                inv.status,
                              )}`}
                            >
                              {inv.status}
                            </td>
                            <td className="px-5 py-3 text-zinc-600 dark:text-zinc-400">
                              {inv.providerKey}
                            </td>
                            <td className="px-5 py-3 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {formatCurrencyCents(inv.amountDueCents, inv.currency)}
                            </td>
                            <td className="px-5 py-3 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                              {formatCurrencyCents(inv.amountPaidCents, inv.currency)}
                            </td>
                            <td className="px-5 py-3 text-zinc-500 dark:text-zinc-400">
                              {formatDateShort(inv.issuedAt)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 2: USAGE & ENTITLEMENTS                                    */}
          {/* ============================================================== */}
          {activeTab === 'usage' && billing && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Live Metered Usage vs. Plan Entitlements
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Calculated server-side from active members, workspaces, AI executions, Vault files, and Flow runs.
                    {billing.currentUsage && (
                      <> Estimated AI cost this period: <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">${billing.currentUsage.estimatedAiCostUsd.toFixed(4)}</span>.</>
                    )}
                  </p>
                </div>
                {canManageBilling && (
                  <button
                    type="button"
                    disabled={busyAction === 'usage-snapshot'}
                    onClick={() => void handleRecordUsageSnapshot()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-3.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    {busyAction === 'usage-snapshot' ? 'Recording...' : 'Record Usage Snapshot'}
                  </button>
                )}
              </div>

              {/* Usage Meters Grid */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                {billing.usageMeters.map((meter) => {
                  const pctBar = Math.min(100, Math.max(0, meter.utilizationPct));
                  const barColor =
                    meter.status === 'exceeded'
                      ? 'bg-red-600'
                      : meter.status === 'warning'
                        ? 'bg-amber-500'
                        : 'bg-[#86BC25]';
                  return (
                    <div
                      key={meter.key}
                      className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                          {meter.label}
                        </span>
                        <span
                          className={`font-mono text-[10px] font-semibold uppercase ${formatStatusTone(
                            meter.status,
                          )}`}
                        >
                          {meter.status}
                        </span>
                      </div>
                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <span className="font-mono text-lg font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                          {meter.used.toLocaleString()}
                          <span className="ml-1 text-xs font-normal text-zinc-500">
                            {meter.unit}
                          </span>
                        </span>
                        <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                          / {meter.limit.toLocaleString()}
                        </span>
                      </div>
                      <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                        <div className={`h-full ${barColor}`} style={{ width: `${pctBar}%` }} />
                      </div>
                      <p className="mt-1.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        {meter.utilizationPct}% utilized
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Effective Module Entitlements */}
              {entitlements && (
                <div className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Effective Module Entitlements
                    </h3>
                    {entitlements.hasOverrides && (
                      <span className="font-mono text-[11px] uppercase text-[#4B6E10] dark:text-[#86BC25]">
                        Custom platform overrides active
                      </span>
                    )}
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                    {(Object.keys(MODULE_LABELS) as ModuleKey[]).map((mk) => {
                      const enabled = entitlements.modules[mk];
                      return (
                        <div
                          key={mk}
                          className="rounded-md border border-zinc-200 px-3 py-2.5 dark:border-zinc-800"
                        >
                          <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                            {MODULE_LABELS[mk]}
                          </p>
                          <p
                            className={`mt-1 font-mono text-[10px] uppercase ${
                              enabled
                                ? 'text-[#4B6E10] dark:text-[#86BC25]'
                                : 'text-zinc-400 dark:text-zinc-600'
                            }`}
                          >
                            {enabled ? 'Entitled' : 'Locked'}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Usage Snapshot History */}
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Recorded Billing Usage Snapshots
                  </h3>
                </div>
                {billing.usageHistory.length === 0 ? (
                  <div className="px-5 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    No usage snapshots recorded yet. Click &ldquo;Record Usage Snapshot&rdquo; to persist a point-in-time metering record.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5">Computed At</th>
                          <th className="px-5 py-2.5 text-right">Users</th>
                          <th className="px-5 py-2.5 text-right">AI Tokens</th>
                          <th className="px-5 py-2.5 text-right">AI Requests</th>
                          <th className="px-5 py-2.5 text-right">Storage (MB)</th>
                          <th className="px-5 py-2.5 text-right">Flow Runs</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {billing.usageHistory.map((snap) => (
                          <tr key={snap.id}>
                            <td className="px-5 py-2.5 text-zinc-600 dark:text-zinc-400">
                              {formatDateTime(snap.computedAt)}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {snap.activeUsersCount}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {snap.aiTokensUsed.toLocaleString()}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {snap.aiRequestsCount.toLocaleString()}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {snap.storageUsedMb.toFixed(2)}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                              {snap.workflowRunsCount.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 3: MEMBERS & INVITATIONS (Preserves MembersPanel)          */}
          {/* ============================================================== */}
          {activeTab === 'members' && overview && (
            <MembersPanel
              overview={overview}
              currentUserId={currentUserId}
              canInvite={canInvite}
              canManageRoles={canManageRoles}
              onOverviewUpdated={onOverviewUpdated}
            />
          )}

          {/* ============================================================== */}
          {/* TAB 4: TEAMS & DEPARTMENTS                                     */}
          {/* ============================================================== */}
          {activeTab === 'teams' && data && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Departments */}
              <div className="space-y-4">
                <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Departments
                    </h3>
                    <span className="font-mono text-xs tabular-nums text-zinc-500">
                      {data.departments.length}
                    </span>
                  </div>
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {data.departments.length === 0 ? (
                      <li className="px-5 py-6 text-center text-xs text-zinc-500">
                        No departments defined yet.
                      </li>
                    ) : (
                      data.departments.map((d) => (
                        <li key={d.id} className="px-5 py-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                              {d.name}
                            </p>
                            <span className="font-mono text-[11px] uppercase text-zinc-500">
                              {d.code} · {d.teamsCount} {d.teamsCount === 1 ? 'team' : 'teams'}
                            </span>
                          </div>
                          {d.description && (
                            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                              {d.description}
                            </p>
                          )}
                          {d.leadName && (
                            <p className="mt-1 text-[11px] text-zinc-500">Lead: {d.leadName}</p>
                          )}
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                {canManageOrg && (
                  <form
                    onSubmit={handleCreateDepartment}
                    className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
                  >
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                      Create Department
                    </h4>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <input
                        type="text"
                        required
                        value={deptName}
                        onChange={(e) => setDeptName(e.target.value)}
                        placeholder="Department name"
                        className="h-9 rounded-md border border-zinc-300 bg-white px-3 text-xs sm:col-span-2 dark:border-zinc-700 dark:bg-zinc-950"
                      />
                      <input
                        type="text"
                        required
                        value={deptCode}
                        onChange={(e) => setDeptCode(e.target.value)}
                        placeholder="Code (e.g. LEG)"
                        className="h-9 rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs uppercase dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <input
                      type="text"
                      value={deptLead}
                      onChange={(e) => setDeptLead(e.target.value)}
                      placeholder="Department lead (optional)"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      value={deptDesc}
                      onChange={(e) => setDeptDesc(e.target.value)}
                      placeholder="Short scope description"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'create-dept'}
                      className="inline-flex h-9 items-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                    >
                      {busyAction === 'create-dept' ? 'Creating...' : 'Add Department'}
                    </button>
                  </form>
                )}
              </div>

              {/* Teams */}
              <div className="space-y-4">
                <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Teams
                    </h3>
                    <span className="font-mono text-xs tabular-nums text-zinc-500">
                      {data.teams.length}
                    </span>
                  </div>
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {data.teams.length === 0 ? (
                      <li className="px-5 py-6 text-center text-xs text-zinc-500">
                        No teams created yet.
                      </li>
                    ) : (
                      data.teams.map((t) => (
                        <li key={t.id} className="px-5 py-3.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                              {t.name}
                            </p>
                            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                              {t.memberCount} {t.memberCount === 1 ? 'member' : 'members'}
                            </span>
                          </div>
                          {t.departmentName && (
                            <p className="mt-0.5 font-mono text-[11px] text-[#4B6E10] dark:text-[#86BC25]">
                              {t.departmentName}
                            </p>
                          )}
                          {t.description && (
                            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                              {t.description}
                            </p>
                          )}
                        </li>
                      ))
                    )}
                  </ul>
                </div>

                {canManageTeams && (
                  <form
                    onSubmit={handleCreateTeam}
                    className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
                  >
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                      Create Team
                    </h4>
                    <input
                      type="text"
                      required
                      value={teamName}
                      onChange={(e) => setTeamName(e.target.value)}
                      placeholder="Team name"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <select
                      value={teamDeptId}
                      onChange={(e) => setTeamDeptId(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="">No linked department</option>
                      {data.departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.code})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={teamDesc}
                      onChange={(e) => setTeamDesc(e.target.value)}
                      placeholder="Team responsibility summary"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <button
                      type="submit"
                      disabled={busyAction === 'create-team'}
                      className="inline-flex h-9 items-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                    >
                      {busyAction === 'create-team' ? 'Creating...' : 'Add Team'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 5: ROLES & PERMISSIONS                                     */}
          {/* ============================================================== */}
          {activeTab === 'roles' && data && (
            <div className="space-y-4">
              <div className="rounded-lg border border-zinc-200 bg-white p-4 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400">
                <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                  <Shield className="h-4 w-4 text-[#86BC25]" aria-hidden="true" />
                  Tenant-Scoped Role &amp; Permission Enforcement
                </div>
                <p className="mt-1">
                  All organization roles below are enforced server-side and via PostgreSQL Row Level Security. Organization roles are strictly isolated from Platform Super Administration.
                </p>
              </div>

              <div className="space-y-3">
                {data.rolesCatalog.map((role) => (
                  <div
                    key={role.id}
                    className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {role.name}
                        </h3>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          {role.description}
                        </p>
                      </div>
                      <span className="font-mono text-[11px] uppercase text-zinc-500">
                        {role.key} · {role.permissions.length} permissions
                      </span>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1.5 border-t border-zinc-200 pt-3 font-mono text-[11px] text-zinc-700 dark:border-zinc-800 dark:text-zinc-300">
                      {role.permissions.map((perm) => (
                        <span key={perm}>{perm}</span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 6: WORKSPACES (Preserves WorkspacesPanel)                  */}
          {/* ============================================================== */}
          {activeTab === 'workspaces' && overview && (
            <WorkspacesPanel
              overview={overview}
              activeWorkspaceId={activeWorkspaceId}
              canManageWorkspaces={canManageWorkspaces}
              onOverviewUpdated={onOverviewUpdated}
              onSelectWorkspace={onSelectWorkspace}
            />
          )}

          {/* ============================================================== */}
          {/* TAB 7: INTEGRATIONS                                            */}
          {/* ============================================================== */}
          {activeTab === 'integrations' && data && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="rounded-lg border border-zinc-200 bg-white lg:col-span-7 dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Configured Organization Integrations
                  </h3>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.integrations.length === 0 ? (
                    <li className="px-5 py-8 text-center text-xs text-zinc-500">
                      No integrations configured for this organization.
                    </li>
                  ) : (
                    data.integrations.map((intg) => (
                      <li
                        key={intg.id}
                        className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                      >
                        <div className="space-y-0.5">
                          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                            {intg.displayName}
                          </p>
                          <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                            {intg.integrationKey} · {intg.category}
                            {intg.endpointHost ? ` · ${intg.endpointHost}` : ''}
                          </p>
                        </div>
                        <div className="text-right">
                          <p
                            className={`font-mono text-xs font-semibold uppercase ${formatStatusTone(
                              intg.status,
                            )}`}
                          >
                            {intg.status}
                          </p>
                          <p className="text-[11px] text-zinc-500">
                            Checked {formatDateTime(intg.lastCheckedAt)}
                          </p>
                        </div>
                      </li>
                    ))
                  )}
                </ul>
              </div>

              {canManageOrg && (
                <form
                  onSubmit={handleSaveIntegration}
                  className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 lg:col-span-5 dark:border-zinc-800 dark:bg-[#13161B]"
                >
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Register or Update Connector
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Tracked in organization audit logs and monitored by Platform Operations.
                  </p>
                  <input
                    type="text"
                    required
                    value={intKey}
                    onChange={(e) => setIntKey(e.target.value)}
                    placeholder="Key (e.g. slack_alerts)"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                  <input
                    type="text"
                    required
                    value={intName}
                    onChange={(e) => setIntName(e.target.value)}
                    placeholder="Display name (e.g. Slack Alert Routing)"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={intCategory}
                      onChange={(e) =>
                        setIntCategory(e.target.value as OrgIntegrationRecord['category'])
                      }
                      className="h-9 rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="webhook">Webhook</option>
                      <option value="messaging">Messaging</option>
                      <option value="storage">Storage</option>
                      <option value="identity">Identity / SSO</option>
                      <option value="billing">Billing</option>
                      <option value="analytics">Analytics</option>
                    </select>
                    <select
                      value={intStatus}
                      onChange={(e) =>
                        setIntStatus(e.target.value as OrgIntegrationRecord['status'])
                      }
                      className="h-9 rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="connected">Connected</option>
                      <option value="degraded">Degraded</option>
                      <option value="disconnected">Disconnected</option>
                      <option value="unconfigured">Unconfigured</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    value={intHost}
                    onChange={(e) => setIntHost(e.target.value)}
                    placeholder="Endpoint host (optional, e.g. hooks.slack.com)"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                  <button
                    type="submit"
                    disabled={busyAction === 'save-int'}
                    className="inline-flex h-9 w-full items-center justify-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {busyAction === 'save-int' ? 'Saving...' : 'Save Integration'}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 8: AUDIT HISTORY (Org Admin + Billing Audit Logs)          */}
          {/* ============================================================== */}
          {activeTab === 'audit' && data && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Organization Audit Trail
                  </h3>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.auditLogs.length === 0 ? (
                    <li className="px-5 py-8 text-center text-xs text-zinc-500">
                      No organization audit entries recorded yet.
                    </li>
                  ) : (
                    data.auditLogs.map((log) => (
                      <li key={log.id} className="space-y-1 px-5 py-3.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                            {log.action}
                          </span>
                          <span className="text-[11px] text-zinc-500">
                            {formatDateTime(log.createdAt)}
                          </span>
                        </div>
                        <p className="text-zinc-600 dark:text-zinc-400">{log.summary}</p>
                        <p className="text-[11px] text-zinc-500">
                          Actor: {log.actorLabel} · Resource: {log.resourceType}
                        </p>
                      </li>
                    ))
                  )}
                </ul>
              </div>

              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Billing &amp; Subscription Audit Records
                  </h3>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.billing.auditLogs.length === 0 ? (
                    <li className="px-5 py-8 text-center text-xs text-zinc-500">
                      No billing audit records yet.
                    </li>
                  ) : (
                    data.billing.auditLogs.map((log) => (
                      <li key={log.id} className="space-y-1 px-5 py-3.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                            {log.eventType}
                          </span>
                          <span className="text-[11px] text-zinc-500">
                            {formatDateTime(log.createdAt)}
                          </span>
                        </div>
                        {log.reason && (
                          <p className="text-zinc-600 dark:text-zinc-400">{log.reason}</p>
                        )}
                        <p className="font-mono text-[11px] text-zinc-500">
                          {log.actorType} · {log.actorLabel}
                        </p>
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
