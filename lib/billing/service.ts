/**
 * Server-Only Commercial SaaS Billing, Subscription, Usage Calculation &
 * Webhook Idempotency Service.
 *
 * Security & Integrity Invariants:
 * - Never invents successful payments or fake subscription renewals.
 * - All pricing & limits come from `public.subscription_plans`.
 * - Usage calculations aggregate real tenant records across members, workspaces,
 *   AI executions, module usage events, Vault storage, and Slate Flow runs.
 * - Every billing/subscription transition writes an immutable `billing_audit_logs` record.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { isMigrationPendingError } from '../bi/usage';
import { createAdminSupabaseClient } from '../supabase/admin';
import { SupabaseFoundationError } from '../supabase/errors';
import type { Database } from '../supabase/types';
import {
  getActivePaymentProvider,
  getPaymentProviderStatus,
  type NormalizedWebhookEvent,
} from './providers';
import {
  calculateUsageMeters,
  computeEffectiveEntitlements,
  getPlanIntervalPriceCents,
  validateSubscriptionTransition,
} from './state-machine';
import type {
  BillingAuditLogRecord,
  BillingCheckoutInitResult,
  BillingInterval,
  BillingInvoiceRecord,
  BillingUsageRecord,
  BillingWorkspacePayload,
  EntitlementOverrides,
  ModuleEntitlements,
  OrganizationSubscriptionRecord,
  PaymentProviderKey,
  SubscriptionPlanRecord,
  SubscriptionStatus,
} from './types';

function mapPlan(row: Record<string, unknown>): SubscriptionPlanRecord {
  const mods = (row.module_entitlements_json as Partial<ModuleEntitlements> | null) ?? {};
  return {
    id: String(row.id),
    planKey: String(row.plan_key),
    name: String(row.name),
    description: String(row.description ?? ''),
    isActive: Boolean(row.is_active),
    isPublic: Boolean(row.is_public),
    sortOrder: Number(row.sort_order ?? 100),
    monthlyPriceCents: Number(row.monthly_price_cents ?? 0),
    annualPriceCents: Number(row.annual_price_cents ?? 0),
    currency: String(row.currency ?? 'usd'),
    trialDays: Number(row.trial_days ?? 14),
    maxUsers: Number(row.max_users ?? 10),
    maxWorkspaces: Number(row.max_workspaces ?? 3),
    aiTokensMonthlyLimit: Number(row.ai_tokens_monthly_limit ?? 0),
    aiRequestsMonthlyLimit: Number(row.ai_requests_monthly_limit ?? 0),
    storageLimitMb: Number(row.storage_limit_mb ?? 1024),
    workflowRunsMonthlyLimit: Number(row.workflow_runs_monthly_limit ?? 0),
    moduleEntitlements: {
      vault: mods.vault ?? true,
      scout: mods.scout ?? true,
      signal: mods.signal ?? false,
      pulse: mods.pulse ?? true,
      flow: mods.flow ?? false,
      verify: mods.verify ?? true,
      agents: mods.agents ?? false,
    },
    stripeMonthlyPriceId: (row.stripe_monthly_price_id as string | null) ?? null,
    stripeAnnualPriceId: (row.stripe_annual_price_id as string | null) ?? null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSubscription(
  row: Record<string, unknown>,
  planMap: Map<string, SubscriptionPlanRecord>,
): OrganizationSubscriptionRecord {
  const planId = String(row.plan_id);
  const plan = planMap.get(planId);
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    planId,
    planKey: plan?.planKey ?? 'starter',
    planName: plan?.name ?? 'Starter',
    status: (row.status as SubscriptionStatus) ?? 'trialing',
    billingInterval: (row.billing_interval as BillingInterval) ?? 'monthly',
    providerKey: (row.provider_key as PaymentProviderKey) ?? 'unconfigured',
    providerCustomerId: (row.provider_customer_id as string | null) ?? null,
    providerSubscriptionId: (row.provider_subscription_id as string | null) ?? null,
    trialStartsAt: (row.trial_starts_at as string | null) ?? null,
    trialEndsAt: (row.trial_ends_at as string | null) ?? null,
    currentPeriodStart: String(row.current_period_start),
    currentPeriodEnd: String(row.current_period_end),
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    canceledAt: (row.canceled_at as string | null) ?? null,
    entitlementOverrides: (row.entitlement_overrides_json as EntitlementOverrides | null) ?? {},
    version: Number(row.version ?? 1),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapUsageRecord(row: Record<string, unknown>): BillingUsageRecord {
  const breakdown = (row.source_breakdown_json as Record<string, number> | null) ?? {};
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    periodStart: String(row.period_start),
    periodEnd: String(row.period_end),
    activeUsersCount: Number(row.active_users_count ?? 0),
    workspacesCount: Number(breakdown.workspacesCount ?? 1),
    aiTokensUsed: Number(row.ai_tokens_used ?? 0),
    aiRequestsCount: Number(row.ai_requests_count ?? 0),
    storageUsedMb: Number(row.storage_used_mb ?? 0),
    workflowRunsCount: Number(row.workflow_runs_count ?? 0),
    estimatedAiCostUsd: Number(row.estimated_ai_cost_usd ?? 0),
    sourceBreakdown: breakdown,
    computedAt: String(row.computed_at),
  };
}

function mapInvoice(row: Record<string, unknown>): BillingInvoiceRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    subscriptionId: (row.subscription_id as string | null) ?? null,
    invoiceNumber: String(row.invoice_number),
    providerKey: String(row.provider_key ?? 'unconfigured'),
    providerInvoiceId: (row.provider_invoice_id as string | null) ?? null,
    status: (row.status as BillingInvoiceRecord['status']) ?? 'open',
    billingInterval: (row.billing_interval as BillingInterval) ?? 'monthly',
    amountDueCents: Number(row.amount_due_cents ?? 0),
    amountPaidCents: Number(row.amount_paid_cents ?? 0),
    currency: String(row.currency ?? 'usd'),
    periodStart: String(row.period_start),
    periodEnd: String(row.period_end),
    hostedInvoiceUrl: (row.hosted_invoice_url as string | null) ?? null,
    failureReason: (row.failure_reason as string | null) ?? null,
    issuedAt: String(row.issued_at),
    paidAt: (row.paid_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

function mapBillingAudit(row: Record<string, unknown>): BillingAuditLogRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    subscriptionId: (row.subscription_id as string | null) ?? null,
    actorType: (row.actor_type as BillingAuditLogRecord['actorType']) ?? 'system',
    actorId: (row.actor_id as string | null) ?? null,
    actorLabel: String(row.actor_label ?? 'System'),
    eventType: String(row.event_type),
    previousState: (row.previous_state_json as Record<string, unknown> | null) ?? {},
    newState: (row.new_state_json as Record<string, unknown> | null) ?? {},
    reason: (row.reason as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

export async function writeBillingAuditLog(params: {
  supabase: SupabaseClient;
  organizationId: string;
  subscriptionId: string | null;
  actorType: 'user' | 'webhook' | 'platform_admin' | 'system';
  actorId: string | null;
  actorLabel: string;
  eventType: string;
  previousState: Record<string, unknown>;
  newState: Record<string, unknown>;
  reason?: string | null;
}): Promise<void> {
  try {
    await params.supabase.from('billing_audit_logs').insert({
      organization_id: params.organizationId,
      subscription_id: params.subscriptionId,
      actor_type: params.actorType,
      actor_id: params.actorId,
      actor_label: params.actorLabel,
      event_type: params.eventType,
      previous_state_json: params.previousState,
      new_state_json: params.newState,
      reason: params.reason ?? null,
    });
  } catch {
    // Non-fatal if migration pending
  }
}

/**
 * Calculates live tenant usage directly from authoritative database tables.
 */
