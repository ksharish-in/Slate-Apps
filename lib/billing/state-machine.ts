/**
 * Pure Deterministic Subscription State Machine, Entitlement Calculator,
 * and Usage Meter Evaluator for Slate AI Commercial SaaS.
 *
 * Security & Commercial Integrity Invariants:
 * - Never fabricates successful payments or subscription renewals.
 * - Transitions to `active` from `trialing` / `pending_payment` / `past_due`
 *   require an authorized payment webhook (`webhook`) or explicit platform billing admin override.
 * - Normal org users can only start a free trial (once), request checkout (`pending_payment`),
 *   or schedule cancellation at period end.
 */

import type {
  BillingInterval,
  BillingUsageRecord,
  EffectiveEntitlements,
  EntitlementOverrides,
  ModuleKey,
  OrganizationSubscriptionRecord,
  SubscriptionPlanRecord,
  SubscriptionStatus,
  UsageMeterItem,
} from './types';

export type SubscriptionTransitionActor = 'user' | 'webhook' | 'platform_admin' | 'system';

const ALLOWED_TRANSITIONS: Record<SubscriptionStatus, ReadonlySet<SubscriptionStatus>> = {
  trialing: new Set<SubscriptionStatus>([
    'pending_payment',
    'active',
    'canceled',
    'expired',
    'paused',
  ]),
  pending_payment: new Set<SubscriptionStatus>(['active', 'past_due', 'canceled', 'expired']),
  active: new Set<SubscriptionStatus>(['active', 'past_due', 'canceled', 'paused']),
  past_due: new Set<SubscriptionStatus>(['active', 'canceled', 'paused', 'expired']),
  paused: new Set<SubscriptionStatus>(['active', 'canceled']),
  canceled: new Set<SubscriptionStatus>(['pending_payment', 'active']),
  expired: new Set<SubscriptionStatus>(['pending_payment', 'active']),
};

export interface TransitionValidationResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Validates whether a subscription state transition is permitted for the given actor.
 * Critically prevents browser users from self-activating paid subscriptions without payment.
 */
export function validateSubscriptionTransition(params: {
  from: SubscriptionStatus;
  to: SubscriptionStatus;
  actor: SubscriptionTransitionActor;
  paymentVerified?: boolean;
}): TransitionValidationResult {
  const { from, to, actor, paymentVerified = false } = params;

  if (!ALLOWED_TRANSITIONS[from]?.has(to)) {
    return {
      allowed: false,
      reason: `Transition from "${from}" to "${to}" is not permitted by subscription lifecycle policy.`,
    };
  }

  // Only verified payment webhooks or platform admins can activate a paid subscription
  if (to === 'active') {
    if (actor === 'user') {
      return {
        allowed: false,
        reason:
          'Organization users cannot self-activate paid subscriptions without a verified payment provider webhook.',
      };
    }
    if (actor === 'webhook' && !paymentVerified) {
      return {
        allowed: false,
        reason: 'Webhook transition to "active" requires a verified payment event.',
      };
    }
  }

  // Only verified webhooks or platform admins can mark a subscription past_due
  if (to === 'past_due' && actor === 'user') {
    return {
      allowed: false,
      reason: 'Only payment provider webhooks or platform administrators can transition to past_due.',
    };
  }

  return { allowed: true };
}

/**
 * Computes effective entitlements by merging database-backed plan defaults
 * with any platform-admin per-organization entitlement overrides.
 */
export function computeEffectiveEntitlements(
  plan: SubscriptionPlanRecord,
  overrides: EntitlementOverrides | null | undefined,
): EffectiveEntitlements {
  const ov = overrides ?? {};
  const hasModuleOverrides = Boolean(ov.modules && Object.keys(ov.modules).length > 0);
  const hasNumericOverrides =
    ov.maxUsers !== undefined ||
    ov.maxWorkspaces !== undefined ||
    ov.aiTokensMonthlyLimit !== undefined ||
    ov.aiRequestsMonthlyLimit !== undefined ||
    ov.storageLimitMb !== undefined ||
    ov.workflowRunsMonthlyLimit !== undefined;

  return {
    maxUsers: ov.maxUsers ?? plan.maxUsers,
    maxWorkspaces: ov.maxWorkspaces ?? plan.maxWorkspaces,
    aiTokensMonthlyLimit: ov.aiTokensMonthlyLimit ?? plan.aiTokensMonthlyLimit,
    aiRequestsMonthlyLimit: ov.aiRequestsMonthlyLimit ?? plan.aiRequestsMonthlyLimit,
    storageLimitMb: ov.storageLimitMb ?? plan.storageLimitMb,
    workflowRunsMonthlyLimit: ov.workflowRunsMonthlyLimit ?? plan.workflowRunsMonthlyLimit,
    modules: {
      vault: ov.modules?.vault ?? plan.moduleEntitlements.vault,
      scout: ov.modules?.scout ?? plan.moduleEntitlements.scout,
      signal: ov.modules?.signal ?? plan.moduleEntitlements.signal,
      pulse: ov.modules?.pulse ?? plan.moduleEntitlements.pulse,
      flow: ov.modules?.flow ?? plan.moduleEntitlements.flow,
      verify: ov.modules?.verify ?? plan.moduleEntitlements.verify,
      agents: ov.modules?.agents ?? plan.moduleEntitlements.agents,
    },
    hasOverrides: hasModuleOverrides || hasNumericOverrides,
  };
}

