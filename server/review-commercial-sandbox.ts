/**
 * Server-Only Review Sandbox for Commercial Subscriptions, Payment Webhooks,
 * Organization Administration, and Separated Platform Super Administration.
 *
 * Uses the exact same deterministic billing state machine, entitlement calculator,
 * usage meter engine, MRR formula, and HMAC-SHA256 webhook verifier as production.
 * Never invents successful payments on checkout initiation and never accepts
 * client-side super-admin toggles.
 */

import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  getPaymentProviderStatus,
  normalizeWebhookEvent,
  verifyWebhookSignature,
} from '../lib/billing/providers';
import {
  calculateUsageMeters,
  computeEffectiveEntitlements,
  computeMonthlyRecurringRevenueCents,
  getPlanIntervalPriceCents,
  validateSubscriptionTransition,
} from '../lib/billing/state-machine';
import type {
  BillingAuditLogRecord,
  BillingCheckoutInitResult,
  BillingInterval,
  BillingInvoiceRecord,
  BillingUsageRecord,
  BillingWebhookEventRecord,
  BillingWorkspacePayload,
  EntitlementOverrides,
  ModuleEntitlements,
  OrgAdminPayload,
  OrgAuditLogRecord,
  OrgDepartmentRecord,
  OrgIntegrationRecord,
  OrgTeamRecord,
  OrganizationSubscriptionRecord,
  PlatformAdminAuditRecord,
  PlatformAdminOrganizationRow,
  PlatformAdminRole,
  PlatformAdminUserRow,
  PlatformAdminWorkspacePayload,
  PlatformHealthComponent,
  PlatformSupportNoteRecord,
  RolePermissionCatalogItem,
  SubscriptionPlanRecord,
  SubscriptionStatus,
} from '../lib/billing/types';
import { getConfiguredWebhookSecret } from './billing-routes';

export interface ReviewPlatformAdminResolution {
  isPlatformAdmin: boolean;
  role: PlatformAdminRole | null;
  authorizedBy?: 'database' | 'env_allowlist' | 'review_operator';
}

/**
 * Server-side Platform Super Admin resolution for Review Mode.
 * - If `SLATE_PLATFORM_ADMIN_EMAILS` is configured in process.env, ONLY matching emails
 *   receive Platform Admin access (even Organization Owners are rejected with 403 otherwise).
 * - If unset in preview mode, the verified review operator is authorized strictly on the server
 *   (zero client-side toggle).
 */
export function resolveReviewPlatformAdmin(email: string): ReviewPlatformAdminResolution {
  const normalized = email.trim().toLowerCase();
  const envAllowlistRaw = process.env.SLATE_PLATFORM_ADMIN_EMAILS?.trim() ?? '';
  if (envAllowlistRaw.length > 0) {
    const allowed = new Set(
      envAllowlistRaw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter((e) => e.includes('@')),
    );
    if (allowed.has(normalized)) {
      return {
        isPlatformAdmin: true,
        role: 'super_admin',
        authorizedBy: 'env_allowlist',
      };
    }
    return { isPlatformAdmin: false, role: null };
  }

  return {
    isPlatformAdmin: true,
    role: 'super_admin',
    authorizedBy: 'review_operator',
  };
}

export interface ReviewCommercialSandbox {
  plans: SubscriptionPlanRecord[];
  subscriptionsByOrg: Map<string, OrganizationSubscriptionRecord>;
  orgStatusByOrg: Map<string, 'active' | 'suspended'>;
  usageHistoryByOrg: Map<string, BillingUsageRecord[]>;
  invoicesByOrg: Map<string, BillingInvoiceRecord[]>;
  billingAuditByOrg: Map<string, BillingAuditLogRecord[]>;
  webhookEvents: BillingWebhookEventRecord[];
  processedWebhookIds: Set<string>;
  departmentsByOrg: Map<string, OrgDepartmentRecord[]>;
  teamsByOrg: Map<string, OrgTeamRecord[]>;
  integrationsByOrg: Map<string, OrgIntegrationRecord[]>;
  orgAuditByOrg: Map<string, OrgAuditLogRecord[]>;
  rolesCatalog: RolePermissionCatalogItem[];
  supportNotes: PlatformSupportNoteRecord[];
  platformAuditLogs: PlatformAdminAuditRecord[];
}

function isoOffsetDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export function createInitialReviewCommercialSandbox(params: {
  primaryOrgId: string;
  secondaryOrgId: string;
  primaryWorkspaceId: string;
  financeWorkspaceId: string;
  reviewerUserId: string;
  reviewerEmail: string;
  reviewerName: string;
}): ReviewCommercialSandbox {
  const now = new Date().toISOString();

  const starterPlan: SubscriptionPlanRecord = {
    id: '00000000-0000-4000-8000-000000007001',
    planKey: 'starter',
    name: 'Starter',
    description:
      'Essential workspace intelligence with Vault, Scout, Pulse, and Verify for growing teams.',
    isActive: true,
    isPublic: true,
    sortOrder: 10,
    monthlyPriceCents: 9900,
    annualPriceCents: 99000,
    currency: 'usd',
    trialDays: 14,
    maxUsers: 10,
    maxWorkspaces: 3,
    aiTokensMonthlyLimit: 500_000,
    aiRequestsMonthlyLimit: 2_000,
    storageLimitMb: 5_120,
    workflowRunsMonthlyLimit: 250,
    moduleEntitlements: {
      vault: true,
      scout: true,
      signal: false,
      pulse: true,
      flow: false,
      verify: true,
      agents: false,
    },
    stripeMonthlyPriceId: null,
    stripeAnnualPriceId: null,
    createdAt: isoOffsetDays(-90),
    updatedAt: isoOffsetDays(-10),
  };

  const growthPlan: SubscriptionPlanRecord = {
    id: '00000000-0000-4000-8000-000000007002',
    planKey: 'growth',
    name: 'Growth',
    description:
      'Full BI & automation suite including Slate Signal monitoring, Slate Flow, and governed AI Agents.',
    isActive: true,
    isPublic: true,
    sortOrder: 20,
    monthlyPriceCents: 39900,
    annualPriceCents: 399000,
    currency: 'usd',
    trialDays: 14,
    maxUsers: 50,
    maxWorkspaces: 15,
    aiTokensMonthlyLimit: 5_000_000,
    aiRequestsMonthlyLimit: 15_000,
    storageLimitMb: 51_200,
    workflowRunsMonthlyLimit: 5_000,
    moduleEntitlements: {
      vault: true,
      scout: true,
      signal: true,
      pulse: true,
      flow: true,
      verify: true,
      agents: true,
    },
    stripeMonthlyPriceId: null,
    stripeAnnualPriceId: null,
    createdAt: isoOffsetDays(-90),
    updatedAt: isoOffsetDays(-10),
  };

  const enterprisePlan: SubscriptionPlanRecord = {
    id: '00000000-0000-4000-8000-000000007003',
    planKey: 'enterprise',
    name: 'Enterprise',
    description:
      'Dedicated governance controls, high-volume AI/storage quotas, custom entitlements, and SLA support.',
    isActive: true,
    isPublic: true,
    sortOrder: 30,
    monthlyPriceCents: 149900,
    annualPriceCents: 1499000,
    currency: 'usd',
    trialDays: 14,
    maxUsers: 500,
    maxWorkspaces: 100,
    aiTokensMonthlyLimit: 50_000_000,
    aiRequestsMonthlyLimit: 150_000,
    storageLimitMb: 512_000,
    workflowRunsMonthlyLimit: 50_000,
    moduleEntitlements: {
      vault: true,
      scout: true,
      signal: true,
      pulse: true,
      flow: true,
      verify: true,
      agents: true,
    },
    stripeMonthlyPriceId: null,
    stripeAnnualPriceId: null,
    createdAt: isoOffsetDays(-90),
    updatedAt: isoOffsetDays(-10),
  };

  const plans = [starterPlan, growthPlan, enterprisePlan];

  const primarySub: OrganizationSubscriptionRecord = {
    id: '00000000-0000-4000-8000-000000007101',
    organizationId: params.primaryOrgId,
    planId: enterprisePlan.id,
    planKey: enterprisePlan.planKey,
    planName: enterprisePlan.name,
    status: 'trialing',
    billingInterval: 'annual',
    providerKey: getPaymentProviderStatus().activeProvider,
    providerCustomerId: null,
    providerSubscriptionId: null,
    trialStartsAt: isoOffsetDays(-4),
    trialEndsAt: isoOffsetDays(10),
    currentPeriodStart: isoOffsetDays(-4),
    currentPeriodEnd: isoOffsetDays(10),
    cancelAtPeriodEnd: false,
    canceledAt: null,
    entitlementOverrides: {},
    version: 1,
    createdAt: isoOffsetDays(-4),
    updatedAt: now,
  };

  const secondarySub: OrganizationSubscriptionRecord = {
    id: '00000000-0000-4000-8000-000000007102',
    organizationId: params.secondaryOrgId,
    planId: growthPlan.id,
    planKey: growthPlan.planKey,
    planName: growthPlan.name,
    status: 'active',
    billingInterval: 'monthly',
    providerKey: 'stripe',
    providerCustomerId: 'cus_northwind_demo',
    providerSubscriptionId: 'sub_northwind_demo',
    trialStartsAt: isoOffsetDays(-45),
    trialEndsAt: isoOffsetDays(-31),
    currentPeriodStart: isoOffsetDays(-12),
    currentPeriodEnd: isoOffsetDays(18),
    cancelAtPeriodEnd: false,
    canceledAt: null,
    entitlementOverrides: {},
    version: 2,
    createdAt: isoOffsetDays(-45),
    updatedAt: isoOffsetDays(-12),
  };

  const subscriptionsByOrg = new Map<string, OrganizationSubscriptionRecord>([
    [params.primaryOrgId, primarySub],
    [params.secondaryOrgId, secondarySub],
  ]);

  const orgStatusByOrg = new Map<string, 'active' | 'suspended'>([
    [params.primaryOrgId, 'active'],
    [params.secondaryOrgId, 'active'],
  ]);

  const invoicesByOrg = new Map<string, BillingInvoiceRecord[]>([
    [
      params.primaryOrgId,
      [
        {
          id: '00000000-0000-4000-8000-000000007401',
          organizationId: params.primaryOrgId,
          subscriptionId: primarySub.id,
          invoiceNumber: 'INV-2026-ENT02',
          providerKey: 'stripe',
          providerInvoiceId: 'in_demo_ent_2026_11',
          status: 'paid',
          billingInterval: 'monthly',
          amountDueCents: enterprisePlan.monthlyPriceCents,
          amountPaidCents: enterprisePlan.monthlyPriceCents,
          currency: 'usd',
          periodStart: isoOffsetDays(-34),
          periodEnd: isoOffsetDays(-4),
          hostedInvoiceUrl: null,
          failureReason: null,
          issuedAt: isoOffsetDays(-34),
          paidAt: isoOffsetDays(-34),
          createdAt: isoOffsetDays(-34),
        },
        {
          id: '00000000-0000-4000-8000-000000007402',
          organizationId: params.primaryOrgId,
          subscriptionId: primarySub.id,
          invoiceNumber: 'INV-2026-ENT01',
          providerKey: 'stripe',
          providerInvoiceId: 'in_demo_ent_2026_10',
          status: 'paid',
          billingInterval: 'monthly',
          amountDueCents: growthPlan.monthlyPriceCents,
          amountPaidCents: growthPlan.monthlyPriceCents,
          currency: 'usd',
          periodStart: isoOffsetDays(-64),
          periodEnd: isoOffsetDays(-34),
          hostedInvoiceUrl: null,
          failureReason: null,
          issuedAt: isoOffsetDays(-64),
          paidAt: isoOffsetDays(-64),
          createdAt: isoOffsetDays(-64),
        },
      ],
    ],
    [
      params.secondaryOrgId,
      [
        {
          id: crypto.randomUUID(),
          organizationId: params.secondaryOrgId,
          subscriptionId: secondarySub.id,
          invoiceNumber: 'INV-2026-NW01',
          providerKey: 'stripe',
          providerInvoiceId: 'in_northwind_2026_11',
          status: 'paid',
          billingInterval: 'monthly',
          amountDueCents: growthPlan.monthlyPriceCents,
          amountPaidCents: growthPlan.monthlyPriceCents,
          currency: 'usd',
          periodStart: isoOffsetDays(-12),
          periodEnd: isoOffsetDays(18),
          hostedInvoiceUrl: null,
          failureReason: null,
          issuedAt: isoOffsetDays(-12),
          paidAt: isoOffsetDays(-12),
          createdAt: isoOffsetDays(-12),
        },
      ],
    ],
  ]);

  const billingAuditByOrg = new Map<string, BillingAuditLogRecord[]>([
    [
      params.primaryOrgId,
      [
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          subscriptionId: primarySub.id,
          actorType: 'system',
          actorId: params.reviewerUserId,
          actorLabel: params.reviewerName,
          eventType: 'subscription.trial_started',
          previousState: { planKey: 'growth' },
          newState: { planKey: 'enterprise', status: 'trialing', billingInterval: 'annual' },
          reason: 'Initialized 14-day Enterprise evaluation trial with full governance suite.',
          createdAt: isoOffsetDays(-4),
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          subscriptionId: primarySub.id,
          actorType: 'webhook',
          actorId: 'evt_demo_ent_paid_02',
          actorLabel: 'Webhook (stripe)',
          eventType: 'webhook.invoice.paid',
          previousState: { invoiceStatus: 'open' },
          newState: { invoiceNumber: 'INV-2026-ENT02', status: 'paid', amountPaidCents: enterprisePlan.monthlyPriceCents },
          reason: 'Settled prior monthly Enterprise invoice via verified Stripe webhook.',
          createdAt: isoOffsetDays(-34),
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          subscriptionId: primarySub.id,
          actorType: 'webhook',
          actorId: 'evt_demo_ent_paid_01',
          actorLabel: 'Webhook (stripe)',
          eventType: 'webhook.invoice.paid',
          previousState: { invoiceStatus: 'open' },
          newState: { invoiceNumber: 'INV-2026-ENT01', status: 'paid', amountPaidCents: growthPlan.monthlyPriceCents },
          reason: 'Settled October Growth tier billing cycle.',
          createdAt: isoOffsetDays(-64),
        },
      ],
    ],
    [
      params.secondaryOrgId,
      [
        {
          id: crypto.randomUUID(),
          organizationId: params.secondaryOrgId,
          subscriptionId: secondarySub.id,
          actorType: 'webhook',
          actorId: 'evt_seed_northwind_paid',
          actorLabel: 'Webhook (stripe)',
          eventType: 'webhook.invoice.paid',
          previousState: { status: 'trialing' },
          newState: { status: 'active', amountPaidCents: growthPlan.monthlyPriceCents },
          reason: 'Verified invoice payment activated Growth subscription.',
          createdAt: isoOffsetDays(-12),
        },
      ],
    ],
  ]);

  const deptFinanceId = '00000000-0000-4000-8000-000000007201';
  const deptOpsId = '00000000-0000-4000-8000-000000007202';
  const deptSecId = '00000000-0000-4000-8000-000000007203';

  const departmentsByOrg = new Map<string, OrgDepartmentRecord[]>([
    [
      params.primaryOrgId,
      [
        {
          id: deptFinanceId,
          organizationId: params.primaryOrgId,
          name: 'Finance & Procurement',
          code: 'FIN',
          description: 'Accounts payable verification, vendor controls, and spend approvals.',
          leadName: 'Elena Vance',
          teamsCount: 1,
          createdAt: isoOffsetDays(-30),
        },
        {
          id: deptOpsId,
          organizationId: params.primaryOrgId,
          name: 'Enterprise Operations',
          code: 'OPS',
          description: 'Cross-functional intelligence workflows, monitoring, and compliance.',
          leadName: params.reviewerName,
          teamsCount: 1,
          createdAt: isoOffsetDays(-30),
        },
        {
          id: deptSecId,
          organizationId: params.primaryOrgId,
          name: 'Security & Governance',
          code: 'SEC',
          description: 'SOC 2 Type II compliance, RBAC policy stewardship, and AI agent auditability.',
          leadName: 'Marcus Chen',
          teamsCount: 1,
          createdAt: isoOffsetDays(-28),
        },
      ],
    ],
    [params.secondaryOrgId, []],
  ]);

  const teamsByOrg = new Map<string, OrgTeamRecord[]>([
    [
      params.primaryOrgId,
      [
        {
          id: '00000000-0000-4000-8000-000000007301',
          organizationId: params.primaryOrgId,
          workspaceId: params.financeWorkspaceId,
          departmentId: deptFinanceId,
          departmentName: 'Finance & Procurement',
          name: 'AP Verification Desk',
          description: 'Handles Invoice vs. PO exceptions and >$10k approval escalations.',
          memberCount: 2,
          memberUserIds: [params.reviewerUserId, '00000000-0000-4000-8000-000000000102'],
          createdAt: isoOffsetDays(-25),
        },
        {
          id: '00000000-0000-4000-8000-000000007302',
          organizationId: params.primaryOrgId,
          workspaceId: params.primaryWorkspaceId,
          departmentId: deptOpsId,
          departmentName: 'Enterprise Operations',
          name: 'Intelligence & Signal Triage',
          description: 'Monitors market discoveries, KPI anomalies, and automated flows.',
          memberCount: 2,
          memberUserIds: [params.reviewerUserId, '00000000-0000-4000-8000-000000000103'],
          createdAt: isoOffsetDays(-20),
        },
        {
          id: '00000000-0000-4000-8000-000000007303',
          organizationId: params.primaryOrgId,
          workspaceId: params.primaryWorkspaceId,
          departmentId: deptSecId,
          departmentName: 'Security & Governance',
          name: 'AI Governance & Audit',
          description: 'Reviews agent tool allowlists, approval gate SLAs, and quarterly SOC 2 evidence.',
          memberCount: 2,
          memberUserIds: ['00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000103'],
          createdAt: isoOffsetDays(-18),
        },
      ],
    ],
    [params.secondaryOrgId, []],
  ]);

  const integrationsByOrg = new Map<string, OrgIntegrationRecord[]>([
    [
      params.primaryOrgId,
      [
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          integrationKey: 'supabase_postgres',
          displayName: 'Supabase PostgreSQL & RLS',
          category: 'storage',
          status: 'connected',
          endpointHost: 'db.slate-enterprise.internal',
          configSummary: { rlsEnforced: true, pgvector: true },
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          integrationKey: 'stripe_billing',
          displayName: 'Stripe Commercial Billing',
          category: 'billing',
          status: getPaymentProviderStatus().stripeConfigured ? 'connected' : 'unconfigured',
          endpointHost: 'api.stripe.com',
          configSummary: {
            webhookSecretConfigured: getPaymentProviderStatus().webhookSecretConfigured,
          },
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          integrationKey: 'signal_webhook_ingest',
          displayName: 'Slate Signal Event Webhook',
          category: 'webhook',
          status: 'connected',
          endpointHost: 'ingest.slate-enterprise.internal',
          configSummary: { signatureVerification: 'hmac-sha256' },
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          integrationKey: 'slack_ops_alerts',
          displayName: 'Slack Executive & Ops Alerts',
          category: 'messaging',
          status: 'connected',
          endpointHost: 'hooks.slack.com',
          configSummary: { channels: ['#finance-approvals', '#ops-signals'], minSeverity: 'high' },
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          integrationKey: 'netsuite_erp_sync',
          displayName: 'NetSuite ERP Ledger Sync',
          category: 'analytics',
          status: 'connected',
          endpointHost: 'erp.slate-enterprise.internal',
          configSummary: { syncCadence: 'hourly', reconciledModules: ['verify', 'pulse'] },
          lastCheckedAt: now,
          lastError: null,
          updatedAt: now,
        },
      ],
    ],
    [params.secondaryOrgId, []],
  ]);

  const orgAuditByOrg = new Map<string, OrgAuditLogRecord[]>([
    [
      params.primaryOrgId,
      [
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          actorUserId: params.reviewerUserId,
          actorLabel: params.reviewerName,
          action: 'organization.initialized',
          resourceType: 'organization',
          resourceId: params.primaryOrgId,
          summary: 'Provisioned multi-tenant organization with owner RBAC and 2 workspaces.',
          metadata: { workspaces: 2 },
          createdAt: isoOffsetDays(-4),
        },
        {
          id: crypto.randomUUID(),
          organizationId: params.primaryOrgId,
          actorUserId: params.reviewerUserId,
          actorLabel: params.reviewerName,
          action: 'department.created',
          resourceType: 'department',
          resourceId: deptFinanceId,
          summary: 'Created department "Finance & Procurement" (FIN).',
          metadata: {},
          createdAt: isoOffsetDays(-3),
        },
      ],
    ],
    [params.secondaryOrgId, []],
  ]);

  const rolesCatalog: RolePermissionCatalogItem[] = [
    {
      id: 'role-owner',
      key: 'owner',
      name: 'Owner',
      description: 'Full organization governance, billing management, member roles, and all intelligence modules.',
      isSystem: true,
      permissions: [
        'org.read', 'org.manage', 'org.delete', 'billing.manage',
        'members.read', 'members.invite', 'members.manage_roles',
        'workspace.read', 'workspace.manage', 'team.read', 'team.manage',
        'vault.read', 'vault.write', 'scout.read', 'scout.manage',
        'signal.read', 'signal.triage', 'signal.manage_rules',
        'verify.read', 'verify.decide', 'verify.manage_policies',
        'flow.read', 'flow.run', 'flow.manage', 'pulse.read', 'pulse.manage',
      ],
    },
    {
      id: 'role-admin',
      key: 'admin',
      name: 'Admin',
      description: 'Manages workspaces, teams, members, integrations, and operational policies.',
      isSystem: true,
      permissions: [
        'org.read', 'org.manage', 'billing.manage',
        'members.read', 'members.invite', 'members.manage_roles',
        'workspace.read', 'workspace.manage', 'team.read', 'team.manage',
        'vault.read', 'vault.write', 'scout.read', 'scout.manage',
        'signal.read', 'signal.triage', 'signal.manage_rules',
        'verify.read', 'verify.decide', 'verify.manage_policies',
        'flow.read', 'flow.run', 'flow.manage', 'pulse.read', 'pulse.manage',
      ],
    },
    {
      id: 'role-analyst',
      key: 'analyst',
      name: 'Analyst',
      description: 'Creates research missions, triages alerts, runs verification reviews, and builds KPI dashboards.',
      isSystem: true,
      permissions: [
        'org.read', 'members.read', 'workspace.read', 'team.read',
        'vault.read', 'vault.write', 'scout.read', 'scout.manage',
        'signal.read', 'signal.triage', 'signal.manage_rules',
        'verify.read', 'verify.decide', 'flow.read', 'flow.run', 'flow.manage',
        'pulse.read', 'pulse.manage',
      ],
    },
    {
      id: 'role-member',
      key: 'member',
      name: 'Member',
      description: 'Standard contributor with read/write Vault access and workflow execution.',
      isSystem: true,
      permissions: [
        'org.read', 'members.read', 'workspace.read', 'team.read',
        'vault.read', 'vault.write', 'scout.read', 'signal.read', 'signal.triage',
        'verify.read', 'flow.read', 'flow.run', 'pulse.read',
      ],
    },
    {
      id: 'role-viewer',
      key: 'viewer',
      name: 'Viewer',
      description: 'Read-only access to organization intelligence dashboards and indexed reports.',
      isSystem: true,
      permissions: [
        'org.read', 'members.read', 'workspace.read', 'team.read',
        'vault.read', 'scout.read', 'signal.read', 'verify.read', 'flow.read', 'pulse.read',
      ],
    },
  ];

  const supportNotes: PlatformSupportNoteRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId: params.primaryOrgId,
      organizationName: 'Slate Enterprise Operations',
      authorEmail: params.reviewerEmail,
      category: 'billing',
      note: 'Enterprise annual evaluation active; awaiting procurement PO before enabling Stripe live billing.',
      resolved: false,
      createdAt: isoOffsetDays(-2),
    },
  ];

  const platformAuditLogs: PlatformAdminAuditRecord[] = [
    {
      id: crypto.randomUUID(),
      adminEmail: params.reviewerEmail,
      action: 'platform.catalog_verified',
      targetType: 'subscription_plan',
      targetId: null,
      summary: 'Verified 3 database-backed commercial plans (Starter, Growth, Enterprise).',
      createdAt: isoOffsetDays(-3),
    },
  ];

  const usageHistoryByOrg = new Map<string, BillingUsageRecord[]>();

  return {
    plans,
    subscriptionsByOrg,
    orgStatusByOrg,
    usageHistoryByOrg,
    invoicesByOrg,
    billingAuditByOrg,
    webhookEvents: [],
    processedWebhookIds: new Set(),
    departmentsByOrg,
    teamsByOrg,
    integrationsByOrg,
    orgAuditByOrg,
    rolesCatalog,
    supportNotes,
    platformAuditLogs,
  };
}