export async function computeLiveOrganizationUsage(
  supabase: SupabaseClient,
  organizationId: string,
  periodStartIso?: string,
  periodEndIso?: string,
): Promise<BillingUsageRecord> {
  const now = new Date();
  const periodStart =
    periodStartIso ?? new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const periodEnd =
    periodEndIso ?? new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString();

  const [membersRes, workspacesRes, aiExecRes, modUsageRes, vaultDocsRes, flowRunsRes] =
    await Promise.all([
      supabase
        .from('organization_members')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('status', 'active'),
      supabase
        .from('workspaces')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .is('archived_at', null),
      supabase
        .from('ai_executions')
        .select('total_tokens, estimated_cost_usd')
        .eq('organization_id', organizationId)
        .gte('created_at', periodStart),
      supabase
        .from('module_usage_events')
        .select('module, tokens_used, estimated_cost_usd')
        .eq('organization_id', organizationId)
        .gte('created_at', periodStart),
      supabase
        .from('vault_documents')
        .select('file_size_bytes')
        .eq('organization_id', organizationId),
      supabase
        .from('flow_runs')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .gte('created_at', periodStart),
    ]);

  let aiTokensUsed = 0;
  let aiRequestsCount = 0;
  let estimatedAiCostUsd = 0;
  const sourceBreakdown: Record<string, number> = {};

  if (!aiExecRes.error && Array.isArray(aiExecRes.data)) {
    for (const row of aiExecRes.data as Array<Record<string, unknown>>) {
      aiRequestsCount += 1;
      aiTokensUsed += Number(row.total_tokens ?? 0);
      estimatedAiCostUsd += Number(row.estimated_cost_usd ?? 0);
    }
    sourceBreakdown.ai_core_requests = aiExecRes.data.length;
  }

  if (!modUsageRes.error && Array.isArray(modUsageRes.data)) {
    for (const row of modUsageRes.data as Array<Record<string, unknown>>) {
      const mod = String(row.module ?? 'other');
      sourceBreakdown[`module_${mod}`] = (sourceBreakdown[`module_${mod}`] ?? 0) + 1;
      aiTokensUsed += Number(row.tokens_used ?? 0);
      estimatedAiCostUsd += Number(row.estimated_cost_usd ?? 0);
      aiRequestsCount += 1;
    }
  }

  let totalBytes = 0;
  if (!vaultDocsRes.error && Array.isArray(vaultDocsRes.data)) {
    for (const row of vaultDocsRes.data as Array<Record<string, unknown>>) {
      totalBytes += Number(row.file_size_bytes ?? 0);
    }
  }
  const storageUsedMb = Number((totalBytes / (1024 * 1024)).toFixed(2));
  const activeUsersCount = membersRes.count ?? 0;
  const workspacesCount = workspacesRes.count ?? 0;
  const workflowRunsCount = flowRunsRes.count ?? 0;
  sourceBreakdown.workspacesCount = workspacesCount;

  return {
    id: `live-${organizationId}`,
    organizationId,
    periodStart,
    periodEnd,
    activeUsersCount,
    workspacesCount,
    aiTokensUsed,
    aiRequestsCount,
    storageUsedMb,
    workflowRunsCount,
    estimatedAiCostUsd: Number(estimatedAiCostUsd.toFixed(6)),
    sourceBreakdown,
    computedAt: now.toISOString(),
  };
}

