/**
 * Server-Only Platform Super Admin Service.
 *
 * Strictly separated from organization-level permissions.
 * Every caller must first pass `requirePlatformAdminAccess()` on the server.
 * Uses `createSupabaseAdminClient()` ONLY after server-side platform admin verification
 * so cross-tenant analytics, plan configuration, entitlement overrides, and support tools
 * operate cleanly with full audit logging.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { getLiveGeminiApiKey } from '../ai/providers/gemini';
import { isMigrationPendingError } from '../bi/usage';
import { getPaymentProviderStatus } from '../billing/providers';
import { writeBillingAuditLog } from '../billing/service';
import {
  computeEffectiveEntitlements,
  computeMonthlyRecurringRevenueCents,
} from '../billing/state-machine';
import type {
  BillingInterval,
  BillingWebhookEventRecord,
  EntitlementOverrides,
  ModuleEntitlements,
  PlatformAdminAuditRecord,
  PlatformAdminOrganizationRow,
  PlatformAdminRole,
  PlatformAdminUserRow,
  PlatformAdminWorkspacePayload,
  PlatformHealthComponent,
  PlatformSupportNoteRecord,
  SubscriptionPlanRecord,
  SubscriptionStatus,
} from '../billing/types';
import { createAdminSupabaseClient } from '../supabase/admin';
import { checkSupabaseHealth } from '../supabase/health';
import type { PlatformAdminContext } from './platform-auth';

async function recordPlatformAudit(params: {
  adminDb: SupabaseClient;
  admin: PlatformAdminContext;
  action: string;
  targetType: string;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await params.adminDb.from('platform_admin_audit_logs').insert({
      admin_user_id: params.admin.userId,
      admin_email: params.admin.email,
      action: params.action,
      target_type: params.targetType,
      target_id: params.targetId ?? null,
      summary: params.summary,
      metadata_json: params.metadata ?? {},
    });
  } catch {
    // Non-fatal
  }
}

function mapPlanRow(row: Record<string, unknown>): SubscriptionPlanRecord {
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

export async function loadPlatformAdminWorkspace(
  admin: PlatformAdminContext,
): Promise<PlatformAdminWorkspacePayload> {
  const adminDb = createAdminSupabaseClient() as unknown as SupabaseClient;
  const nowIso = new Date().toISOString();
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const [
    healthReport,
    orgsRes,
    profilesRes,
    membersRes,
    workspacesRes,
    plansRes,
    subsRes,
    aiRes,
    vaultRes,
    flowRes,
    intRes,
    webhooksRes,
    notesRes,
    auditRes,
    platformAdminsRes,
  ] = await Promise.all([
    checkSupabaseHealth(),
    adminDb
      .from('organizations')
      .select('id, name, slug, account_type, plan_tier, status, created_at')
      .order('created_at', { ascending: false })
      .limit(200),
    adminDb
      .from('profiles')
      .select('id, email, full_name, created_at, updated_at')
      .order('created_at', { ascending: false })
      .limit(200),
    adminDb.from('organization_members').select('organization_id, user_id, status'),
    adminDb.from('workspaces').select('id, organization_id').is('archived_at', null),
    adminDb.from('subscription_plans').select('*').order('sort_order', { ascending: true }),
    adminDb.from('organization_subscriptions').select('*'),
    adminDb
      .from('ai_executions')
      .select('organization_id, total_tokens')
      .gte('created_at', thirtyDaysAgo),
    adminDb.from('vault_documents').select('organization_id, file_size_bytes'),
    adminDb.from('flow_runs').select('organization_id').gte('created_at', thirtyDaysAgo),
    adminDb.from('organization_integrations').select('*').limit(100),
    adminDb
      .from('billing_webhook_events')
      .select('*')
      .order('received_at', { ascending: false })
      .limit(40),
    adminDb
      .from('platform_support_notes')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40),
    adminDb
      .from('platform_admin_audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50),
    adminDb.from('platform_administrators').select('user_id, admin_role, is_active'),
  ]);

  const migrationPending = Boolean(plansRes.error && isMigrationPendingError(plansRes.error));

  const plans = (
    (!plansRes.error && Array.isArray(plansRes.data) ? plansRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map(mapPlanRow);
  const planById = new Map(plans.map((p) => [p.id, p]));
  const planByKey = new Map(plans.map((p) => [p.planKey, p]));

  const subByOrg = new Map<string, Record<string, unknown>>();
  for (const s of (subsRes.data ?? []) as Array<Record<string, unknown>>) {
    subByOrg.set(String(s.organization_id), s);
  }

  const membersByOrg = new Map<string, number>();
  const orgIdsByUser = new Map<string, string[]>();
  for (const m of (membersRes.data ?? []) as Array<Record<string, unknown>>) {
    if (m.status !== 'active') continue;
    const oid = String(m.organization_id);
    const uid = String(m.user_id);
    membersByOrg.set(oid, (membersByOrg.get(oid) ?? 0) + 1);
    const list = orgIdsByUser.get(uid) ?? [];
    list.push(oid);
    orgIdsByUser.set(uid, list);
  }

  const wsByOrg = new Map<string, number>();
  for (const w of (workspacesRes.data ?? []) as Array<Record<string, unknown>>) {
    const oid = String(w.organization_id);
    wsByOrg.set(oid, (wsByOrg.get(oid) ?? 0) + 1);
  }

  const aiTokensByOrg = new Map<string, number>();
  for (const r of (aiRes.data ?? []) as Array<Record<string, unknown>>) {
    const oid = String(r.organization_id);
    aiTokensByOrg.set(oid, (aiTokensByOrg.get(oid) ?? 0) + Number(r.total_tokens ?? 0));
  }

  const storageBytesByOrg = new Map<string, number>();
  for (const d of (vaultRes.data ?? []) as Array<Record<string, unknown>>) {
    const oid = String(d.organization_id);
    storageBytesByOrg.set(oid, (storageBytesByOrg.get(oid) ?? 0) + Number(d.file_size_bytes ?? 0));
  }

  const flowRunsByOrg = new Map<string, number>();
  for (const f of (flowRes.data ?? []) as Array<Record<string, unknown>>) {
    const oid = String(f.organization_id);
    flowRunsByOrg.set(oid, (flowRunsByOrg.get(oid) ?? 0) + 1);
  }

  const orgNameById = new Map<string, string>();
  const organizations: PlatformAdminOrganizationRow[] = (
    (orgsRes.data ?? []) as Array<Record<string, unknown>>
  ).map((o) => {
    const id = String(o.id);
    const name = String(o.name);
    orgNameById.set(id, name);
    const sub = subByOrg.get(id);
    const plan =
      (sub ? planById.get(String(sub.plan_id)) : undefined) ??
      planByKey.get(String(o.plan_tier ?? 'starter')) ??
      plans[0];
    const subStatus = (sub?.status as SubscriptionStatus | undefined) ?? 'trialing';
    const interval = (sub?.billing_interval as BillingInterval | undefined) ?? 'monthly';
    const overrides = (sub?.entitlement_overrides_json as EntitlementOverrides | null) ?? {};
    const effective = plan ? computeEffectiveEntitlements(plan, overrides) : null;
    const mrrCents = plan ? computeMonthlyRecurringRevenueCents(plan, subStatus, interval) : 0;

    return {
      id,
      name,
      slug: String(o.slug),
      accountType: String(o.account_type ?? 'business'),
      status: o.status === 'suspended' ? 'suspended' : 'active',
      memberCount: membersByOrg.get(id) ?? 0,
      workspaceCount: wsByOrg.get(id) ?? 0,
      planKey: plan?.planKey ?? String(o.plan_tier ?? 'starter'),
      planName: plan?.name ?? 'Starter',
      subscriptionStatus: subStatus,
      billingInterval: interval,
      mrrCents,
      aiTokensUsed: aiTokensByOrg.get(id) ?? 0,
      aiTokensLimit: effective?.aiTokensMonthlyLimit ?? 0,
      storageUsedMb: Number(((storageBytesByOrg.get(id) ?? 0) / (1024 * 1024)).toFixed(2)),
      storageLimitMb: effective?.storageLimitMb ?? 0,
      workflowRunsCount: flowRunsByOrg.get(id) ?? 0,
      entitlementOverrides: overrides,
      trialEndsAt: (sub?.trial_ends_at as string | null) ?? null,
      createdAt: String(o.created_at),
    };
  });

  const adminRoleByUser = new Map<string, PlatformAdminRole>();
  for (const pa of (platformAdminsRes.data ?? []) as Array<Record<string, unknown>>) {
    if (pa.is_active) {
      adminRoleByUser.set(String(pa.user_id), pa.admin_role as PlatformAdminRole);
    }
  }

  const users: PlatformAdminUserRow[] = (
    (profilesRes.data ?? []) as Array<Record<string, unknown>>
  ).map((p) => {
    const id = String(p.id);
    const orgIds = orgIdsByUser.get(id) ?? [];
    return {
      id,
      email: String(p.email ?? ''),
      fullName: (p.full_name as string | null) ?? null,
      organizationsCount: orgIds.length,
      organizationNames: orgIds.map((oid) => orgNameById.get(oid) ?? oid),
      platformAdminRole: adminRoleByUser.get(id) ?? null,
      lastActiveAt: (p.updated_at as string | null) ?? null,
      createdAt: String(p.created_at),
    };
  });

  const mrrCents = organizations.reduce((acc, o) => acc + o.mrrCents, 0);
  const analytics = {
    totalOrganizations: organizations.length,
    activeOrganizations: organizations.filter((o) => o.status === 'active').length,
    suspendedOrganizations: organizations.filter((o) => o.status === 'suspended').length,
    totalUsers: users.length,
    activePaidSubscriptions: organizations.filter((o) => o.subscriptionStatus === 'active').length,
    trialingSubscriptions: organizations.filter((o) => o.subscriptionStatus === 'trialing').length,
    pastDueSubscriptions: organizations.filter((o) => o.subscriptionStatus === 'past_due').length,
    mrrCents,
    arrCents: mrrCents * 12,
    totalAiTokens30d: organizations.reduce((acc, o) => acc + o.aiTokensUsed, 0),
    totalStorageMb: Number(
      organizations.reduce((acc, o) => acc + o.storageUsedMb, 0).toFixed(2),
    ),
    totalWorkflowRuns30d: organizations.reduce((acc, o) => acc + o.workflowRunsCount, 0),
  };

  const payStatus = getPaymentProviderStatus();
  const geminiConfigured = getLiveGeminiApiKey() !== null;

  const systemHealth: PlatformHealthComponent[] = [
    {
      key: 'supabase_db',
      name: 'Supabase PostgreSQL & RLS',
      status:
        healthReport.status === 'healthy'
          ? 'healthy'
          : healthReport.status === 'degraded'
            ? 'degraded'
            : 'unconfigured',
      latencyMs: healthReport.latencyMs ?? null,
      detail: `Auth: ${healthReport.checks.authEndpoint} · Database API: ${healthReport.checks.databaseApi}`,
      checkedAt: nowIso,
    },
    {
      key: 'gemini_ai',
      name: 'Google Gemini AI Provider',
      status: geminiConfigured ? 'healthy' : 'unconfigured',
      latencyMs: null,
      detail: geminiConfigured
        ? 'Live customer Gemini API enabled on server.'
        : 'Live external Gemini API disabled for customer dashboard usage (zero token spend).',
      checkedAt: nowIso,
    },
    {
      key: 'payment_provider',
      name: 'Commercial Billing & Webhooks',
      status: payStatus.stripeConfigured && payStatus.webhookSecretConfigured ? 'healthy' : 'unconfigured',
      latencyMs: null,
      detail: payStatus.stripeConfigured
        ? `Stripe configured · Webhook secret ${payStatus.webhookSecretConfigured ? 'active' : 'missing'}`
        : 'Payment provider keys not configured; webhook endpoint requires signed secret.',
      checkedAt: nowIso,
    },
  ];

  const integrationMonitors = (
    (!intRes.error && Array.isArray(intRes.data) ? intRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((i) => ({
    organizationId: String(i.organization_id),
    organizationName: orgNameById.get(String(i.organization_id)) ?? String(i.organization_id),
    integrationKey: String(i.integration_key),
    displayName: String(i.display_name),
    category: String(i.category),
    status: String(i.status),
    lastCheckedAt: (i.last_checked_at as string | null) ?? null,
    lastError: (i.last_error as string | null) ?? null,
  }));

  const webhookEvents: BillingWebhookEventRecord[] = (
    (!webhooksRes.error && Array.isArray(webhooksRes.data) ? webhooksRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((w) => ({
    id: String(w.id),
    providerKey: String(w.provider_key),
    providerEventId: String(w.provider_event_id),
    eventType: String(w.event_type),
    organizationId: (w.organization_id as string | null) ?? null,
    signatureVerified: Boolean(w.signature_verified),
    processingStatus: (w.processing_status as BillingWebhookEventRecord['processingStatus']) ?? 'received',
    payloadSha256: String(w.payload_sha256 ?? ''),
    errorMessage: (w.error_message as string | null) ?? null,
    receivedAt: String(w.received_at),
    processedAt: (w.processed_at as string | null) ?? null,
  }));

  const supportNotes: PlatformSupportNoteRecord[] = (
    (!notesRes.error && Array.isArray(notesRes.data) ? notesRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((n) => ({
    id: String(n.id),
    organizationId: String(n.organization_id),
    organizationName: orgNameById.get(String(n.organization_id)) ?? String(n.organization_id),
    authorEmail: String(n.author_email),
    category: (n.category as PlatformSupportNoteRecord['category']) ?? 'support',
    note: String(n.note),
    resolved: Boolean(n.resolved),
    createdAt: String(n.created_at),
  }));

  const auditLogs: PlatformAdminAuditRecord[] = (
    (!auditRes.error && Array.isArray(auditRes.data) ? auditRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((a) => ({
    id: String(a.id),
    adminEmail: String(a.admin_email),
    action: String(a.action),
    targetType: String(a.target_type),
    targetId: (a.target_id as string | null) ?? null,
    summary: String(a.summary),
    createdAt: String(a.created_at),
  }));

  return {
    migrationPending,
    currentAdmin: admin,
    analytics,
    organizations,
    users,
    plans,
    systemHealth,
    integrationMonitors,
    webhookEvents,
    supportNotes,
    auditLogs,
  };
}

export async function platformUpsertPlan(params: {
  admin: PlatformAdminContext;
  planKey: string;
  name: string;
  description: string;
  isActive: boolean;
  isPublic: boolean;
  monthlyPriceCents: number;
  annualPriceCents: number;
  trialDays: number;
  maxUsers: number;
  maxWorkspaces: number;
  aiTokensMonthlyLimit: number;
  aiRequestsMonthlyLimit: number;
  storageLimitMb: number;
  workflowRunsMonthlyLimit: number;
  moduleEntitlements: ModuleEntitlements;
  stripeMonthlyPriceId?: string | null;
  stripeAnnualPriceId?: string | null;
}): Promise<SubscriptionPlanRecord> {
  const adminDb = createAdminSupabaseClient() as unknown as SupabaseClient;
  const now = new Date().toISOString();

  const { data, error } = await adminDb
    .from('subscription_plans')
    .upsert(
      {
        plan_key: params.planKey.toLowerCase(),
        name: params.name,
        description: params.description,
        is_active: params.isActive,
        is_public: params.isPublic,
        monthly_price_cents: params.monthlyPriceCents,
        annual_price_cents: params.annualPriceCents,
        trial_days: params.trialDays,
        max_users: params.maxUsers,
        max_workspaces: params.maxWorkspaces,
        ai_tokens_monthly_limit: params.aiTokensMonthlyLimit,
        ai_requests_monthly_limit: params.aiRequestsMonthlyLimit,
        storage_limit_mb: params.storageLimitMb,
        workflow_runs_monthly_limit: params.workflowRunsMonthlyLimit,
        module_entitlements_json: params.moduleEntitlements,
        stripe_monthly_price_id: params.stripeMonthlyPriceId ?? null,
        stripe_annual_price_id: params.stripeAnnualPriceId ?? null,
        updated_at: now,
      },
      { onConflict: 'plan_key' },
    )
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to save subscription plan.');
  }

  await recordPlatformAudit({
    adminDb,
    admin: params.admin,
    action: 'plan.upserted',
    targetType: 'subscription_plan',
    targetId: String(data.id),
    summary: `Configured plan "${params.name}" (${params.planKey}) at $${(params.monthlyPriceCents / 100).toFixed(0)}/mo.`,
  });

  return mapPlanRow(data as Record<string, unknown>);
}

export async function platformUpdateOrganizationControl(params: {
  admin: PlatformAdminContext;
  organizationId: string;
  orgStatus?: 'active' | 'suspended';
  planKey?: string;
  subscriptionStatus?: SubscriptionStatus;
  billingInterval?: BillingInterval;
  entitlementOverrides?: EntitlementOverrides;
  reason?: string;
}): Promise<void> {
  const adminDb = createAdminSupabaseClient() as unknown as SupabaseClient;
  const now = new Date().toISOString();

  if (params.orgStatus) {
    await adminDb
      .from('organizations')
      .update({ status: params.orgStatus })
      .eq('id', params.organizationId);
  }

  if (
    params.planKey ||
    params.subscriptionStatus ||
    params.billingInterval ||
    params.entitlementOverrides
  ) {
    const { data: existingSub } = await adminDb
      .from('organization_subscriptions')
      .select('*')
      .eq('organization_id', params.organizationId)
      .maybeSingle();

    let planId = existingSub?.plan_id as string | undefined;
    if (params.planKey) {
      const { data: planRow, error: pErr } = await adminDb
        .from('subscription_plans')
        .select('id, plan_key')
        .eq('plan_key', params.planKey)
        .single();
      if (pErr || !planRow) {
        throw new Error(`Plan "${params.planKey}" not found.`);
      }
      planId = String(planRow.id);
      await adminDb
        .from('organizations')
        .update({ plan_tier: params.planKey })
        .eq('id', params.organizationId);
    }

    if (!planId) {
      const { data: firstPlan } = await adminDb
        .from('subscription_plans')
        .select('id')
        .order('sort_order', { ascending: true })
        .limit(1)
        .single();
      if (!firstPlan) {
        throw new Error('No subscription plans configured in database.');
      }
      planId = String(firstPlan.id);
    }

    const patch = {
      organization_id: params.organizationId,
      plan_id: planId,
      status: params.subscriptionStatus ?? (existingSub?.status as string) ?? 'trialing',
      billing_interval:
        params.billingInterval ?? (existingSub?.billing_interval as string) ?? 'monthly',
      entitlement_overrides_json:
        params.entitlementOverrides ??
        (existingSub?.entitlement_overrides_json as Record<string, unknown>) ??
        {},
      updated_at: now,
    };

    const { data: savedSub } = existingSub
      ? await adminDb
          .from('organization_subscriptions')
          .update(patch)
          .eq('organization_id', params.organizationId)
          .select('*')
          .single()
      : await adminDb.from('organization_subscriptions').insert(patch).select('*').single();

    await writeBillingAuditLog({
      supabase: adminDb,
      organizationId: params.organizationId,
      subscriptionId: (savedSub?.id as string | undefined) ?? null,
      actorType: 'platform_admin',
      actorId: params.admin.userId,
      actorLabel: params.admin.email,
      eventType: 'platform_admin.subscription_updated',
      previousState: {
        status: existingSub?.status ?? null,
        entitlementOverrides: existingSub?.entitlement_overrides_json ?? {},
      },
      newState: {
        planKey: params.planKey ?? null,
        status: patch.status,
        entitlementOverrides: patch.entitlement_overrides_json,
      },
      reason: params.reason ?? 'Updated via Platform Super Admin console.',
    });
  }

  await recordPlatformAudit({
    adminDb,
    admin: params.admin,
    action: 'organization.updated',
    targetType: 'organization',
    targetId: params.organizationId,
    summary: `Updated organization controls (status=${params.orgStatus ?? 'unchanged'}, plan=${params.planKey ?? 'unchanged'}, subStatus=${params.subscriptionStatus ?? 'unchanged'}).`,
    metadata: { reason: params.reason ?? null },
  });
}

export async function platformCreateSupportNote(params: {
  admin: PlatformAdminContext;
  organizationId: string;
  category: PlatformSupportNoteRecord['category'];
  note: string;
}): Promise<PlatformSupportNoteRecord> {
  const adminDb = createAdminSupabaseClient() as unknown as SupabaseClient;
  const { data, error } = await adminDb
    .from('platform_support_notes')
    .insert({
      organization_id: params.organizationId,
      author_user_id: params.admin.userId,
      author_email: params.admin.email,
      category: params.category,
      note: params.note,
      resolved: false,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to save support note.');
  }

  await recordPlatformAudit({
    adminDb,
    admin: params.admin,
    action: 'support_note.created',
    targetType: 'organization',
    targetId: params.organizationId,
    summary: `Added ${params.category} support note for organization.`,
  });

  return {
    id: String(data.id),
    organizationId: String(data.organization_id),
    organizationName: String(data.organization_id),
    authorEmail: String(data.author_email),
    category: data.category as PlatformSupportNoteRecord['category'],
    note: String(data.note),
    resolved: Boolean(data.resolved),
    createdAt: String(data.created_at),
  };
}