export interface ReviewLiveUsageInput {
  activeUsersCount: number;
  workspacesCount: number;
  aiTokensUsed: number;
  aiRequestsCount: number;
  storageUsedMb: number;
  workflowRunsCount: number;
  estimatedAiCostUsd: number;
}

export function buildReviewBillingPayload(params: {
  commercial: ReviewCommercialSandbox;
  organizationId: string;
  liveUsage: ReviewLiveUsageInput;
}): BillingWorkspacePayload {
  const { commercial, organizationId, liveUsage } = params;
  const sub = commercial.subscriptionsByOrg.get(organizationId) ?? null;
  const plan =
    (sub ? commercial.plans.find((p) => p.id === sub.planId || p.planKey === sub.planKey) : null) ??
    commercial.plans[0] ??
    null;

  const entitlements = plan
    ? computeEffectiveEntitlements(plan, sub?.entitlementOverrides)
    : null;

  const now = new Date();
  const currentUsage: BillingUsageRecord = {
    id: `live-${organizationId}`,
    organizationId,
    periodStart: sub?.currentPeriodStart ?? isoOffsetDays(-30),
    periodEnd: sub?.currentPeriodEnd ?? now.toISOString(),
    activeUsersCount: liveUsage.activeUsersCount,
    workspacesCount: liveUsage.workspacesCount,
    aiTokensUsed: liveUsage.aiTokensUsed,
    aiRequestsCount: liveUsage.aiRequestsCount,
    storageUsedMb: liveUsage.storageUsedMb,
    workflowRunsCount: liveUsage.workflowRunsCount,
    estimatedAiCostUsd: liveUsage.estimatedAiCostUsd,
    sourceBreakdown: {
      ai_core_requests: liveUsage.aiRequestsCount,
      workflow_runs: liveUsage.workflowRunsCount,
      workspacesCount: liveUsage.workspacesCount,
    },
    computedAt: now.toISOString(),
  };

  const usageMeters = entitlements ? calculateUsageMeters(currentUsage, entitlements) : [];

  return {
    migrationPending: false,
    providerStatus: getPaymentProviderStatus(),
    plans: commercial.plans,
    subscription: sub,
    entitlements,
    currentUsage,
    usageMeters,
    usageHistory: commercial.usageHistoryByOrg.get(organizationId) ?? [],
    invoices: commercial.invoicesByOrg.get(organizationId) ?? [],
    auditLogs: commercial.billingAuditByOrg.get(organizationId) ?? [],
  };
}