export async function loadBillingWorkspace(
  supabase: SupabaseClient<Database>,
  organizationId: string,
): Promise<BillingWorkspacePayload> {
  const db = supabase as unknown as SupabaseClient;
  const providerStatus = getPaymentProviderStatus();

  const plansRes = await db
    .from('subscription_plans')
    .select('*')
    .order('sort_order', { ascending: true });

  if (plansRes.error) {
    if (isMigrationPendingError(plansRes.error)) {
      return {
        migrationPending: true,
        providerStatus,
        plans: [],
        subscription: null,
        entitlements: null,
        currentUsage: null,
        usageMeters: [],
        usageHistory: [],
        invoices: [],
        auditLogs: [],
      };
    }
    throw new Error(plansRes.error.message);
  }

  const plans = ((plansRes.data ?? []) as Record<string, unknown>[]).map(mapPlan);
  const planMap = new Map(plans.map((p) => [p.id, p]));

  const [subRes, usageHistRes, invoicesRes, auditRes] = await Promise.all([
    db
      .from('organization_subscriptions')
      .select('*')
      .eq('organization_id', organizationId)
      .maybeSingle(),
    db
      .from('billing_usage_records')
      .select('*')
      .eq('organization_id', organizationId)
      .order('computed_at', { ascending: false })
      .limit(12),
    db
      .from('billing_invoices')
      .select('*')
      .eq('organization_id', organizationId)
      .order('issued_at', { ascending: false })
      .limit(24),
    db
      .from('billing_audit_logs')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(30),
  ]);

  const subscription = subRes.data
    ? mapSubscription(subRes.data as Record<string, unknown>, planMap)
    : null;
  const activePlan = subscription
    ? planMap.get(subscription.planId) ?? plans[0] ?? null
    : plans[0] ?? null;

  const entitlements = activePlan
    ? computeEffectiveEntitlements(activePlan, subscription?.entitlementOverrides)
    : null;

  const currentUsage = await computeLiveOrganizationUsage(
    db,
    organizationId,
    subscription?.currentPeriodStart,
    subscription?.currentPeriodEnd,
  );

  const usageMeters = entitlements ? calculateUsageMeters(currentUsage, entitlements) : [];

  return {
    migrationPending: false,
    providerStatus,
    plans,
    subscription,
    entitlements,
    currentUsage,
    usageMeters,
    usageHistory: ((usageHistRes.data ?? []) as Record<string, unknown>[]).map(mapUsageRecord),
    invoices: ((invoicesRes.data ?? []) as Record<string, unknown>[]).map(mapInvoice),
    auditLogs: ((auditRes.data ?? []) as Record<string, unknown>[]).map(mapBillingAudit),
  };
}

