/**
 * Protected Platform Super Administration Console.
 *
 * Security Invariants:
 * - Strictly separated from organization-level permissions (`owner`/`admin` NEVER grant access).
 * - Zero client-side super-admin toggle: access is established exclusively on the server via
 *   `public.platform_administrators` or `SLATE_PLATFORM_ADMIN_EMAILS`.
 * - Covers: Platform Analytics, System Health, Organizations & Customers, Entitlement Overrides,
 *   Users, Database-Backed Plan Pricing Editor, Integration & Webhook Monitoring, Support Tools,
 *   and Platform Admin Audit Logs.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  CreditCard,
  HeartPulse,
  LifeBuoy,
  Loader2,
  Plug,
  RefreshCw,
  ShieldAlert,
  Users,
} from 'lucide-react';
import type {
  BillingInterval,
  EntitlementOverrides,
  ModuleEntitlements,
  ModuleKey,
  PlatformAdminOrganizationRow,
  PlatformAdminWorkspacePayload,
  PlatformSupportNoteRecord,
  SubscriptionPlanRecord,
  SubscriptionStatus,
} from '../../../lib/billing/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';

type PlatformTab =
  | 'analytics'
  | 'organizations'
  | 'plans'
  | 'users'
  | 'integrations'
  | 'support';

const MODULE_KEYS: ModuleKey[] = [
  'vault',
  'scout',
  'signal',
  'pulse',
  'flow',
  'verify',
  'agents',
];

function formatMoneyCents(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: cents % 100 === 0 ? 0 : 2,
  }).format(cents / 100);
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

function statusTone(status: string): string {
  switch (status) {
    case 'healthy':
    case 'active':
    case 'connected':
    case 'processed':
      return 'text-[#4B6E10] dark:text-[#86BC25]';
    case 'trialing':
    case 'pending_payment':
    case 'degraded':
    case 'unconfigured':
    case 'ignored':
      return 'text-amber-700 dark:text-amber-400';
    case 'suspended':
    case 'past_due':
    case 'canceled':
    case 'failed':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-zinc-500 dark:text-zinc-400';
  }
}

export function PlatformSuperAdminWorkspace() {
  const [activeTab, setActiveTab] = useState<PlatformTab>('analytics');
  const [data, setData] = useState<PlatformAdminWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Selected Organization Governance Editor
  const [selectedOrg, setSelectedOrg] = useState<PlatformAdminOrganizationRow | null>(null);
  const [orgStatusDraft, setOrgStatusDraft] = useState<'active' | 'suspended'>('active');
  const [orgPlanDraft, setOrgPlanDraft] = useState('starter');
  const [orgSubStatusDraft, setOrgSubStatusDraft] = useState<SubscriptionStatus>('trialing');
  const [orgIntervalDraft, setOrgIntervalDraft] = useState<BillingInterval>('monthly');
  const [orgOverrideUsers, setOrgOverrideUsers] = useState('');
  const [orgOverrideTokens, setOrgOverrideTokens] = useState('');
  const [orgOverrideStorageMb, setOrgOverrideStorageMb] = useState('');
  const [orgOverrideReason, setOrgOverrideReason] = useState('');

  // Plan Pricing Editor
  const [planKey, setPlanKey] = useState('');
  const [planName, setPlanName] = useState('');
  const [planDesc, setPlanDesc] = useState('');
  const [planMonthlyDollars, setPlanMonthlyDollars] = useState('99');
  const [planAnnualDollars, setPlanAnnualDollars] = useState('990');
  const [planTrialDays, setPlanTrialDays] = useState('14');
  const [planMaxUsers, setPlanMaxUsers] = useState('10');
  const [planMaxWorkspaces, setPlanMaxWorkspaces] = useState('3');
  const [planAiTokens, setPlanAiTokens] = useState('500000');
  const [planAiReqs, setPlanAiReqs] = useState('2000');
  const [planStorageMb, setPlanStorageMb] = useState('5120');
  const [planFlowRuns, setPlanFlowRuns] = useState('250');
  const [planStripeMonthly, setPlanStripeMonthly] = useState('');
  const [planStripeAnnual, setPlanStripeAnnual] = useState('');
  const [planModules, setPlanModules] = useState<ModuleEntitlements>({
    vault: true,
    scout: true,
    signal: false,
    pulse: true,
    flow: false,
    verify: true,
    agents: false,
  });

  // Support Note Form
  const [supportOrgId, setSupportOrgId] = useState('');
  const [supportCategory, setSupportCategory] =
    useState<PlatformSupportNoteRecord['category']>('support');
  const [supportNote, setSupportNote] = useState('');

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await slateApi.getPlatformAdminWorkspace();
      setData(payload);
      if (payload.organizations[0] && !supportOrgId) {
        setSupportOrgId(payload.organizations[0].id);
      }
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to load Platform Super Administration workspace.',
      );
    } finally {
      setLoading(false);
    }
  }, [supportOrgId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const populateOrgEditor = (org: PlatformAdminOrganizationRow) => {
    setSelectedOrg(org);
    setOrgStatusDraft(org.status);
    setOrgPlanDraft(org.planKey);
    setOrgSubStatusDraft(org.subscriptionStatus);
    setOrgIntervalDraft(org.billingInterval);
    setOrgOverrideUsers(
      org.entitlementOverrides.maxUsers !== undefined
        ? String(org.entitlementOverrides.maxUsers)
        : '',
    );
    setOrgOverrideTokens(
      org.entitlementOverrides.aiTokensMonthlyLimit !== undefined
        ? String(org.entitlementOverrides.aiTokensMonthlyLimit)
        : '',
    );
    setOrgOverrideStorageMb(
      org.entitlementOverrides.storageLimitMb !== undefined
        ? String(org.entitlementOverrides.storageLimitMb)
        : '',
    );
    setOrgOverrideReason('');
  };

  const populatePlanEditor = (plan: SubscriptionPlanRecord) => {
    setPlanKey(plan.planKey);
    setPlanName(plan.name);
    setPlanDesc(plan.description);
    setPlanMonthlyDollars(String(Math.round(plan.monthlyPriceCents / 100)));
    setPlanAnnualDollars(String(Math.round(plan.annualPriceCents / 100)));
    setPlanTrialDays(String(plan.trialDays));
    setPlanMaxUsers(String(plan.maxUsers));
    setPlanMaxWorkspaces(String(plan.maxWorkspaces));
    setPlanAiTokens(String(plan.aiTokensMonthlyLimit));
    setPlanAiReqs(String(plan.aiRequestsMonthlyLimit));
    setPlanStorageMb(String(plan.storageLimitMb));
    setPlanFlowRuns(String(plan.workflowRunsMonthlyLimit));
    setPlanStripeMonthly(plan.stripeMonthlyPriceId ?? '');
    setPlanStripeAnnual(plan.stripeAnnualPriceId ?? '');
    setPlanModules({ ...plan.moduleEntitlements });
  };

  const handleSaveOrgControl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrg) return;
    setBusy('org-control');
    setError(null);
    setFeedback(null);
    try {
      const overrides: EntitlementOverrides = {};
      if (orgOverrideUsers.trim()) overrides.maxUsers = Number(orgOverrideUsers);
      if (orgOverrideTokens.trim()) overrides.aiTokensMonthlyLimit = Number(orgOverrideTokens);
      if (orgOverrideStorageMb.trim()) overrides.storageLimitMb = Number(orgOverrideStorageMb);

      const res = await slateApi.platformUpdateOrganizationControl(selectedOrg.id, {
        orgStatus: orgStatusDraft,
        planKey: orgPlanDraft,
        subscriptionStatus: orgSubStatusDraft,
        billingInterval: orgIntervalDraft,
        entitlementOverrides: overrides,
        reason: orgOverrideReason.trim() || 'Updated via Platform Super Admin console.',
      });
      setData(res.workspace);
      const refreshed = res.workspace.organizations.find((o) => o.id === selectedOrg.id) ?? null;
      setSelectedOrg(refreshed);
      setFeedback(`Updated controls and entitlements for "${selectedOrg.name}".`);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update organization.');
    } finally {
      setBusy(null);
    }
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!planKey.trim() || !planName.trim()) return;
    setBusy('save-plan');
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.platformUpsertPlan({
        planKey: planKey.trim().toLowerCase(),
        name: planName.trim(),
        description: planDesc.trim(),
        isActive: true,
        isPublic: true,
        monthlyPriceCents: Math.max(0, Math.round(Number(planMonthlyDollars) * 100)),
        annualPriceCents: Math.max(0, Math.round(Number(planAnnualDollars) * 100)),
        trialDays: Math.max(0, Math.round(Number(planTrialDays))),
        maxUsers: Math.max(1, Math.round(Number(planMaxUsers))),
        maxWorkspaces: Math.max(1, Math.round(Number(planMaxWorkspaces))),
        aiTokensMonthlyLimit: Math.max(0, Math.round(Number(planAiTokens))),
        aiRequestsMonthlyLimit: Math.max(0, Math.round(Number(planAiReqs))),
        storageLimitMb: Math.max(100, Math.round(Number(planStorageMb))),
        workflowRunsMonthlyLimit: Math.max(0, Math.round(Number(planFlowRuns))),
        moduleEntitlements: planModules,
        stripeMonthlyPriceId: planStripeMonthly.trim() || null,
        stripeAnnualPriceId: planStripeAnnual.trim() || null,
      });
      setData(res.workspace);
      setFeedback(`Saved database-backed plan "${res.plan.name}" (${res.plan.planKey}).`);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to save subscription plan.');
    } finally {
      setBusy(null);
    }
  };

  const handleCreateSupportNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supportOrgId || supportNote.trim().length < 3) return;
    setBusy('support-note');
    setError(null);
    setFeedback(null);
    try {
      const res = await slateApi.platformCreateSupportNote({
        organizationId: supportOrgId,
        category: supportCategory,
        note: supportNote.trim(),
      });
      setData(res.workspace);
      setSupportNote('');
      setFeedback('Support note logged and recorded in Platform Admin audit history.');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to save support note.');
    } finally {
      setBusy(null);
    }
  };

  const tabs: Array<{
    id: PlatformTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'analytics', label: 'Analytics & Health', icon: HeartPulse },
    { id: 'organizations', label: 'Organizations & Customers', icon: Building2 },
    { id: 'plans', label: 'Plans & Pricing', icon: CreditCard },
    { id: 'users', label: 'Users', icon: Users },
    { id: 'integrations', label: 'Integrations & Webhooks', icon: Plug },
    { id: 'support', label: 'Support Tools & Audit', icon: LifeBuoy },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldAlert className="h-5 w-5 text-[#86BC25]" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              Platform Super Administration
            </h1>
            {data?.currentAdmin && (
              <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                {data.currentAdmin.role} · {data.currentAdmin.email} ({data.currentAdmin.authorizedBy})
              </span>
            )}
          </div>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Strictly separated from tenant organization roles. Manage global customer organizations, commercial pricing plans, entitlements, AI/storage telemetry, system health, and support operations.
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
      {feedback && <FeedbackBanner variant="success" message={feedback} />}

      {/* Sub-navigation */}
      <div className="flex items-center gap-1 overflow-x-auto border-b border-zinc-200 dark:border-zinc-800">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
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
          Loading platform telemetry...
        </div>
      ) : data ? (
        <>
          {/* ============================================================== */}
          {/* TAB 1: ANALYTICS & SYSTEM HEALTH                               */}
          {/* ============================================================== */}
          {activeTab === 'analytics' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                {[
                  {
                    label: 'Verified MRR',
                    value: formatMoneyCents(data.analytics.mrrCents),
                    sub: `ARR ${formatMoneyCents(data.analytics.arrCents)}`,
                  },
                  {
                    label: 'Organizations',
                    value: String(data.analytics.totalOrganizations),
                    sub: `${data.analytics.activeOrganizations} active · ${data.analytics.suspendedOrganizations} suspended`,
                  },
                  {
                    label: 'Subscriptions',
                    value: `${data.analytics.activePaidSubscriptions} paid`,
                    sub: `${data.analytics.trialingSubscriptions} trialing · ${data.analytics.pastDueSubscriptions} past due`,
                  },
                  {
                    label: 'Platform Users',
                    value: data.analytics.totalUsers.toLocaleString(),
                    sub: 'Verified directory accounts',
                  },
                  {
                    label: 'AI Tokens (30d)',
                    value: data.analytics.totalAiTokens30d.toLocaleString(),
                    sub: 'Across AI Core & Agents',
                  },
                  {
                    label: 'Storage Footprint',
                    value: `${data.analytics.totalStorageMb.toFixed(1)} MB`,
                    sub: 'Tenant Vault objects',
                  },
                  {
                    label: 'Flow Runs (30d)',
                    value: data.analytics.totalWorkflowRuns30d.toLocaleString(),
                    sub: 'Automated workflow executions',
                  },
                  {
                    label: 'Commercial Plans',
                    value: String(data.plans.length),
                    sub: 'Database-backed catalog',
                  },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
                  >
                    <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                      {kpi.label}
                    </p>
                    <p className="mt-1.5 text-xl font-semibold tracking-tight tabular-nums text-zinc-950 dark:text-zinc-50">
                      {kpi.value}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{kpi.sub}</p>
                  </div>
                ))}
              </div>

              {/* System Health */}
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-[#86BC25]" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      System Health &amp; Runtime Dependencies
                    </h2>
                  </div>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.systemHealth.map((comp) => (
                    <li
                      key={comp.key}
                      className="flex flex-wrap items-center justify-between gap-4 px-5 py-4"
                    >
                      <div className="space-y-0.5">
                        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {comp.name}
                        </p>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">{comp.detail}</p>
                      </div>
                      <div className="text-right">
                        <p
                          className={`font-mono text-xs font-semibold uppercase ${statusTone(
                            comp.status,
                          )}`}
                        >
                          {comp.status}
                        </p>
                        <p className="font-mono text-[11px] tabular-nums text-zinc-500">
                          {comp.latencyMs !== null ? `${comp.latencyMs}ms · ` : ''}
                          {formatDateTime(comp.checkedAt)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 2: ORGANIZATIONS, CUSTOMERS & ENTITLEMENT OVERRIDES        */}
          {/* ============================================================== */}
          {activeTab === 'organizations' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Customer Organizations &amp; Entitlements
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                      <tr>
                        <th className="px-4 py-2.5">Organization</th>
                        <th className="px-4 py-2.5">Org Status</th>
                        <th className="px-4 py-2.5">Plan / Sub</th>
                        <th className="px-4 py-2.5 text-right">MRR</th>
                        <th className="px-4 py-2.5 text-right">AI Tokens</th>
                        <th className="px-4 py-2.5 text-right">Storage</th>
                        <th className="px-4 py-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                      {data.organizations.map((org) => (
                        <tr key={org.id} className="hover:bg-zinc-50/70 dark:hover:bg-white/[0.02]">
                          <td className="px-4 py-3">
                            <p className="font-medium text-zinc-900 dark:text-zinc-100">
                              {org.name}
                            </p>
                            <p className="font-mono text-[11px] text-zinc-500">
                              {org.slug} · {org.memberCount} users · {org.workspaceCount} ws
                            </p>
                          </td>
                          <td className={`px-4 py-3 font-mono uppercase ${statusTone(org.status)}`}>
                            {org.status}
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-zinc-900 dark:text-zinc-100">
                              {org.planName} ({org.billingInterval})
                            </p>
                            <p
                              className={`font-mono text-[11px] uppercase ${statusTone(
                                org.subscriptionStatus,
                              )}`}
                            >
                              {org.subscriptionStatus}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                            {formatMoneyCents(org.mrrCents)}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                            {org.aiTokensUsed.toLocaleString()} / {org.aiTokensLimit.toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                            {org.storageUsedMb.toFixed(1)} / {org.storageLimitMb.toLocaleString()} MB
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => populateOrgEditor(org)}
                              className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              Manage
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedOrg && (
                <form
                  onSubmit={handleSaveOrgControl}
                  className="space-y-4 rounded-lg border border-[#86BC25] bg-white p-5 dark:bg-[#13161B]"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                        Manage Organization: {selectedOrg.name}
                      </h3>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        All changes write immutable Billing Audit and Platform Admin Audit records.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedOrg(null)}
                      className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                    >
                      Close
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Organization Status
                      </label>
                      <select
                        value={orgStatusDraft}
                        onChange={(e) =>
                          setOrgStatusDraft(e.target.value as 'active' | 'suspended')
                        }
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Assigned Plan
                      </label>
                      <select
                        value={orgPlanDraft}
                        onChange={(e) => setOrgPlanDraft(e.target.value)}
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        {data.plans.map((p) => (
                          <option key={p.id} value={p.planKey}>
                            {p.name} ({p.planKey})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Subscription Status
                      </label>
                      <select
                        value={orgSubStatusDraft}
                        onChange={(e) =>
                          setOrgSubStatusDraft(e.target.value as SubscriptionStatus)
                        }
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="trialing">trialing</option>
                        <option value="pending_payment">pending_payment</option>
                        <option value="active">active</option>
                        <option value="past_due">past_due</option>
                        <option value="paused">paused</option>
                        <option value="canceled">canceled</option>
                        <option value="expired">expired</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Billing Interval
                      </label>
                      <select
                        value={orgIntervalDraft}
                        onChange={(e) =>
                          setOrgIntervalDraft(e.target.value as BillingInterval)
                        }
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="monthly">Monthly</option>
                        <option value="annual">Annual</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Override Max Users (blank = plan default)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={orgOverrideUsers}
                        onChange={(e) => setOrgOverrideUsers(e.target.value)}
                        placeholder="Plan default"
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Override Monthly AI Tokens
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={orgOverrideTokens}
                        onChange={(e) => setOrgOverrideTokens(e.target.value)}
                        placeholder="Plan default"
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        Override Storage Limit (MB)
                      </label>
                      <input
                        type="number"
                        min={100}
                        value={orgOverrideStorageMb}
                        onChange={(e) => setOrgOverrideStorageMb(e.target.value)}
                        placeholder="Plan default"
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="text"
                      value={orgOverrideReason}
                      onChange={(e) => setOrgOverrideReason(e.target.value)}
                      placeholder="Audit reason (e.g. Enterprise contract amendment #44)"
                      className="h-9 min-w-[260px] flex-1 rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <button
                      type="submit"
                      disabled={busy === 'org-control'}
                      className="inline-flex h-9 items-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                    >
                      {busy === 'org-control' ? 'Applying...' : 'Apply Governance Update'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 3: DATABASE-BACKED PLANS & PRICING EDITOR                  */}
          {/* ============================================================== */}
          {activeTab === 'plans' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="space-y-3 lg:col-span-5">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Configured Plans ({data.plans.length})
                </h2>
                {data.plans.map((p) => (
                  <div
                    key={p.id}
                    className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {p.name}{' '}
                          <span className="font-mono text-xs font-normal text-zinc-500">
                            ({p.planKey})
                          </span>
                        </p>
                        <p className="mt-1 font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-300">
                          {formatMoneyCents(p.monthlyPriceCents)}/mo ·{' '}
                          {formatMoneyCents(p.annualPriceCents)}/yr · {p.trialDays}d trial
                        </p>
                        <p className="mt-1 font-mono text-[11px] text-zinc-500">
                          {p.maxUsers} users · {p.maxWorkspaces} ws ·{' '}
                          {(p.aiTokensMonthlyLimit / 1_000_000).toFixed(1)}M tokens ·{' '}
                          {(p.storageLimitMb / 1024).toFixed(0)} GB
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => populatePlanEditor(p)}
                        className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        Edit
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <form
                onSubmit={handleSavePlan}
                className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 lg:col-span-7 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <div>
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Create or Update Database-Backed Plan
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Pricing and entitlements persist to `subscription_plans` without code deploys.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                      Plan Key
                    </label>
                    <input
                      type="text"
                      required
                      value={planKey}
                      onChange={(e) => setPlanKey(e.target.value)}
                      placeholder="e.g. growth or scale"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                      Display Name
                    </label>
                    <input
                      type="text"
                      required
                      value={planName}
                      onChange={(e) => setPlanName(e.target.value)}
                      placeholder="e.g. Scale"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                </div>

                <input
                  type="text"
                  value={planDesc}
                  onChange={(e) => setPlanDesc(e.target.value)}
                  placeholder="Plan description"
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                />

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Monthly ($ USD)</label>
                    <input
                      type="number"
                      min={0}
                      value={planMonthlyDollars}
                      onChange={(e) => setPlanMonthlyDollars(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Annual ($ USD)</label>
                    <input
                      type="number"
                      min={0}
                      value={planAnnualDollars}
                      onChange={(e) => setPlanAnnualDollars(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Free Trial (Days)</label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={planTrialDays}
                      onChange={(e) => setPlanTrialDays(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Max Users</label>
                    <input
                      type="number"
                      min={1}
                      value={planMaxUsers}
                      onChange={(e) => setPlanMaxUsers(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Max Workspaces</label>
                    <input
                      type="number"
                      min={1}
                      value={planMaxWorkspaces}
                      onChange={(e) => setPlanMaxWorkspaces(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Storage Limit (MB)</label>
                    <input
                      type="number"
                      min={100}
                      value={planStorageMb}
                      onChange={(e) => setPlanStorageMb(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">AI Tokens / Month</label>
                    <input
                      type="number"
                      min={0}
                      value={planAiTokens}
                      onChange={(e) => setPlanAiTokens(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">AI Requests / Month</label>
                    <input
                      type="number"
                      min={0}
                      value={planAiReqs}
                      onChange={(e) => setPlanAiReqs(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-zinc-500">Workflow Runs / Mo</label>
                    <input
                      type="number"
                      min={0}
                      value={planFlowRuns}
                      onChange={(e) => setPlanFlowRuns(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    type="text"
                    value={planStripeMonthly}
                    onChange={(e) => setPlanStripeMonthly(e.target.value)}
                    placeholder="Stripe Monthly Price ID (optional)"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                  <input
                    type="text"
                    value={planStripeAnnual}
                    onChange={(e) => setPlanStripeAnnual(e.target.value)}
                    placeholder="Stripe Annual Price ID (optional)"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                </div>

                <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                    Entitled Modules
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {MODULE_KEYS.map((mk) => (
                      <label key={mk} className="inline-flex items-center gap-1.5 text-xs">
                        <input
                          type="checkbox"
                          checked={planModules[mk]}
                          onChange={(e) =>
                            setPlanModules((prev) => ({ ...prev, [mk]: e.target.checked }))
                          }
                          className="accent-[#86BC25]"
                        />
                        <span className="capitalize">{mk}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy === 'save-plan'}
                  className="inline-flex h-9 items-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                >
                  {busy === 'save-plan' ? 'Saving plan...' : 'Save Commercial Plan'}
                </button>
              </form>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 4: PLATFORM USER DIRECTORY                                 */}
          {/* ============================================================== */}
          {activeTab === 'users' && (
            <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
              <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Platform User Directory ({data.users.length})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <tr>
                      <th className="px-5 py-2.5">User</th>
                      <th className="px-5 py-2.5">Organizations</th>
                      <th className="px-5 py-2.5">Platform Privilege</th>
                      <th className="px-5 py-2.5">Last Activity</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {data.users.map((u) => (
                      <tr key={u.id}>
                        <td className="px-5 py-3">
                          <p className="font-medium text-zinc-900 dark:text-zinc-100">
                            {u.fullName || 'Unnamed User'}
                          </p>
                          <p className="font-mono text-[11px] text-zinc-500">{u.email}</p>
                        </td>
                        <td className="px-5 py-3 text-zinc-700 dark:text-zinc-300">
                          {u.organizationNames.join(', ') || `${u.organizationsCount} orgs`}
                        </td>
                        <td className="px-5 py-3 font-mono uppercase">
                          {u.platformAdminRole ? (
                            <span className="text-[#4B6E10] dark:text-[#86BC25]">
                              {u.platformAdminRole}
                            </span>
                          ) : (
                            <span className="text-zinc-400">Tenant User Only</span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-zinc-500">
                          {formatDateTime(u.lastActiveAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ============================================================== */}
          {/* TAB 5: INTEGRATION MONITORING & PAYMENT WEBHOOK INSPECTOR      */}
          {/* ============================================================== */}
          {activeTab === 'integrations' && (
            <div className="space-y-6">
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Cross-Tenant Integration Monitoring
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                      <tr>
                        <th className="px-5 py-2.5">Organization</th>
                        <th className="px-5 py-2.5">Connector</th>
                        <th className="px-5 py-2.5">Category</th>
                        <th className="px-5 py-2.5">Status</th>
                        <th className="px-5 py-2.5">Last Checked</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                      {data.integrationMonitors.map((m, idx) => (
                        <tr key={`${m.organizationId}-${m.integrationKey}-${idx}`}>
                          <td className="px-5 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                            {m.organizationName}
                          </td>
                          <td className="px-5 py-3">{m.displayName}</td>
                          <td className="px-5 py-3 font-mono text-zinc-500">{m.category}</td>
                          <td className={`px-5 py-3 font-mono uppercase ${statusTone(m.status)}`}>
                            {m.status}
                          </td>
                          <td className="px-5 py-3 text-zinc-500">
                            {formatDateTime(m.lastCheckedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Verified Payment Webhook Events (Idempotency Ledger)
                  </h2>
                </div>
                {data.webhookEvents.length === 0 ? (
                  <div className="px-5 py-8 text-center text-xs text-zinc-500">
                    No payment webhooks received yet. Verified events sent to{' '}
                    <code className="font-mono">/api/billing/webhooks/:provider</code> appear here.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5">Event ID</th>
                          <th className="px-5 py-2.5">Provider / Type</th>
                          <th className="px-5 py-2.5">HMAC</th>
                          <th className="px-5 py-2.5">Status</th>
                          <th className="px-5 py-2.5">Received</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {data.webhookEvents.map((ev) => (
                          <tr key={ev.id}>
                            <td className="px-5 py-3 font-mono text-zinc-900 dark:text-zinc-100">
                              {ev.providerEventId}
                            </td>
                            <td className="px-5 py-3">
                              {ev.providerKey} · <span className="font-mono">{ev.eventType}</span>
                            </td>
                            <td className="px-5 py-3 font-mono uppercase text-[#4B6E10] dark:text-[#86BC25]">
                              {ev.signatureVerified ? 'Verified' : 'Failed'}
                            </td>
                            <td
                              className={`px-5 py-3 font-mono uppercase ${statusTone(
                                ev.processingStatus,
                              )}`}
                            >
                              {ev.processingStatus}
                            </td>
                            <td className="px-5 py-3 text-zinc-500">
                              {formatDateTime(ev.receivedAt)}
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
          {/* TAB 6: SUPPORT TOOLS & PLATFORM ADMIN AUDIT LOG                */}
          {/* ============================================================== */}
          {activeTab === 'support' && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="space-y-4 lg:col-span-6">
                <form
                  onSubmit={handleCreateSupportNote}
                  className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
                >
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Log Customer Support Note
                  </h2>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <select
                      value={supportOrgId}
                      onChange={(e) => setSupportOrgId(e.target.value)}
                      className="h-9 rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      {data.organizations.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={supportCategory}
                      onChange={(e) =>
                        setSupportCategory(
                          e.target.value as PlatformSupportNoteRecord['category'],
                        )
                      }
                      className="h-9 rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="support">Support</option>
                      <option value="billing">Billing</option>
                      <option value="security">Security</option>
                      <option value="escalation">Escalation</option>
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    required
                    value={supportNote}
                    onChange={(e) => setSupportNote(e.target.value)}
                    placeholder="Record support intervention, enterprise billing context, or escalation note..."
                    className="w-full rounded-md border border-zinc-300 bg-white p-3 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  />
                  <button
                    type="submit"
                    disabled={busy === 'support-note'}
                    className="inline-flex h-9 items-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {busy === 'support-note' ? 'Logging...' : 'Save Support Note'}
                  </button>
                </form>

                <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Active Support Notes ({data.supportNotes.length})
                    </h3>
                  </div>
                  <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {data.supportNotes.map((n) => (
                      <li key={n.id} className="space-y-1 px-5 py-3.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-zinc-900 dark:text-zinc-100">
                            {n.organizationName}
                          </span>
                          <span className="font-mono text-[10px] uppercase text-zinc-500">
                            {n.category} · {formatDateTime(n.createdAt)}
                          </span>
                        </div>
                        <p className="text-zinc-600 dark:text-zinc-400">{n.note}</p>
                        <p className="font-mono text-[11px] text-zinc-500">By {n.authorEmail}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="rounded-lg border border-zinc-200 bg-white lg:col-span-6 dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Platform Super Admin Audit Log
                  </h2>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.auditLogs.map((log) => (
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
                      <p className="font-mono text-[11px] text-zinc-500">
                        Admin: {log.adminEmail} · Target: {log.targetType}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