/**
 * Handles payment webhooks in Review Mode using the exact same HMAC-SHA256 verification,
 * replay protection, idempotency, and state-machine enforcement as production.
 */
export function handleReviewPaymentWebhook(params: {
  req: Request;
  res: Response;
  provider: string;
  commercial: ReviewCommercialSandbox;
  onPlanChanged?: (organizationId: string, planKey: string) => void;
}): void {
  const { req, res, provider, commercial, onPlanChanged } = params;
  const normalizedProvider = provider.trim().toLowerCase();
  if (!['stripe', 'manual_invoice', 'billing'].includes(normalizedProvider)) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: `Unsupported webhook provider "${provider}".`,
      },
    });
    return;
  }

  const secret = getConfiguredWebhookSecret(normalizedProvider);
  if (!secret) {
    res.status(503).json({
      error: {
        code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
        message:
          'Webhook signing secret is not configured. Configure STRIPE_WEBHOOK_SECRET or BILLING_WEBHOOK_SECRET.',
      },
    });
    return;
  }

  const rawBody =
    (req as Request & { rawBody?: string }).rawBody ??
    (typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}));
  const sigHeader =
    (req.headers['stripe-signature'] as string | undefined) ??
    (req.headers['x-slate-signature'] as string | undefined);

  const verification = verifyWebhookSignature({
    rawBody,
    signatureHeader: sigHeader,
    secret,
  });

  if (!verification.valid) {
    res.status(401).json({
      error: {
        code: 'INVALID_WEBHOOK_SIGNATURE',
        message: verification.reason ?? 'Webhook signature verification failed.',
      },
    });
    return;
  }

  const providerKey = normalizedProvider === 'stripe' ? 'stripe' : 'manual_invoice';
  let event;
  try {
    event = normalizeWebhookEvent(providerKey, rawBody);
  } catch (parseErr) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message:
          parseErr instanceof Error
            ? parseErr.message
            : 'Webhook payload must be valid JSON with an event id.',
      },
    });
    return;
  }

  // Strict idempotency check on providerEventId
  if (commercial.processedWebhookIds.has(event.providerEventId)) {
    res.status(200).json({
      ok: true,
      status: 'duplicate_ignored',
      providerEventId: event.providerEventId,
      eventType: event.eventType,
    });
    return;
  }

  commercial.processedWebhookIds.add(event.providerEventId);
  const nowIso = new Date().toISOString();

  // Resolve target subscription
  let orgId = event.organizationId;
  let existingSub = orgId ? commercial.subscriptionsByOrg.get(orgId) : undefined;
  if (!existingSub && event.providerSubscriptionId) {
    for (const [k, s] of commercial.subscriptionsByOrg.entries()) {
      if (s.providerSubscriptionId === event.providerSubscriptionId) {
        orgId = k;
        existingSub = s;
        break;
      }
    }
  }

  if (!orgId) {
    commercial.webhookEvents.unshift({
      id: crypto.randomUUID(),
      providerKey: event.providerKey,
      providerEventId: event.providerEventId,
      eventType: event.eventType,
      organizationId: null,
      signatureVerified: true,
      processingStatus: 'ignored',
      payloadSha256: event.payloadSha256,
      errorMessage: 'No organizationId or providerSubscriptionId found.',
      receivedAt: nowIso,
      processedAt: nowIso,
    });
    res.status(200).json({
      ok: true,
      status: 'ignored',
      providerEventId: event.providerEventId,
      eventType: event.eventType,
    });
    return;
  }

  const currentStatus: SubscriptionStatus = existingSub?.status ?? 'pending_payment';
  let targetStatus: SubscriptionStatus = currentStatus;
  let paymentVerified = false;

  if (event.eventType === 'invoice.paid' || event.eventType === 'checkout.session.completed') {
    targetStatus = 'active';
    paymentVerified = true;
  } else if (event.eventType === 'invoice.payment_failed') {
    targetStatus = 'past_due';
  } else if (event.eventType === 'customer.subscription.deleted') {
    targetStatus = 'canceled';
  } else if (
    event.eventType === 'customer.subscription.updated' &&
    event.rawStatus &&
    ['active', 'past_due', 'canceled', 'paused', 'trialing'].includes(event.rawStatus)
  ) {
    targetStatus = event.rawStatus as SubscriptionStatus;
    paymentVerified = targetStatus === 'active';
  }

  const check = validateSubscriptionTransition({
    from: currentStatus,
    to: targetStatus,
    actor: 'webhook',
    paymentVerified,
  });

  if (!check.allowed && currentStatus !== targetStatus) {
    commercial.webhookEvents.unshift({
      id: crypto.randomUUID(),
      providerKey: event.providerKey,
      providerEventId: event.providerEventId,
      eventType: event.eventType,
      organizationId: orgId,
      signatureVerified: true,
      processingStatus: 'failed',
      payloadSha256: event.payloadSha256,
      errorMessage: check.reason ?? 'Invalid transition',
      receivedAt: nowIso,
      processedAt: nowIso,
    });
    res.status(409).json({
      error: { code: 'CONFLICT', message: check.reason ?? 'Invalid subscription transition.' },
    });
    return;
  }

  const matchedPlan =
    (event.planKey ? commercial.plans.find((p) => p.planKey === event.planKey) : null) ??
    (existingSub ? commercial.plans.find((p) => p.id === existingSub.planId) : null) ??
    commercial.plans[0];

  const updatedSub: OrganizationSubscriptionRecord = {
    id: existingSub?.id ?? crypto.randomUUID(),
    organizationId: orgId,
    planId: matchedPlan.id,
    planKey: matchedPlan.planKey,
    planName: matchedPlan.name,
    status: targetStatus,
    billingInterval: event.billingInterval ?? existingSub?.billingInterval ?? 'monthly',
    providerKey: (event.providerKey === 'stripe' ? 'stripe' : 'manual_invoice'),
    providerCustomerId: event.providerCustomerId ?? existingSub?.providerCustomerId ?? null,
    providerSubscriptionId:
      event.providerSubscriptionId ?? existingSub?.providerSubscriptionId ?? null,
    trialStartsAt: existingSub?.trialStartsAt ?? null,
    trialEndsAt: existingSub?.trialEndsAt ?? null,
    currentPeriodStart: event.periodStart ?? existingSub?.currentPeriodStart ?? nowIso,
    currentPeriodEnd: event.periodEnd ?? existingSub?.currentPeriodEnd ?? isoOffsetDays(30),
    cancelAtPeriodEnd: event.cancelAtPeriodEnd ?? existingSub?.cancelAtPeriodEnd ?? false,
    canceledAt: targetStatus === 'canceled' ? nowIso : existingSub?.canceledAt ?? null,
    entitlementOverrides: existingSub?.entitlementOverrides ?? {},
    version: (existingSub?.version ?? 0) + 1,
    createdAt: existingSub?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  commercial.subscriptionsByOrg.set(orgId, updatedSub);
  if (onPlanChanged) {
    onPlanChanged(orgId, matchedPlan.planKey);
  }

  if (event.eventType === 'invoice.paid' || event.eventType === 'invoice.payment_failed') {
    const invStatus = event.eventType === 'invoice.paid' ? 'paid' : 'failed';
    const invList = commercial.invoicesByOrg.get(orgId) ?? [];
    const providerInvId = event.providerInvoiceId ?? `evt_${event.providerEventId}`;
    const existingIdx = invList.findIndex((i) => i.providerInvoiceId === providerInvId);
    const invRecord: BillingInvoiceRecord = {
      id: existingIdx >= 0 ? invList[existingIdx].id : crypto.randomUUID(),
      organizationId: orgId,
      subscriptionId: updatedSub.id,
      invoiceNumber: `INV-${event.providerEventId.slice(-8).toUpperCase()}`,
      providerKey: event.providerKey,
      providerInvoiceId: providerInvId,
      status: invStatus,
      billingInterval: updatedSub.billingInterval,
      amountDueCents:
        event.amountDueCents ??
        event.amountPaidCents ??
        getPlanIntervalPriceCents(matchedPlan, updatedSub.billingInterval),
      amountPaidCents:
        invStatus === 'paid'
          ? (event.amountPaidCents ??
            event.amountDueCents ??
            getPlanIntervalPriceCents(matchedPlan, updatedSub.billingInterval))
          : 0,
      currency: event.currency ?? 'usd',
      periodStart: updatedSub.currentPeriodStart,
      periodEnd: updatedSub.currentPeriodEnd,
      hostedInvoiceUrl: event.hostedInvoiceUrl,
      failureReason: invStatus === 'failed' ? (event.failureReason ?? 'Payment failed.') : null,
      issuedAt: nowIso,
      paidAt: invStatus === 'paid' ? nowIso : null,
      createdAt: nowIso,
    };
    if (existingIdx >= 0) {
      invList[existingIdx] = invRecord;
    } else {
      invList.unshift(invRecord);
    }
    commercial.invoicesByOrg.set(orgId, invList);
  }

  const auditList = commercial.billingAuditByOrg.get(orgId) ?? [];
  auditList.unshift({
    id: crypto.randomUUID(),
    organizationId: orgId,
    subscriptionId: updatedSub.id,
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
    createdAt: nowIso,
  });
  commercial.billingAuditByOrg.set(orgId, auditList);

  commercial.webhookEvents.unshift({
    id: crypto.randomUUID(),
    providerKey: event.providerKey,
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    organizationId: orgId,
    signatureVerified: true,
    processingStatus: 'processed',
    payloadSha256: event.payloadSha256,
    errorMessage: null,
    receivedAt: nowIso,
    processedAt: nowIso,
  });

  res.status(200).json({
    ok: true,
    status: 'processed',
    providerEventId: event.providerEventId,
    eventType: event.eventType,
    subscriptionStatus: targetStatus,
  });
}