/**
 * Starts a database-configured free trial for an organization (strictly once; no fake payment).
 */
export async function startFreeTrialForOrganization(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  userId: string;
  actorLabel: string;
  planKey: string;
  billingInterval: BillingInterval;
}): Promise<OrganizationSubscriptionRecord> {
  const db = params.supabase as unknown as SupabaseClient;

  const { data: planRow, error: planErr } = await db
    .from('subscription_plans')
    .select('*')
    .eq('plan_key', params.planKey)
    .eq('is_active', true)
    .maybeSingle();

  if (planErr || !planRow) {
    throw new SupabaseFoundationError({
      code: 'RESOURCE_NOT_FOUND',
      message: `Subscription plan "${params.planKey}" not found.`,
      publicMessage: 'Selected subscription plan is not available.',
    });
  }
  const plan = mapPlan(planRow as Record<string, unknown>);

  const { data: existingSub } = await db
    .from('organization_subscriptions')
    .select('*')
    .eq('organization_id', params.organizationId)
    .maybeSingle();

  if (existingSub && existingSub.trial_starts_at) {
    throw new SupabaseFoundationError({
      code: 'CONFLICT',
      message: 'Organization has already used its free trial.',
      publicMessage: 'This organization has already used its free trial period.',
    });
  }

  const now = new Date();
  const trialEnds = new Date(now.getTime() + plan.trialDays * 24 * 60 * 60 * 1000);

  const payload = {
    organization_id: params.organizationId,
    plan_id: plan.id,
    status: 'trialing',
    billing_interval: params.billingInterval,
    provider_key: getPaymentProviderStatus().activeProvider,
    trial_starts_at: now.toISOString(),
    trial_ends_at: trialEnds.toISOString(),
    current_period_start: now.toISOString(),
    current_period_end: trialEnds.toISOString(),
    cancel_at_period_end: false,
    updated_at: now.toISOString(),
  };

  const { data: saved, error: saveErr } = existingSub
    ? await db
        .from('organization_subscriptions')
        .update(payload)
        .eq('organization_id', params.organizationId)
        .select('*')
        .single()
    : await db.from('organization_subscriptions').insert(payload).select('*').single();

  if (saveErr || !saved) {
    throw new Error(saveErr?.message ?? 'Unable to initialize free trial.');
  }

  await db
    .from('organizations')
    .update({ plan_tier: plan.planKey })
    .eq('id', params.organizationId);

  const planMap = new Map([[plan.id, plan]]);
  const mapped = mapSubscription(saved as Record<string, unknown>, planMap);

  await writeBillingAuditLog({
    supabase: db,
    organizationId: params.organizationId,
    subscriptionId: mapped.id,
    actorType: 'user',
    actorId: params.userId,
    actorLabel: params.actorLabel,
    eventType: 'subscription.trial_started',
    previousState: existingSub ? { status: existingSub.status } : {},
    newState: {
      planKey: plan.planKey,
      status: 'trialing',
      trialEndsAt: mapped.trialEndsAt,
      billingInterval: params.billingInterval,
    },
    reason: `Started ${plan.trialDays}-day free trial for ${plan.name}.`,
  });

  return mapped;
}

/**
 * Initiates a paid subscription upgrade or interval switch through the payment provider abstraction.
 * CRITICAL: Never marks a subscription `active` or an invoice `paid`.
 * Sets status to `pending_payment` until a cryptographically verified webhook arrives.
 */