/**
 * Checks whether an organization's subscription status and effective entitlements
 * permit access to a given module.
 */
export function isModuleEntitled(
  subscription: Pick<OrganizationSubscriptionRecord, 'status'> | null,
  entitlements: EffectiveEntitlements | null,
  moduleKey: ModuleKey,
): { entitled: boolean; reason?: string } {
  if (!subscription || !entitlements) {
    return { entitled: false, reason: 'No active subscription or trial is configured.' };
  }
  if (subscription.status === 'canceled' || subscription.status === 'expired' || subscription.status === 'paused') {
    return {
      entitled: false,
      reason: `Subscription is currently ${subscription.status}. Renew or reactivate to restore module access.`,
    };
  }
  if (!entitlements.modules[moduleKey]) {
    return {
      entitled: false,
      reason: `Module "${moduleKey}" is not included in the current subscription plan.`,
    };
  }
  return { entitled: true };
}

function buildMeter(
  key: UsageMeterItem['key'],
  label: string,
  used: number,
  limit: number,
  unit: string,
): UsageMeterItem {
  const safeUsed = Math.max(0, Number.isFinite(used) ? used : 0);
  const safeLimit = Math.max(0, Number.isFinite(limit) ? limit : 0);
  const pct =
    safeLimit === 0
      ? safeUsed > 0
        ? 100
        : 0
      : Math.min(999, Math.round((safeUsed / safeLimit) * 1000) / 10);

  let status: UsageMeterItem['status'] = 'ok';
  if (safeLimit > 0 && safeUsed > safeLimit) {
    status = 'exceeded';
  } else if (safeLimit === 0 && safeUsed > 0) {
    status = 'exceeded';
  } else if (pct >= 80) {
    status = 'warning';
  }

  return {
    key,
    label,
    used: safeUsed,
    limit: safeLimit,
    unit,
    utilizationPct: pct,
    status,
  };
}

/**
 * Evaluates current metered usage against effective plan entitlements.
 */
export function calculateUsageMeters(
  usage: BillingUsageRecord,
  entitlements: EffectiveEntitlements,
): UsageMeterItem[] {
  return [
    buildMeter('users', 'Seats / Active Users', usage.activeUsersCount, entitlements.maxUsers, 'users'),
    buildMeter('workspaces', 'Workspaces', usage.workspacesCount, entitlements.maxWorkspaces, 'workspaces'),
    buildMeter('ai_tokens', 'AI Tokens (Monthly)', usage.aiTokensUsed, entitlements.aiTokensMonthlyLimit, 'tokens'),
    buildMeter('ai_requests', 'AI Requests (Monthly)', usage.aiRequestsCount, entitlements.aiRequestsMonthlyLimit, 'requests'),
    buildMeter('storage_mb', 'Vault Storage', Number(usage.storageUsedMb.toFixed(2)), entitlements.storageLimitMb, 'MB'),
    buildMeter('workflow_runs', 'Workflow Executions (Monthly)', usage.workflowRunsCount, entitlements.workflowRunsMonthlyLimit, 'runs'),
  ];
}

/**
 * Computes Monthly Recurring Revenue (in cents) strictly from active paid subscriptions.
 * Trials, pending_payment, canceled, paused, and expired subscriptions contribute 0 MRR.
 */
export function computeMonthlyRecurringRevenueCents(
  plan: Pick<SubscriptionPlanRecord, 'monthlyPriceCents' | 'annualPriceCents'>,
  status: SubscriptionStatus,
  interval: BillingInterval,
): number {
  if (status !== 'active') {
    return 0;
  }
  return interval === 'annual' ? Math.round(plan.annualPriceCents / 12) : plan.monthlyPriceCents;
}

/**
 * Calculates the configured billable amount (in cents) for a plan & billing interval.
 */
export function getPlanIntervalPriceCents(
  plan: Pick<SubscriptionPlanRecord, 'monthlyPriceCents' | 'annualPriceCents'>,
  interval: BillingInterval,
): number {
  return interval === 'annual' ? plan.annualPriceCents : plan.monthlyPriceCents;
}