export async function handleReviewCommercialRoute(params: {
  req: Request;
  res: Response;
  method: string;
  path: string;
  principal: { userId: string; email: string; fullName: string };
  activeOrganization: {
    id: string;
    name: string;
    slug: string;
    accountType: string;
    planTier: string;
  };
  activeWorkspaceId: string;
  allOrganizations: Array<{
    id: string;
    name: string;
    slug: string;
    accountType: string;
    planTier: string;
  }>;
  allMembers: Array<{ userId: string; email: string; fullName: string | null }>;
  allWorkspaces: Array<{ id: string; organizationId: string }>;
  liveUsageForOrg: (orgId: string) => ReviewLiveUsageInput;
  commercial: ReviewCommercialSandbox;
  onUpdateOrgPlanTier: (orgId: string, planKey: string) => void;
}): Promise<boolean> {
  const {
    req,
    res,
    method,
    path,
    principal,
    activeOrganization,
    activeWorkspaceId,
    allOrganizations,
    allMembers,
    allWorkspaces,
    liveUsageForOrg,
    commercial,
    onUpdateOrgPlanTier,
  } = params;

  const orgId = activeOrganization.id;
  const nowIso = new Date().toISOString();

  // ==========================================================================
  // Billing Routes (/billing/*)
  // ==========================================================================
  if (method === 'GET' && path === '/billing/workspace') {
    res.status(200).json(
      buildReviewBillingPayload({
        commercial,
        organizationId: orgId,
        liveUsage: liveUsageForOrg(orgId),
      }),
    );
    return true;
  }

  if (method === 'POST' && path === '/billing/trial') {
    const body = req.body as { planKey?: string; billingInterval?: BillingInterval };
    const plan = commercial.plans.find((p) => p.planKey === body.planKey && p.isActive);
    if (!plan) {
      res.status(404).json({ error: { code: 'RESOURCE_NOT_FOUND', message: 'Plan not found.' } });
      return true;
    }
    const existing = commercial.subscriptionsByOrg.get(orgId);
    if (existing?.trialStartsAt) {
      res.status(409).json({
        error: {
          code: 'CONFLICT',
          message: 'This organization has already used its free trial period.',
        },
      });
      return true;
    }
    const interval: BillingInterval = body.billingInterval === 'annual' ? 'annual' : 'monthly';
    const trialEndsAt = isoOffsetDays(plan.trialDays);
    const created: OrganizationSubscriptionRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      organizationId: orgId,
      planId: plan.id,
      planKey: plan.planKey,
      planName: plan.name,
      status: 'trialing',
      billingInterval: interval,
      providerKey: getPaymentProviderStatus().activeProvider,
      providerCustomerId: null,
      providerSubscriptionId: null,
      trialStartsAt: nowIso,
      trialEndsAt,
      currentPeriodStart: nowIso,
      currentPeriodEnd: trialEndsAt,
      cancelAtPeriodEnd: false,
      canceledAt: null,
      entitlementOverrides: existing?.entitlementOverrides ?? {},
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    commercial.subscriptionsByOrg.set(orgId, created);
    onUpdateOrgPlanTier(orgId, plan.planKey);
    const audit = commercial.billingAuditByOrg.get(orgId) ?? [];
    audit.unshift({
      id: crypto.randomUUID(),
      organizationId: orgId,
      subscriptionId: created.id,
      actorType: 'user',
      actorId: principal.userId,
      actorLabel: principal.fullName,
      eventType: 'subscription.trial_started',
      previousState: existing ? { status: existing.status } : {},
      newState: { planKey: plan.planKey, status: 'trialing', billingInterval: interval },
      reason: `Started ${plan.trialDays}-day free trial for ${plan.name}.`,
      createdAt: nowIso,
    });
    commercial.billingAuditByOrg.set(orgId, audit);
    res.status(201).json({
      subscription: created,
      workspace: buildReviewBillingPayload({
        commercial,
        organizationId: orgId,
        liveUsage: liveUsageForOrg(orgId),
      }),
    });
    return true;
  }

  if (method === 'POST' && path === '/billing/checkout') {
    const body = req.body as { planKey?: string; billingInterval?: BillingInterval };
    const plan = commercial.plans.find((p) => p.planKey === body.planKey && p.isActive);
    if (!plan) {
      res.status(404).json({ error: { code: 'RESOURCE_NOT_FOUND', message: 'Plan not found.' } });
      return true;
    }
    const interval: BillingInterval = body.billingInterval === 'annual' ? 'annual' : 'monthly';
    const existing = commercial.subscriptionsByOrg.get(orgId);
    const currentStatus = existing?.status ?? 'trialing';
    if (existing && currentStatus !== 'pending_payment' && currentStatus !== 'active') {
      const check = validateSubscriptionTransition({
        from: currentStatus,
        to: 'pending_payment',
        actor: 'user',
      });
      if (!check.allowed) {
        res.status(409).json({
          error: { code: 'CONFLICT', message: check.reason ?? 'Invalid subscription transition.' },
        });
        return true;
      }
    }

    const periodDays = interval === 'annual' ? 365 : 30;
    const providerStatus = getPaymentProviderStatus();
    // NEVER marks subscription active or invoice paid — remains pending_payment until verified webhook
    const nextSub: OrganizationSubscriptionRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      organizationId: orgId,
      planId: plan.id,
      planKey: plan.planKey,
      planName: plan.name,
      status: 'pending_payment',
      billingInterval: interval,
      providerKey: providerStatus.activeProvider,
      providerCustomerId: existing?.providerCustomerId ?? null,
      providerSubscriptionId: existing?.providerSubscriptionId ?? null,
      trialStartsAt: existing?.trialStartsAt ?? null,
      trialEndsAt: existing?.trialEndsAt ?? null,
      currentPeriodStart: nowIso,
      currentPeriodEnd: isoOffsetDays(periodDays),
      cancelAtPeriodEnd: false,
      canceledAt: null,
      entitlementOverrides: existing?.entitlementOverrides ?? {},
      version: (existing?.version ?? 0) + 1,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    commercial.subscriptionsByOrg.set(orgId, nextSub);

    const amountCents = getPlanIntervalPriceCents(plan, interval);
    const pendingInvoice: BillingInvoiceRecord = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      subscriptionId: nextSub.id,
      invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
      providerKey: providerStatus.activeProvider,
      providerInvoiceId: null,
      status: 'pending_payment',
      billingInterval: interval,
      amountDueCents: amountCents,
      amountPaidCents: 0,
      currency: plan.currency,
      periodStart: nextSub.currentPeriodStart,
      periodEnd: nextSub.currentPeriodEnd,
      hostedInvoiceUrl: null,
      failureReason: null,
      issuedAt: nowIso,
      paidAt: null,
      createdAt: nowIso,
    };
    const invs = commercial.invoicesByOrg.get(orgId) ?? [];
    invs.unshift(pendingInvoice);
    commercial.invoicesByOrg.set(orgId, invs);

    const audit = commercial.billingAuditByOrg.get(orgId) ?? [];
    audit.unshift({
      id: crypto.randomUUID(),
      organizationId: orgId,
      subscriptionId: nextSub.id,
      actorType: 'user',
      actorId: principal.userId,
      actorLabel: principal.fullName,
      eventType: 'subscription.checkout_initiated',
      previousState: { status: currentStatus },
      newState: {
        status: 'pending_payment',
        planKey: plan.planKey,
        billingInterval: interval,
        amountDueCents: amountCents,
      },
      reason:
        'Checkout initiated. Subscription remains pending_payment until a verified payment webhook confirms settlement.',
      createdAt: nowIso,
    });
    commercial.billingAuditByOrg.set(orgId, audit);

    const result: BillingCheckoutInitResult = {
      mode: providerStatus.stripeConfigured ? 'external_checkout' : 'provider_unconfigured',
      checkoutUrl: null,
      subscription: nextSub,
      pendingInvoice,
      message: providerStatus.stripeConfigured
        ? 'Checkout prepared; awaiting verified Stripe payment webhook to activate subscription.'
        : 'Payment provider is not configured (STRIPE_SECRET_KEY missing). Subscription recorded as pending_payment with an unpaid invoice — no payment was fabricated.',
    };

    res.status(200).json({
      result,
      workspace: buildReviewBillingPayload({
        commercial,
        organizationId: orgId,
        liveUsage: liveUsageForOrg(orgId),
      }),
    });
    return true;
  }

  if (method === 'POST' && path === '/billing/cancel-schedule') {
    const body = req.body as { cancelAtPeriodEnd?: boolean };
    const existing = commercial.subscriptionsByOrg.get(orgId);
    if (!existing) {
      res.status(404).json({ error: { code: 'RESOURCE_NOT_FOUND', message: 'No subscription found.' } });
      return true;
    }
    const prev = existing.cancelAtPeriodEnd;
    existing.cancelAtPeriodEnd = Boolean(body.cancelAtPeriodEnd);
    existing.updatedAt = nowIso;
    const audit = commercial.billingAuditByOrg.get(orgId) ?? [];
    audit.unshift({
      id: crypto.randomUUID(),
      organizationId: orgId,
      subscriptionId: existing.id,
      actorType: 'user',
      actorId: principal.userId,
      actorLabel: principal.fullName,
      eventType: existing.cancelAtPeriodEnd
        ? 'subscription.cancel_scheduled'
        : 'subscription.cancel_reverted',
      previousState: { cancelAtPeriodEnd: prev },
      newState: { cancelAtPeriodEnd: existing.cancelAtPeriodEnd },
      reason: null,
      createdAt: nowIso,
    });
    commercial.billingAuditByOrg.set(orgId, audit);
    res.status(200).json({
      subscription: existing,
      workspace: buildReviewBillingPayload({
        commercial,
        organizationId: orgId,
        liveUsage: liveUsageForOrg(orgId),
      }),
    });
    return true;
  }

  if (method === 'POST' && path === '/billing/usage/snapshot') {
    const payload = buildReviewBillingPayload({
      commercial,
      organizationId: orgId,
      liveUsage: liveUsageForOrg(orgId),
    });
    const snap: BillingUsageRecord = {
      ...(payload.currentUsage!),
      id: crypto.randomUUID(),
      computedAt: nowIso,
    };
    const hist = commercial.usageHistoryByOrg.get(orgId) ?? [];
    hist.unshift(snap);
    commercial.usageHistoryByOrg.set(orgId, hist);
    res.status(201).json({
      snapshot: snap,
      workspace: buildReviewBillingPayload({
        commercial,
        organizationId: orgId,
        liveUsage: liveUsageForOrg(orgId),
      }),
    });
    return true;
  }

  // ==========================================================================
  // Organization Admin Routes (/org-admin/*)
  // ==========================================================================
  const buildOrgAdmin = (): OrgAdminPayload => ({
    migrationPending: false,
    organization: {
      id: activeOrganization.id,
      name: activeOrganization.name,
      slug: activeOrganization.slug,
      accountType: activeOrganization.accountType,
      planTier: activeOrganization.planTier,
      status: commercial.orgStatusByOrg.get(orgId) ?? 'active',
    },
    departments: commercial.departmentsByOrg.get(orgId) ?? [],
    teams: commercial.teamsByOrg.get(orgId) ?? [],
    rolesCatalog: commercial.rolesCatalog,
    integrations: commercial.integrationsByOrg.get(orgId) ?? [],
    auditLogs: commercial.orgAuditByOrg.get(orgId) ?? [],
    billing: buildReviewBillingPayload({
      commercial,
      organizationId: orgId,
      liveUsage: liveUsageForOrg(orgId),
    }),
  });

  if (method === 'GET' && path === '/org-admin/workspace') {
    res.status(200).json(buildOrgAdmin());
    return true;
  }

  if (method === 'POST' && path === '/org-admin/departments') {
    const body = req.body as {
      name?: string;
      code?: string;
      description?: string | null;
      leadName?: string | null;
    };
    if (!body.name?.trim() || !body.code?.trim()) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Department name and code are required.' },
      });
      return true;
    }
    const dept: OrgDepartmentRecord = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      name: body.name.trim(),
      code: body.code.trim().toUpperCase(),
      description: body.description?.trim() || null,
      leadName: body.leadName?.trim() || null,
      teamsCount: 0,
      createdAt: nowIso,
    };
    const list = commercial.departmentsByOrg.get(orgId) ?? [];
    list.push(dept);
    commercial.departmentsByOrg.set(orgId, list);
    const logs = commercial.orgAuditByOrg.get(orgId) ?? [];
    logs.unshift({
      id: crypto.randomUUID(),
      organizationId: orgId,
      actorUserId: principal.userId,
      actorLabel: principal.fullName,
      action: 'department.created',
      resourceType: 'department',
      resourceId: dept.id,
      summary: `Created department "${dept.name}" (${dept.code}).`,
      metadata: {},
      createdAt: nowIso,
    });
    commercial.orgAuditByOrg.set(orgId, logs);
    res.status(201).json({ department: dept, workspace: buildOrgAdmin() });
    return true;
  }

  if (method === 'POST' && path === '/org-admin/teams') {
    const body = req.body as {
      name?: string;
      description?: string | null;
      departmentId?: string | null;
      workspaceId?: string | null;
    };
    if (!body.name?.trim()) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Team name is required.' },
      });
      return true;
    }
    const depts = commercial.departmentsByOrg.get(orgId) ?? [];
    const matchedDept = body.departmentId ? depts.find((d) => d.id === body.departmentId) : null;
    if (matchedDept) matchedDept.teamsCount += 1;

    const team: OrgTeamRecord = {
      id: crypto.randomUUID(),
      organizationId: orgId,
      workspaceId: body.workspaceId ?? activeWorkspaceId,
      departmentId: matchedDept?.id ?? null,
      departmentName: matchedDept?.name ?? null,
      name: body.name.trim(),
      description: body.description?.trim() || null,
      memberCount: 1,
      memberUserIds: [principal.userId],
      createdAt: nowIso,
    };
    const teams = commercial.teamsByOrg.get(orgId) ?? [];
    teams.push(team);
    commercial.teamsByOrg.set(orgId, teams);

    const logs = commercial.orgAuditByOrg.get(orgId) ?? [];
    logs.unshift({
      id: crypto.randomUUID(),
      organizationId: orgId,
      actorUserId: principal.userId,
      actorLabel: principal.fullName,
      action: 'team.created',
      resourceType: 'team',
      resourceId: team.id,
      summary: `Created team "${team.name}".`,
      metadata: { departmentId: team.departmentId },
      createdAt: nowIso,
    });
    commercial.orgAuditByOrg.set(orgId, logs);
    res.status(201).json({ team, workspace: buildOrgAdmin() });
    return true;
  }

  if (method === 'PUT' && path === '/org-admin/integrations') {
    const body = req.body as {
      integrationKey?: string;
      displayName?: string;
      category?: OrgIntegrationRecord['category'];
      status?: OrgIntegrationRecord['status'];
      endpointHost?: string | null;
      configSummary?: Record<string, unknown>;
    };
    if (!body.integrationKey?.trim() || !body.displayName?.trim() || !body.category || !body.status) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'Integration key, name, category, and status are required.' },
      });
      return true;
    }
    const list = commercial.integrationsByOrg.get(orgId) ?? [];
    const key = body.integrationKey.trim().toLowerCase();
    const idx = list.findIndex((i) => i.integrationKey === key);
    const saved: OrgIntegrationRecord = {
      id: idx >= 0 ? list[idx].id : crypto.randomUUID(),
      organizationId: orgId,
      integrationKey: key,
      displayName: body.displayName.trim(),
      category: body.category,
      status: body.status,
      endpointHost: body.endpointHost?.trim() || null,
      configSummary: body.configSummary ?? {},
      lastCheckedAt: nowIso,
      lastError: null,
      updatedAt: nowIso,
    };
    if (idx >= 0) {
      list[idx] = saved;
    } else {
      list.push(saved);
    }
    commercial.integrationsByOrg.set(orgId, list);

    const logs = commercial.orgAuditByOrg.get(orgId) ?? [];
    logs.unshift({
      id: crypto.randomUUID(),
      organizationId: orgId,
      actorUserId: principal.userId,
      actorLabel: principal.fullName,
      action: 'integration.updated',
      resourceType: 'integration',
      resourceId: saved.id,
      summary: `Updated integration "${saved.displayName}" status to ${saved.status}.`,
      metadata: { integrationKey: saved.integrationKey },
      createdAt: nowIso,
    });
    commercial.orgAuditByOrg.set(orgId, logs);
    res.status(200).json({ integration: saved, workspace: buildOrgAdmin() });
    return true;
  }

  // ==========================================================================
  // Platform Super Admin Routes (/platform-admin/*)
  // STRICT SEPARATION: Org Owner/Admin NEVER grants access!
  // ==========================================================================
  if (path.startsWith('/platform-admin/')) {
    const platformAuth = resolveReviewPlatformAdmin(principal.email);
    if (!platformAuth.isPlatformAdmin || !platformAuth.role) {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message:
            'Platform Administration is strictly restricted to authorized Slate platform administrators.',
        },
      });
      return true;
    }

    const buildPlatformPayload = (): PlatformAdminWorkspacePayload => {
      const orgRows: PlatformAdminOrganizationRow[] = allOrganizations.map((org) => {
        const sub = commercial.subscriptionsByOrg.get(org.id);
        const plan =
          (sub ? commercial.plans.find((p) => p.id === sub.planId) : null) ??
          commercial.plans.find((p) => p.planKey === org.planTier) ??
          commercial.plans[0];
        const eff = computeEffectiveEntitlements(plan, sub?.entitlementOverrides);
        const live = liveUsageForOrg(org.id);
        const subStatus: SubscriptionStatus = sub?.status ?? 'trialing';
        const interval: BillingInterval = sub?.billingInterval ?? 'monthly';
        const mrrCents = computeMonthlyRecurringRevenueCents(plan, subStatus, interval);
        return {
          id: org.id,
          name: org.name,
          slug: org.slug,
          accountType: org.accountType,
          status: commercial.orgStatusByOrg.get(org.id) ?? 'active',
          memberCount: live.activeUsersCount,
          workspaceCount: allWorkspaces.filter((w) => w.organizationId === org.id).length,
          planKey: plan.planKey,
          planName: plan.name,
          subscriptionStatus: subStatus,
          billingInterval: interval,
          mrrCents,
          aiTokensUsed: live.aiTokensUsed,
          aiTokensLimit: eff.aiTokensMonthlyLimit,
          storageUsedMb: live.storageUsedMb,
          storageLimitMb: eff.storageLimitMb,
          workflowRunsCount: live.workflowRunsCount,
          entitlementOverrides: sub?.entitlementOverrides ?? {},
          trialEndsAt: sub?.trialEndsAt ?? null,
          createdAt: isoOffsetDays(-30),
        };
      });

      const mrrCents = orgRows.reduce((s, r) => s + r.mrrCents, 0);
      const users: PlatformAdminUserRow[] = allMembers.map((m) => {
        const isPlatform = resolveReviewPlatformAdmin(m.email).isPlatformAdmin;
        return {
          id: m.userId,
          email: m.email,
          fullName: m.fullName,
          organizationsCount: m.userId === principal.userId ? allOrganizations.length : 1,
          organizationNames:
            m.userId === principal.userId
              ? allOrganizations.map((o) => o.name)
              : [allOrganizations[0]?.name ?? 'Slate Enterprise Operations'],
          platformAdminRole: isPlatform ? 'super_admin' : null,
          lastActiveAt: nowIso,
          createdAt: isoOffsetDays(-25),
        };
      });

      const providerStatus = getPaymentProviderStatus();
      const systemHealth: PlatformHealthComponent[] = [
        {
          key: 'database',
          name: 'PostgreSQL & Row Level Security',
          status: 'unconfigured',
          latencyMs: 12,
          detail: 'Running in interactive preview sandbox (connect Supabase for production database).',
          checkedAt: nowIso,
        },
        {
          key: 'ai_provider',
          name: 'Gemini AI Core',
          status: process.env.GEMINI_API_KEY?.trim() ? 'healthy' : 'unconfigured',
          latencyMs: null,
          detail: process.env.GEMINI_API_KEY?.trim()
            ? 'GEMINI_API_KEY configured on server.'
            : 'GEMINI_API_KEY not set in environment.',
          checkedAt: nowIso,
        },
        {
          key: 'payment_provider',
          name: 'Commercial Payment Provider',
          status: providerStatus.stripeConfigured ? 'healthy' : 'unconfigured',
          latencyMs: null,
          detail: providerStatus.stripeConfigured
            ? `Stripe active (webhook signing ${providerStatus.webhookSecretConfigured ? 'enabled' : 'missing'}).`
            : 'Stripe keys not configured — checkout records pending_payment without fabricating payments.',
          checkedAt: nowIso,
        },
      ];

      const integrationMonitors = allOrganizations.flatMap((org) =>
        (commercial.integrationsByOrg.get(org.id) ?? []).map((intg) => ({
          organizationId: org.id,
          organizationName: org.name,
          integrationKey: intg.integrationKey,
          displayName: intg.displayName,
          category: intg.category,
          status: intg.status,
          lastCheckedAt: intg.lastCheckedAt,
          lastError: intg.lastError,
        })),
      );

      return {
        migrationPending: false,
        currentAdmin: {
          userId: principal.userId,
          email: principal.email,
          role: platformAuth.role!,
          authorizedBy: platformAuth.authorizedBy ?? 'review_operator',
        },
        analytics: {
          totalOrganizations: orgRows.length,
          activeOrganizations: orgRows.filter((o) => o.status === 'active').length,
          suspendedOrganizations: orgRows.filter((o) => o.status === 'suspended').length,
          totalUsers: users.length,
          activePaidSubscriptions: orgRows.filter((o) => o.subscriptionStatus === 'active').length,
          trialingSubscriptions: orgRows.filter((o) => o.subscriptionStatus === 'trialing').length,
          pastDueSubscriptions: orgRows.filter((o) => o.subscriptionStatus === 'past_due').length,
          mrrCents,
          arrCents: mrrCents * 12,
          totalAiTokens30d: orgRows.reduce((s, r) => s + r.aiTokensUsed, 0),
          totalStorageMb: Number(orgRows.reduce((s, r) => s + r.storageUsedMb, 0).toFixed(2)),
          totalWorkflowRuns30d: orgRows.reduce((s, r) => s + r.workflowRunsCount, 0),
        },
        organizations: orgRows,
        users,
        plans: commercial.plans,
        systemHealth,
        integrationMonitors,
        webhookEvents: commercial.webhookEvents,
        supportNotes: commercial.supportNotes,
        auditLogs: commercial.platformAuditLogs,
      };
    };

    if (method === 'GET' && path === '/platform-admin/workspace') {
      res.status(200).json(buildPlatformPayload());
      return true;
    }

    if (method === 'PUT' && path === '/platform-admin/plans') {
      const body = req.body as {
        planKey?: string;
        name?: string;
        description?: string;
        isActive?: boolean;
        isPublic?: boolean;
        monthlyPriceCents?: number;
        annualPriceCents?: number;
        trialDays?: number;
        maxUsers?: number;
        maxWorkspaces?: number;
        aiTokensMonthlyLimit?: number;
        aiRequestsMonthlyLimit?: number;
        storageLimitMb?: number;
        workflowRunsMonthlyLimit?: number;
        moduleEntitlements?: ModuleEntitlements;
        stripeMonthlyPriceId?: string | null;
        stripeAnnualPriceId?: string | null;
      };
      if (!body.planKey?.trim() || !body.name?.trim() || !body.moduleEntitlements) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Plan key, name, and module entitlements are required.' },
        });
        return true;
      }
      const key = body.planKey.trim().toLowerCase();
      const idx = commercial.plans.findIndex((p) => p.planKey === key);
      const saved: SubscriptionPlanRecord = {
        id: idx >= 0 ? commercial.plans[idx].id : crypto.randomUUID(),
        planKey: key,
        name: body.name.trim(),
        description: body.description?.trim() ?? '',
        isActive: body.isActive ?? true,
        isPublic: body.isPublic ?? true,
        sortOrder: idx >= 0 ? commercial.plans[idx].sortOrder : (commercial.plans.length + 1) * 10,
        monthlyPriceCents: Number(body.monthlyPriceCents ?? 0),
        annualPriceCents: Number(body.annualPriceCents ?? 0),
        currency: 'usd',
        trialDays: Number(body.trialDays ?? 14),
        maxUsers: Number(body.maxUsers ?? 10),
        maxWorkspaces: Number(body.maxWorkspaces ?? 3),
        aiTokensMonthlyLimit: Number(body.aiTokensMonthlyLimit ?? 500_000),
        aiRequestsMonthlyLimit: Number(body.aiRequestsMonthlyLimit ?? 2_000),
        storageLimitMb: Number(body.storageLimitMb ?? 5_120),
        workflowRunsMonthlyLimit: Number(body.workflowRunsMonthlyLimit ?? 250),
        moduleEntitlements: body.moduleEntitlements,
        stripeMonthlyPriceId: body.stripeMonthlyPriceId ?? null,
        stripeAnnualPriceId: body.stripeAnnualPriceId ?? null,
        createdAt: idx >= 0 ? commercial.plans[idx].createdAt : nowIso,
        updatedAt: nowIso,
      };
      if (idx >= 0) {
        commercial.plans[idx] = saved;
      } else {
        commercial.plans.push(saved);
      }

      // Update any subscriptions referencing this plan's display name
      for (const sub of commercial.subscriptionsByOrg.values()) {
        if (sub.planId === saved.id || sub.planKey === saved.planKey) {
          sub.planName = saved.name;
        }
      }

      commercial.platformAuditLogs.unshift({
        id: crypto.randomUUID(),
        adminEmail: principal.email,
        action: 'plan.upserted',
        targetType: 'subscription_plan',
        targetId: saved.id,
        summary: `Configured plan "${saved.name}" (${saved.planKey}) at $${(saved.monthlyPriceCents / 100).toFixed(0)}/mo.`,
        createdAt: nowIso,
      });

      res.status(200).json({ plan: saved, workspace: buildPlatformPayload() });
      return true;
    }

    const orgControlMatch = path.match(/^\/platform-admin\/organizations\/([^/]+)$/);
    if (method === 'PATCH' && orgControlMatch) {
      const targetOrgId = orgControlMatch[1];
      const targetOrg = allOrganizations.find((o) => o.id === targetOrgId);
      if (!targetOrg) {
        res.status(404).json({ error: { code: 'RESOURCE_NOT_FOUND', message: 'Organization not found.' } });
        return true;
      }

      const body = req.body as {
        orgStatus?: 'active' | 'suspended';
        planKey?: string;
        subscriptionStatus?: SubscriptionStatus;
        billingInterval?: BillingInterval;
        entitlementOverrides?: EntitlementOverrides;
        reason?: string;
      };

      if (body.orgStatus) {
        commercial.orgStatusByOrg.set(targetOrgId, body.orgStatus);
      }

      const existingSub = commercial.subscriptionsByOrg.get(targetOrgId);
      const targetPlan =
        (body.planKey ? commercial.plans.find((p) => p.planKey === body.planKey) : null) ??
        (existingSub ? commercial.plans.find((p) => p.id === existingSub.planId) : null) ??
        commercial.plans[0];

      if (body.planKey && !commercial.plans.some((p) => p.planKey === body.planKey)) {
        res.status(404).json({ error: { code: 'RESOURCE_NOT_FOUND', message: `Plan "${body.planKey}" not found.` } });
        return true;
      }

      if (body.planKey || body.subscriptionStatus || body.billingInterval || body.entitlementOverrides) {
        const prevStatus = existingSub?.status ?? 'trialing';
        const nextSub: OrganizationSubscriptionRecord = {
          id: existingSub?.id ?? crypto.randomUUID(),
          organizationId: targetOrgId,
          planId: targetPlan.id,
          planKey: targetPlan.planKey,
          planName: targetPlan.name,
          status: body.subscriptionStatus ?? prevStatus,
          billingInterval: body.billingInterval ?? existingSub?.billingInterval ?? 'monthly',
          providerKey: existingSub?.providerKey ?? getPaymentProviderStatus().activeProvider,
          providerCustomerId: existingSub?.providerCustomerId ?? null,
          providerSubscriptionId: existingSub?.providerSubscriptionId ?? null,
          trialStartsAt: existingSub?.trialStartsAt ?? null,
          trialEndsAt: existingSub?.trialEndsAt ?? null,
          currentPeriodStart: existingSub?.currentPeriodStart ?? nowIso,
          currentPeriodEnd: existingSub?.currentPeriodEnd ?? isoOffsetDays(30),
          cancelAtPeriodEnd: existingSub?.cancelAtPeriodEnd ?? false,
          canceledAt:
            body.subscriptionStatus === 'canceled' ? nowIso : existingSub?.canceledAt ?? null,
          entitlementOverrides: body.entitlementOverrides ?? existingSub?.entitlementOverrides ?? {},
          version: (existingSub?.version ?? 0) + 1,
          createdAt: existingSub?.createdAt ?? nowIso,
          updatedAt: nowIso,
        };
        commercial.subscriptionsByOrg.set(targetOrgId, nextSub);
        onUpdateOrgPlanTier(targetOrgId, targetPlan.planKey);

        const billLogs = commercial.billingAuditByOrg.get(targetOrgId) ?? [];
        billLogs.unshift({
          id: crypto.randomUUID(),
          organizationId: targetOrgId,
          subscriptionId: nextSub.id,
          actorType: 'platform_admin',
          actorId: principal.userId,
          actorLabel: principal.email,
          eventType: 'platform_admin.subscription_updated',
          previousState: { status: prevStatus, overrides: existingSub?.entitlementOverrides ?? {} },
          newState: {
            planKey: nextSub.planKey,
            status: nextSub.status,
            overrides: nextSub.entitlementOverrides,
          },
          reason: body.reason ?? 'Updated via Platform Super Admin console.',
          createdAt: nowIso,
        });
        commercial.billingAuditByOrg.set(targetOrgId, billLogs);
      }

      commercial.platformAuditLogs.unshift({
        id: crypto.randomUUID(),
        adminEmail: principal.email,
        action: 'organization.updated',
        targetType: 'organization',
        targetId: targetOrgId,
        summary: `Updated "${targetOrg.name}" (status=${body.orgStatus ?? 'unchanged'}, plan=${body.planKey ?? 'unchanged'}, subStatus=${body.subscriptionStatus ?? 'unchanged'}).`,
        createdAt: nowIso,
      });

      res.status(200).json({ ok: true, workspace: buildPlatformPayload() });
      return true;
    }

    if (method === 'POST' && path === '/platform-admin/support-notes') {
      const body = req.body as {
        organizationId?: string;
        category?: PlatformSupportNoteRecord['category'];
        note?: string;
      };
      const targetOrg = allOrganizations.find((o) => o.id === body.organizationId);
      if (!targetOrg || !body.category || !body.note?.trim()) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'Valid organization, category, and note are required.' },
        });
        return true;
      }
      const noteRecord: PlatformSupportNoteRecord = {
        id: crypto.randomUUID(),
        organizationId: targetOrg.id,
        organizationName: targetOrg.name,
        authorEmail: principal.email,
        category: body.category,
        note: body.note.trim(),
        resolved: false,
        createdAt: nowIso,
      };
      commercial.supportNotes.unshift(noteRecord);
      commercial.platformAuditLogs.unshift({
        id: crypto.randomUUID(),
        adminEmail: principal.email,
        action: 'support_note.created',
        targetType: 'organization',
        targetId: targetOrg.id,
        summary: `Added ${body.category} support note for "${targetOrg.name}".`,
        createdAt: nowIso,
      });
      res.status(201).json({ note: noteRecord, workspace: buildPlatformPayload() });
      return true;
    }
  }

  return false;
}
