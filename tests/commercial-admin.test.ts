/**
 * Automated Test Suite for Slate AI Commercial SaaS Subscriptions,
 * Payment Webhooks (HMAC-SHA256 & Idempotency), Usage/Entitlement Calculations,
 * Organization Administration, Separated Platform Super Administration, and
 * Migration 0013 Row Level Security Invariants.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  normalizeWebhookEvent,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../lib/billing/providers';
import {
  calculateUsageMeters,
  computeEffectiveEntitlements,
  computeMonthlyRecurringRevenueCents,
  isModuleEntitled,
  validateSubscriptionTransition,
} from '../lib/billing/state-machine';
import type { BillingUsageRecord, SubscriptionPlanRecord } from '../lib/billing/types';
import {
  BILLING_NAV_ITEM,
  PLATFORM_ADMIN_NAV_ITEM,
  canAccessNavItem,
  resolveNavItemByPath,
} from '../lib/supabase/navigation';
import { createApiApp } from '../server/app';
import { resetReviewModeStateForTests } from '../server/review-mode';

function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const app = createApiApp();
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

const SAMPLE_PLAN: SubscriptionPlanRecord = {
  id: 'plan-growth',
  planKey: 'growth',
  name: 'Growth',
  description: 'Growth tier',
  isActive: true,
  isPublic: true,
  sortOrder: 20,
  monthlyPriceCents: 39900,
  annualPriceCents: 399000,
  currency: 'usd',
  trialDays: 14,
  maxUsers: 50,
  maxWorkspaces: 10,
  aiTokensMonthlyLimit: 1_000_000,
  aiRequestsMonthlyLimit: 10_000,
  storageLimitMb: 10_000,
  workflowRunsMonthlyLimit: 1_000,
  moduleEntitlements: {
    vault: true,
    scout: true,
    signal: true,
    pulse: true,
    flow: false,
    verify: true,
    agents: false,
  },
  stripeMonthlyPriceId: null,
  stripeAnnualPriceId: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe('Commercial Billing State Machine, Usage & Entitlements', () => {
  it('blocks user actors from self-activating paid subscriptions or setting past_due', () => {
    expect(
      validateSubscriptionTransition({
        from: 'trialing',
        to: 'active',
        actor: 'user',
      }).allowed,
    ).toBe(false);

    expect(
      validateSubscriptionTransition({
        from: 'pending_payment',
        to: 'active',
        actor: 'user',
      }).allowed,
    ).toBe(false);

    expect(
      validateSubscriptionTransition({
        from: 'active',
        to: 'past_due',
        actor: 'user',
      }).allowed,
    ).toBe(false);

    // User may initiate checkout (pending_payment) or cancel
    expect(
      validateSubscriptionTransition({
        from: 'trialing',
        to: 'pending_payment',
        actor: 'user',
      }).allowed,
    ).toBe(true);
  });

  it('requires paymentVerified=true for webhooks to activate a subscription', () => {
    expect(
      validateSubscriptionTransition({
        from: 'pending_payment',
        to: 'active',
        actor: 'webhook',
        paymentVerified: false,
      }).allowed,
    ).toBe(false);

    expect(
      validateSubscriptionTransition({
        from: 'pending_payment',
        to: 'active',
        actor: 'webhook',
        paymentVerified: true,
      }).allowed,
    ).toBe(true);

    expect(
      validateSubscriptionTransition({
        from: 'active',
        to: 'past_due',
        actor: 'webhook',
      }).allowed,
    ).toBe(true);
  });

  it('merges plan entitlements with platform admin per-org overrides accurately', () => {
    const base = computeEffectiveEntitlements(SAMPLE_PLAN, null);
    expect(base.hasOverrides).toBe(false);
    expect(isModuleEntitled({ status: 'active' }, base, 'flow').entitled).toBe(false);
    expect(base.maxUsers).toBe(50);

    const overridden = computeEffectiveEntitlements(SAMPLE_PLAN, {
      maxUsers: 120,
      aiTokensMonthlyLimit: 2_500_000,
      modules: { flow: true, agents: true },
    });
    expect(overridden.hasOverrides).toBe(true);
    expect(overridden.maxUsers).toBe(120);
    expect(overridden.aiTokensMonthlyLimit).toBe(2_500_000);
    expect(isModuleEntitled({ status: 'active' }, overridden, 'flow').entitled).toBe(true);
    expect(isModuleEntitled({ status: 'active' }, overridden, 'agents').entitled).toBe(true);
    expect(isModuleEntitled({ status: 'active' }, overridden, 'vault').entitled).toBe(true);
    expect(isModuleEntitled({ status: 'canceled' }, overridden, 'vault').entitled).toBe(false);
  });

  it('calculates usage meters (ok, warning, exceeded) and counts MRR strictly for active subs', () => {
    const entitlements = computeEffectiveEntitlements(SAMPLE_PLAN, null);
    const usage: BillingUsageRecord = {
      id: 'u-1',
      organizationId: 'org-1',
      periodStart: new Date().toISOString(),
      periodEnd: new Date().toISOString(),
      activeUsersCount: 10, // 20% -> ok
      workspacesCount: 8, // 80% -> warning
      aiTokensUsed: 1_050_000, // 105% -> exceeded
      aiRequestsCount: 500,
      storageUsedMb: 2500,
      workflowRunsCount: 900, // 90% -> warning
      estimatedAiCostUsd: 1.45,
      sourceBreakdown: {},
      computedAt: new Date().toISOString(),
    };

    const meters = calculateUsageMeters(usage, entitlements);
    const byKey = new Map(meters.map((m) => [m.key, m]));
    expect(byKey.get('users')?.status).toBe('ok');
    expect(byKey.get('workspaces')?.status).toBe('warning');
    expect(byKey.get('ai_tokens')?.status).toBe('exceeded');
    expect(byKey.get('workflow_runs')?.status).toBe('warning');

    // MRR strictly excludes trialing, pending_payment, past_due, canceled
    expect(computeMonthlyRecurringRevenueCents(SAMPLE_PLAN, 'active', 'monthly')).toBe(39900);
    expect(computeMonthlyRecurringRevenueCents(SAMPLE_PLAN, 'active', 'annual')).toBe(
      Math.round(399000 / 12),
    );
    expect(computeMonthlyRecurringRevenueCents(SAMPLE_PLAN, 'trialing', 'monthly')).toBe(0);
    expect(computeMonthlyRecurringRevenueCents(SAMPLE_PLAN, 'pending_payment', 'monthly')).toBe(0);
    expect(computeMonthlyRecurringRevenueCents(SAMPLE_PLAN, 'past_due', 'monthly')).toBe(0);
    expect(computeMonthlyRecurringRevenueCents(SAMPLE_PLAN, 'canceled', 'monthly')).toBe(0);
  });

  it('verifies HMAC-SHA256 webhook signatures and rejects tampered or stale timestamps', () => {
    const secret = 'whsec_test_unit_signing_key';
    const rawBody = JSON.stringify({ id: 'evt_unit_1', type: 'invoice.paid' });
    const nowSec = Math.floor(Date.now() / 1000);
    const validSig = signWebhookPayload(rawBody, secret, nowSec);

    expect(
      verifyWebhookSignature({ rawBody, signatureHeader: validSig, secret, nowSeconds: nowSec })
        .valid,
    ).toBe(true);

    // Tampered body fails
    expect(
      verifyWebhookSignature({
        rawBody: `${rawBody} `,
        signatureHeader: validSig,
        secret,
        nowSeconds: nowSec,
      }).valid,
    ).toBe(false);

    // Wrong secret fails
    expect(
      verifyWebhookSignature({
        rawBody,
        signatureHeader: validSig,
        secret: 'whsec_wrong_secret',
        nowSeconds: nowSec,
      }).valid,
    ).toBe(false);

    // Replay > 5 minutes old fails
    const staleSig = signWebhookPayload(rawBody, secret, nowSec - 400);
    expect(
      verifyWebhookSignature({
        rawBody,
        signatureHeader: staleSig,
        secret,
        nowSeconds: nowSec,
      }).valid,
    ).toBe(false);

    // Normalizes Stripe-style payload cleanly
    const normalized = normalizeWebhookEvent('stripe', rawBody);
    expect(normalized.providerEventId).toBe('evt_unit_1');
    expect(normalized.eventType).toBe('invoice.paid');
  });

  it('strictly separates Platform Super Admin nav access from Organization Owner permissions', () => {
    const ownerPerms = ['org.read', 'org.manage', 'org.delete', 'billing.manage', 'members.manage_roles'];
    expect(resolveNavItemByPath('/command-center/billing').id).toBe('billing');
    expect(resolveNavItemByPath('/command-center/platform-admin').id).toBe('platform-admin');

    expect(canAccessNavItem(BILLING_NAV_ITEM, ownerPerms)).toBe(true);
    // Org owner permissions NEVER grant Platform Admin access
    expect(canAccessNavItem(PLATFORM_ADMIN_NAV_ITEM, ownerPerms)).toBe(false);
    expect(
      canAccessNavItem(PLATFORM_ADMIN_NAV_ITEM, ownerPerms, { isPlatformAdmin: false }),
    ).toBe(false);
    expect(
      canAccessNavItem(PLATFORM_ADMIN_NAV_ITEM, [], { isPlatformAdmin: true }),
    ).toBe(true);
  });
});

describe('Commercial SaaS, Webhook & Platform Admin HTTP Security E2E', () => {
  let server: http.Server;
  let baseUrl: string;
  const savedEnv: Record<string, string | undefined> = {};

  beforeAll(async () => {
    savedEnv.SLATE_PLATFORM_ADMIN_EMAILS = process.env.SLATE_PLATFORM_ADMIN_EMAILS;
    savedEnv.STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
    savedEnv.BILLING_WEBHOOK_SECRET = process.env.BILLING_WEBHOOK_SECRET;
    savedEnv.SLATE_REVIEW_PASSWORD = process.env.SLATE_REVIEW_PASSWORD;
    savedEnv.SLATE_REVIEW_EMAIL = process.env.SLATE_REVIEW_EMAIL;

    const started = await startTestServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterEach(() => {
    resetReviewModeStateForTests();
    delete process.env.SLATE_PLATFORM_ADMIN_EMAILS;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.BILLING_WEBHOOK_SECRET;
    delete process.env.SLATE_REVIEW_PASSWORD;
    delete process.env.SLATE_REVIEW_EMAIL;
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function loginReviewAs(email: string, password: string): Promise<{
    token: string;
    session: {
      activeOrganization: { id: string; name: string };
      platformAdmin?: { isPlatformAdmin: boolean; role: string | null };
    };
  }> {
    const res = await fetch(`${baseUrl}/api/review/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
      },
      body: JSON.stringify({ email, password }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as {
      token: string;
      session: {
        activeOrganization: { id: string; name: string };
        platformAdmin?: { isPlatformAdmin: boolean; role: string | null };
      };
    };
  }

  it('rejects Org Owner from /api/platform-admin/* with 403 even with spoofed headers', async () => {
    // Only superadmin@slate-platform.io is authorized as a Platform Super Admin
    process.env.SLATE_PLATFORM_ADMIN_EMAILS = 'superadmin@slate-platform.io';

    const { token, session } = await loginReviewAs('tenant-owner@acme.example', 'StrongPass#2026');
    expect(session.platformAdmin?.isPlatformAdmin).toBe(false);

    // Org Owner CAN access Org Admin & Billing
    const orgAdminRes = await fetch(`${baseUrl}/api/org-admin/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(orgAdminRes.status).toBe(200);

    // Org Owner CANNOT access Platform Super Admin even if spoofing headers/body
    const platformGet = await fetch(`${baseUrl}/api/platform-admin/workspace`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Platform-Admin': 'true',
        'X-Super-Admin': '1',
      },
    });
    expect(platformGet.status).toBe(403);

    const platformPlanPut = await fetch(`${baseUrl}/api/platform-admin/plans`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        planKey: 'starter',
        name: 'Hijacked Plan',
        description: 'Should fail',
        isActive: true,
        isPublic: true,
        monthlyPriceCents: 0,
        annualPriceCents: 0,
        trialDays: 30,
        maxUsers: 999,
        maxWorkspaces: 999,
        aiTokensMonthlyLimit: 9999999,
        aiRequestsMonthlyLimit: 99999,
        storageLimitMb: 99999,
        workflowRunsMonthlyLimit: 9999,
        moduleEntitlements: {
          vault: true,
          scout: true,
          signal: true,
          pulse: true,
          flow: true,
          verify: true,
          agents: true,
        },
      }),
    });
    expect(platformPlanPut.status).toBe(403);
  });

  it('never fabricates payment success on checkout, and activates strictly on HMAC-verified idempotent webhook', async () => {
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_live_e2e_test_secret';
    const { token, session } = await loginReviewAs('billing-owner@acme.example', 'StrongPass#2026');
    const orgId = session.activeOrganization.id;

    // 1. Checkout records pending_payment + unpaid invoice (NEVER active or paid!)
    const checkoutRes = await fetch(`${baseUrl}/api/billing/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ planKey: 'growth', billingInterval: 'monthly' }),
    });
    expect(checkoutRes.status).toBe(200);
    const checkoutBody = (await checkoutRes.json()) as {
      result: {
        mode: string;
        subscription: { status: string; planKey: string };
        pendingInvoice: { status: string; amountPaidCents: number; amountDueCents: number };
      };
    };
    expect(checkoutBody.result.subscription.status).toBe('pending_payment');
    expect(checkoutBody.result.pendingInvoice.status).toBe('pending_payment');
    expect(checkoutBody.result.pendingInvoice.amountPaidCents).toBe(0);
    expect(checkoutBody.result.pendingInvoice.amountDueCents).toBe(39900);

    // 2. Unsigned webhook -> 401
    const rawEvent = JSON.stringify({
      id: 'evt_e2e_paid_001',
      type: 'invoice.paid',
      data: {
        object: {
          id: 'in_e2e_paid_001',
          subscription: 'sub_e2e_001',
          customer: 'cus_e2e_001',
          amount_due: 39900,
          amount_paid: 39900,
          currency: 'usd',
          metadata: {
            organization_id: orgId,
            plan_key: 'growth',
            billing_interval: 'monthly',
          },
        },
      },
    });

    const unsignedRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawEvent,
    });
    expect(unsignedRes.status).toBe(401);

    // 3. Invalid HMAC signature -> 401
    const badSigRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': 't=1700000000,v1=0000000000000000000000000000000000000000000000000000000000000000',
      },
      body: rawEvent,
    });
    expect(badSigRes.status).toBe(401);

    // 4. Valid HMAC signature -> 200 processed, activates subscription & marks invoice paid
    const validSig = signWebhookPayload(rawEvent, process.env.STRIPE_WEBHOOK_SECRET);
    const validRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': validSig,
      },
      body: rawEvent,
    });
    expect(validRes.status).toBe(200);
    const validBody = (await validRes.json()) as {
      status: string;
      subscriptionStatus: string;
    };
    expect(validBody.status).toBe('processed');
    expect(validBody.subscriptionStatus).toBe('active');

    // 5. Exact duplicate replay -> 200 duplicate_ignored (idempotent!)
    const replayRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Stripe-Signature': validSig,
      },
      body: rawEvent,
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { status: string };
    expect(replayBody.status).toBe('duplicate_ignored');

    // Verify billing workspace now shows active subscription, 1 paid invoice, and audit log
    const billingRes = await fetch(`${baseUrl}/api/billing/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(billingRes.status).toBe(200);
    const billingData = (await billingRes.json()) as {
      subscription: { status: string; planKey: string };
      invoices: Array<{ status: string; providerInvoiceId: string | null }>;
      auditLogs: Array<{ eventType: string }>;
    };
    expect(billingData.subscription.status).toBe('active');
    expect(billingData.subscription.planKey).toBe('growth');
    const paidMatches = billingData.invoices.filter(
      (i) => i.providerInvoiceId === 'in_e2e_paid_001' && i.status === 'paid',
    );
    expect(paidMatches).toHaveLength(1);
    expect(billingData.auditLogs.some((a) => a.eventType === 'webhook.invoice.paid')).toBe(true);

    // 6. Payment failed webhook transitions active -> past_due
    const failedEvent = JSON.stringify({
      id: 'evt_e2e_failed_002',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_e2e_failed_002',
          subscription: 'sub_e2e_001',
          amount_due: 39900,
          amount_paid: 0,
          metadata: { organization_id: orgId },
        },
      },
    });
    const failedSig = signWebhookPayload(failedEvent, process.env.STRIPE_WEBHOOK_SECRET);
    const failedRes = await fetch(`${baseUrl}/api/billing/webhooks/stripe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': failedSig },
      body: failedEvent,
    });
    expect(failedRes.status).toBe(200);
    const failedBody = (await failedRes.json()) as { subscriptionStatus: string };
    expect(failedBody.subscriptionStatus).toBe('past_due');
  });

  it('supports authorized Platform Super Admin plan configuration, org overrides, and Org Admin CRUD', async () => {
    process.env.SLATE_PLATFORM_ADMIN_EMAILS = 'ops-superadmin@slate.internal';
    const { token, session } = await loginReviewAs('ops-superadmin@slate.internal', 'StrongPass#2026');
    expect(session.platformAdmin?.isPlatformAdmin).toBe(true);

    // Create Department, Team, Integration in Org Admin
    const deptRes = await fetch(`${baseUrl}/api/org-admin/departments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: 'Legal & Risk', code: 'LEG', leadName: 'Dana Brooks' }),
    });
    expect(deptRes.status).toBe(201);
    const deptData = (await deptRes.json()) as { department: { id: string; code: string } };
    expect(deptData.department.code).toBe('LEG');

    const teamRes = await fetch(`${baseUrl}/api/org-admin/teams`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: 'Contract Review Pod', departmentId: deptData.department.id }),
    });
    expect(teamRes.status).toBe(201);

    const intRes = await fetch(`${baseUrl}/api/org-admin/integrations`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        integrationKey: 'pagerduty_alerts',
        displayName: 'PagerDuty Escalations',
        category: 'messaging',
        status: 'connected',
        endpointHost: 'events.pagerduty.com',
      }),
    });
    expect(intRes.status).toBe(200);

    // Platform Super Admin updates DB-backed plan pricing dynamically
    const planRes = await fetch(`${baseUrl}/api/platform-admin/plans`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        planKey: 'scale',
        name: 'Scale',
        description: 'Custom mid-market tier configured via Platform Admin.',
        isActive: true,
        isPublic: true,
        monthlyPriceCents: 79900,
        annualPriceCents: 799000,
        trialDays: 21,
        maxUsers: 150,
        maxWorkspaces: 40,
        aiTokensMonthlyLimit: 15_000_000,
        aiRequestsMonthlyLimit: 40_000,
        storageLimitMb: 153_600,
        workflowRunsMonthlyLimit: 15_000,
        moduleEntitlements: {
          vault: true,
          scout: true,
          signal: true,
          pulse: true,
          flow: true,
          verify: true,
          agents: true,
        },
      }),
    });
    expect(planRes.status).toBe(200);
    const planPayload = (await planRes.json()) as {
      plan: { planKey: string; monthlyPriceCents: number };
      workspace: { plans: Array<{ planKey: string }> };
    };
    expect(planPayload.plan.planKey).toBe('scale');
    expect(planPayload.plan.monthlyPriceCents).toBe(79900);
    expect(planPayload.workspace.plans.some((p) => p.planKey === 'scale')).toBe(true);

    // Platform Super Admin applies entitlement overrides + support note
    const orgPatchRes = await fetch(
      `${baseUrl}/api/platform-admin/organizations/${session.activeOrganization.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SlateAI',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          planKey: 'scale',
          subscriptionStatus: 'active',
          entitlementOverrides: { maxUsers: 250 },
          reason: 'Enterprise contract addendum',
        }),
      },
    );
    expect(orgPatchRes.status).toBe(200);
    const orgPatchBody = (await orgPatchRes.json()) as {
      workspace: {
        analytics: { mrrCents: number };
        organizations: Array<{ id: string; planKey: string; entitlementOverrides: { maxUsers?: number } }>;
      };
    };
    const updatedOrg = orgPatchBody.workspace.organizations.find(
      (o) => o.id === session.activeOrganization.id,
    );
    expect(updatedOrg?.planKey).toBe('scale');
    expect(updatedOrg?.entitlementOverrides.maxUsers).toBe(250);
    expect(orgPatchBody.workspace.analytics.mrrCents).toBeGreaterThanOrEqual(79900);

    const noteRes = await fetch(`${baseUrl}/api/platform-admin/support-notes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        organizationId: session.activeOrganization.id,
        category: 'billing',
        note: 'Confirmed custom seat limit override for Q4 rollout.',
      }),
    });
    expect(noteRes.status).toBe(201);
  });
});

describe('Migration 0013 Commercial SaaS & Platform Admin RLS Audit', () => {
  it('enables RLS on every commercial/admin table, uses SECURITY INVOKER for is_platform_admin, and enforces webhook idempotency', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261129001300_commercial_saas_billing_and_admin.sql',
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, 'utf8');

    const tables = [
      'platform_administrators',
      'subscription_plans',
      'organization_subscriptions',
      'billing_usage_records',
      'billing_invoices',
      'billing_webhook_events',
      'billing_audit_logs',
      'departments',
      'organization_integrations',
      'organization_audit_logs',
      'platform_admin_audit_logs',
      'platform_support_notes',
    ];

    for (const table of tables) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'),
      );
    }

    // Platform admin lookup must be SECURITY INVOKER and restricted to own active row
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.is_platform_admin\(\)/i);
    expect(sql).toMatch(/SECURITY INVOKER/i);
    expect(sql).toMatch(/user_id\s*=\s*auth\.uid\(\)\s+AND\s+is_active\s*=\s*true/i);

    // Webhook idempotency unique key on provider_event_id
    expect(sql).toMatch(/provider_event_id\s+TEXT\s+NOT NULL\s+UNIQUE/i);

    // Database-backed commercial plans seeded
    expect(sql).toMatch(/'starter'/);
    expect(sql).toMatch(/'growth'/);
    expect(sql).toMatch(/'enterprise'/);
  });
});