export async function initiateSubscriptionCheckout(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  organizationName: string;
  userId: string;
  userEmail: string;
  planKey: string;
  billingInterval: BillingInterval;
  appOrigin: string;
}): Promise<BillingCheckoutInitResult> {
  const db = params.supabase as unknown as SupabaseClient;

  const { data: planRow, error: planErr } = await db
    .from('subscription_plans')
    .select('*')
    .eq('plan_key', params.planKey)
    .eq('is_active', true)
    .maybeSingle();

  if (planErr || !planRow) {
    throw new SupabaseFoundationError({
      code: 'RESOURCE_NOT_FOUND',
      message: `Subscription plan "${params.planKey}" not found.`,
      publicMessage: 'Selected subscription plan is not available.',
    });
  }
  const plan = mapPlan(planRow as Record<string, unknown>);

  const { data: existingSub } = await db
    .from('organization_subscriptions')
    .select('*')
    .eq('organization_id', params.organizationId)
    .maybeSingle();

  const currentStatus = (existingSub?.status as SubscriptionStatus | undefined) ?? 'trialing';
  if (existingSub && currentStatus !== 'pending_payment' && currentStatus !== 'active') {
    const check = validateSubscriptionTransition({
      from: currentStatus,
      to: 'pending_payment',
      actor: 'user',
    });
    if (!check.allowed) {
      throw new SupabaseFoundationError({
        code: 'CONFLICT',
        message: check.reason ?? 'Invalid subscription transition.',
        publicMessage: check.reason ?? 'Invalid subscription transition.',
      });
    }
  }

  const provider = getActivePaymentProvider();
  const checkout = await provider.createCheckoutSession({
    organizationId: params.organizationId,
    organizationName: params.organizationName,
    customerEmail: params.userEmail,
    plan,
    billingInterval: params.billingInterval,
    successUrl: `${params.appOrigin}/command-center/billing?checkout=returned`,
    cancelUrl: `${params.appOrigin}/command-center/billing?checkout=canceled`,
  });

  const now = new Date();
  const periodDays = params.billingInterval === 'annual' ? 365 : 30;
  const periodEnd = new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);
  const nextStatus: SubscriptionStatus =
    currentStatus === 'active' ? 'active' : 'pending_payment';

  const upsertPayload = {
    organization_id: params.organizationId,
    plan_id: plan.id,
    status: nextStatus,
    billing_interval: params.billingInterval,
    provider_key: checkout.providerKey,
    current_period_start: existingSub?.current_period_start ?? now.toISOString(),
    current_period_end: existingSub?.current_period_end ?? periodEnd.toISOString(),
    updated_at: now.toISOString(),
  };

  const { data: savedSub, error: subErr } = existingSub
    ? await db
        .from('organization_subscriptions')
        .update(upsertPayload)
        .eq('organization_id', params.organizationId)
        .select('*')
        .single()
    : await db.from('organization_subscriptions').insert(upsertPayload).select('*').single();

  if (subErr || !savedSub) {
    throw new Error(subErr?.message ?? 'Unable to save pending subscription checkout.');
  }

  const planMap = new Map([[plan.id, plan]]);
  const subscription = mapSubscription(savedSub as Record<string, unknown>, planMap);

  // Create a transparent `pending_payment` invoice record (NEVER `paid`)
  let pendingInvoice: BillingInvoiceRecord | null = null;
  const amountDueCents = getPlanIntervalPriceCents(plan, params.billingInterval);
  const invoiceNumber = `SLATE-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;

  try {
    const admin = createAdminSupabaseClient() as unknown as SupabaseClient;
    const { data: invRow } = await admin
      .from('billing_invoices')
      .insert({
        organization_id: params.organizationId,
        subscription_id: subscription.id,
        invoice_number: invoiceNumber,
        provider_key: checkout.providerKey,
        status: 'pending_payment',
        billing_interval: params.billingInterval,
        amount_due_cents: amountDueCents,
        amount_paid_cents: 0,
        currency: plan.currency,
        period_start: now.toISOString(),
        period_end: periodEnd.toISOString(),
        hosted_invoice_url: checkout.checkoutUrl,
        issued_at: now.toISOString(),
      })
      .select('*')
      .single();
    if (invRow) {
      pendingInvoice = mapInvoice(invRow as Record<string, unknown>);
    }
  } catch {
    // Admin key optional in local dev
  }

  await writeBillingAuditLog({
    supabase: db,
    organizationId: params.organizationId,
    subscriptionId: subscription.id,
    actorType: 'user',
    actorId: params.userId,
    actorLabel: params.userEmail,
    eventType: 'subscription.checkout_initiated',
    previousState: { status: currentStatus },
    newState: {
      planKey: plan.planKey,
      billingInterval: params.billingInterval,
      status: subscription.status,
      providerKey: checkout.providerKey,
      amountDueCents,
    },
    reason: checkout.message,
  });

  return {
    mode: checkout.configured && checkout.checkoutUrl ? 'external_checkout' : 'provider_unconfigured',
    checkoutUrl: checkout.checkoutUrl,
    subscription,
    pendingInvoice,
    message: checkout.message,
  };
}

export async function setSubscriptionCancelAtPeriodEnd(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  userId: string;
  actorLabel: string;
  cancelAtPeriodEnd: boolean;
}): Promise<OrganizationSubscriptionRecord> {
  const db = params.supabase as unknown as SupabaseClient;

  const { data: existing, error: exErr } = await db
    .from('organization_subscriptions')
    .select('*')
    .eq('organization_id', params.organizationId)
    .maybeSingle();

  if (exErr || !existing) {
    throw new SupabaseFoundationError({
      code: 'RESOURCE_NOT_FOUND',
      message: 'No subscription found for this organization.',
      publicMessage: 'No active subscription found for this organization.',
    });
  }

  const { data: updated, error: upErr } = await db
    .from('organization_subscriptions')
    .update({
      cancel_at_period_end: params.cancelAtPeriodEnd,
      updated_at: new Date().toISOString(),
    })
    .eq('organization_id', params.organizationId)
    .select('*')
    .single();

  if (upErr || !updated) {
    throw new Error(upErr?.message ?? 'Unable to update cancellation schedule.');
  }

  const { data: planRow } = await db
    .from('subscription_plans')
    .select('*')
    .eq('id', updated.plan_id)
    .single();

  const planMap = planRow
    ? new Map([[String(planRow.id), mapPlan(planRow as Record<string, unknown>)]])
    : new Map<string, SubscriptionPlanRecord>();
  const mapped = mapSubscription(updated as Record<string, unknown>, planMap);

  await writeBillingAuditLog({
    supabase: db,
    organizationId: params.organizationId,
    subscriptionId: mapped.id,
    actorType: 'user',
    actorId: params.userId,
    actorLabel: params.actorLabel,
    eventType: params.cancelAtPeriodEnd
      ? 'subscription.cancel_scheduled'
      : 'subscription.cancel_reverted',
    previousState: { cancelAtPeriodEnd: Boolean(existing.cancel_at_period_end) },
    newState: { cancelAtPeriodEnd: params.cancelAtPeriodEnd },
  });

  return mapped;
}

export async function recordOrganizationUsageSnapshot(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
}): Promise<BillingUsageRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const live = await computeLiveOrganizationUsage(db, params.organizationId);

  const { data, error } = await db
    .from('billing_usage_records')
    .insert({
      organization_id: params.organizationId,
      period_start: live.periodStart,
      period_end: live.periodEnd,
      active_users_count: live.activeUsersCount,
      ai_tokens_used: live.aiTokensUsed,
      ai_requests_count: live.aiRequestsCount,
      storage_used_mb: live.storageUsedMb,
      workflow_runs_count: live.workflowRunsCount,
      estimated_ai_cost_usd: live.estimatedAiCostUsd,
      source_breakdown_json: live.sourceBreakdown,
      computed_at: live.computedAt,
    })
    .select('*')
    .single();

  if (error || !data) {
    return live;
  }
  return mapUsageRecord(data as Record<string, unknown>);
}

/**
 * Processes a cryptographically verified payment webhook with strict idempotency
 * (`billing_webhook_events.provider_event_id` unique key) and deterministic state transitions.
 */
export async function processVerifiedPaymentWebhook(
  event: NormalizedWebhookEvent,
): Promise<{
  status: 'processed' | 'duplicate_ignored' | 'ignored';
  providerEventId: string;
  eventType: string;
  subscriptionStatus?: SubscriptionStatus;
}> {
  const admin = createAdminSupabaseClient() as unknown as SupabaseClient;

  // 1. Idempotency check: reject duplicate provider_event_id cleanly
  const { data: existingEvent } = await admin
    .from('billing_webhook_events')
    .select('id, processing_status')
    .eq('provider_event_id', event.providerEventId)
    .maybeSingle();

  if (existingEvent) {
    return {
      status: 'duplicate_ignored',
      providerEventId: event.providerEventId,
      eventType: event.eventType,
    };
  }

  // Record receipt atomically before side effects
  const { error: insertErr } = await admin.from('billing_webhook_events').insert({
    provider_key: event.providerKey,
    provider_event_id: event.providerEventId,
    event_type: event.eventType,
    organization_id: event.organizationId,
    signature_verified: true,
    processing_status: 'received',
    payload_sha256: event.payloadSha256,
    payload_json: event.rawPayload,
  });

  if (insertErr) {
    if (insertErr.code === '23505') {
      return {
        status: 'duplicate_ignored',
        providerEventId: event.providerEventId,
        eventType: event.eventType,
      };
    }
    throw new Error(insertErr.message);
  }

  try {
    // Resolve target organization subscription by organizationId or providerSubscriptionId
    let subQuery = admin.from('organization_subscriptions').select('*');
    if (event.organizationId) {
      subQuery = subQuery.eq('organization_id', event.organizationId);
    } else if (event.providerSubscriptionId) {
      subQuery = subQuery.eq('provider_subscription_id', event.providerSubscriptionId);
    } else {
      await admin
        .from('billing_webhook_events')
        .update({
          processing_status: 'ignored',
          error_message: 'No organization_id or provider_subscription_id in event payload.',
          processed_at: new Date().toISOString(),
        })
        .eq('provider_event_id', event.providerEventId);
      return {
        status: 'ignored',
        providerEventId: event.providerEventId,
        eventType: event.eventType,
      };
    }

    const { data: subRow } = await subQuery.maybeSingle();
    const orgId = (subRow?.organization_id as string | undefined) ?? event.organizationId;
    if (!orgId) {
      await admin
        .from('billing_webhook_events')
        .update({
          processing_status: 'ignored',
          processed_at: new Date().toISOString(),
        })
        .eq('provider_event_id', event.providerEventId);
      return {
        status: 'ignored',
        providerEventId: event.providerEventId,
        eventType: event.eventType,
      };
    }

    const currentStatus = (subRow?.status as SubscriptionStatus | undefined) ?? 'pending_payment';
    let targetStatus: SubscriptionStatus = currentStatus;
    let paymentVerified = false;

    if (event.eventType === 'invoice.paid' || event.eventType === 'checkout.session.completed') {
      targetStatus = 'active';
      paymentVerified = true;
    } else if (event.eventType === 'invoice.payment_failed') {
      targetStatus = 'past_due';
    } else if (event.eventType === 'customer.subscription.deleted') {
      targetStatus = 'canceled';
    } else if (event.eventType === 'customer.subscription.updated' && event.rawStatus) {
      if (['active', 'past_due', 'canceled', 'paused', 'trialing'].includes(event.rawStatus)) {
        targetStatus = event.rawStatus as SubscriptionStatus;
        paymentVerified = targetStatus === 'active';
      }
    }

    const transition = validateSubscriptionTransition({
      from: currentStatus,
      to: targetStatus,
      actor: 'webhook',
      paymentVerified,
    });

    if (!transition.allowed && currentStatus !== targetStatus) {
      throw new Error(transition.reason ?? 'Invalid webhook subscription state transition.');
    }

    // Resolve plan if planKey was supplied
    let planId = subRow?.plan_id as string | undefined;
    let resolvedPlanKey = event.planKey ?? null;
    if (event.planKey) {
      const { data: planRow } = await admin
        .from('subscription_plans')
        .select('id, plan_key')
        .eq('plan_key', event.planKey)
        .maybeSingle();
      if (planRow) {
        planId = String(planRow.id);
        resolvedPlanKey = String(planRow.plan_key);
      }
    }
    if (!planId) {
      const { data: defaultPlan } = await admin
        .from('subscription_plans')
        .select('id, plan_key')
        .order('sort_order', { ascending: true })
        .limit(1)
        .single();
      if (!defaultPlan) {
        throw new Error('No subscription plans configured.');
      }
      planId = String(defaultPlan.id);
      resolvedPlanKey = String(defaultPlan.plan_key);
    }

    const now = new Date();
    const patch = {
      organization_id: orgId,
      plan_id: planId,
      status: targetStatus,
      billing_interval: event.billingInterval ?? (subRow?.billing_interval as string) ?? 'monthly',
      provider_key: event.providerKey,
      provider_customer_id: event.providerCustomerId ?? subRow?.provider_customer_id ?? null,
      provider_subscription_id:
        event.providerSubscriptionId ?? subRow?.provider_subscription_id ?? null,
      current_period_start:
        event.periodStart ?? (subRow?.current_period_start as string) ?? now.toISOString(),
      current_period_end:
        event.periodEnd ??
        (subRow?.current_period_end as string) ??
        new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      cancel_at_period_end:
        event.cancelAtPeriodEnd ?? Boolean(subRow?.cancel_at_period_end ?? false),
      canceled_at: targetStatus === 'canceled' ? now.toISOString() : subRow?.canceled_at ?? null,
      version: Number(subRow?.version ?? 0) + 1,
      updated_at: now.toISOString(),
    };

    const { data: savedSub } = subRow
      ? await admin
          .from('organization_subscriptions')
          .update(patch)
          .eq('organization_id', orgId)
          .select('*')
          .single()
      : await admin.from('organization_subscriptions').insert(patch).select('*').single();

    if (resolvedPlanKey) {
      await admin.from('organizations').update({ plan_tier: resolvedPlanKey }).eq('id', orgId);
    }

    // Record real invoice from verified webhook payload
    if (event.eventType === 'invoice.paid' || event.eventType === 'invoice.payment_failed') {
      const invStatus = event.eventType === 'invoice.paid' ? 'paid' : 'failed';
      const invNumber = `INV-${event.providerEventId.slice(-8).toUpperCase()}`;
      await admin.from('billing_invoices').upsert(
        {
          organization_id: orgId,
          subscription_id: savedSub?.id ?? null,
          invoice_number: invNumber,
          provider_key: event.providerKey,
          provider_invoice_id: event.providerInvoiceId ?? `evt_${event.providerEventId}`,
          status: invStatus,
          billing_interval: patch.billing_interval,
          amount_due_cents: event.amountDueCents ?? event.amountPaidCents ?? 0,
          amount_paid_cents: invStatus === 'paid' ? (event.amountPaidCents ?? event.amountDueCents ?? 0) : 0,
          currency: event.currency ?? 'usd',
          period_start: patch.current_period_start,
          period_end: patch.current_period_end,
          hosted_invoice_url: event.hostedInvoiceUrl,
          failure_reason: invStatus === 'failed' ? (event.failureReason ?? 'Payment provider reported failure.') : null,
          issued_at: now.toISOString(),
          paid_at: invStatus === 'paid' ? now.toISOString() : null,
        },
        { onConflict: 'provider_invoice_id' },
      );
    }

    await writeBillingAuditLog({
      supabase: admin,
      organizationId: orgId,
      subscriptionId: (savedSub?.id as string | undefined) ?? null,
      actorType: 'webhook',
      actorId: event.providerEventId,
      actorLabel: `Webhook (${event.providerKey})`,
      eventType: `webhook.${event.eventType}`,
      previousState: { status: currentStatus },
      newState: {
        status: targetStatus,
        providerEventId: event.providerEventId,
        amountPaidCents: event.amountPaidCents,
      },
      reason: `Verified webhook ${event.eventType} applied idempotently.`,
    });

    await admin
      .from('billing_webhook_events')
      .update({
        organization_id: orgId,
        processing_status: 'processed',
        processed_at: now.toISOString(),
      })
      .eq('provider_event_id', event.providerEventId);

    return {
      status: 'processed',
      providerEventId: event.providerEventId,
      eventType: event.eventType,
      subscriptionStatus: targetStatus,
    };
  } catch (err) {
    await admin
      .from('billing_webhook_events')
      .update({
        processing_status: 'failed',
        error_message: err instanceof Error ? err.message : 'Webhook processing failed.',
        processed_at: new Date().toISOString(),
      })
      .eq('provider_event_id', event.providerEventId);
    throw err;
  }
}
