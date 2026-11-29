/**
 * Express API Routes for Platform Super Administration.
 *
 * Security invariants:
 * - Strictly separated from organization-level permissions (`owner`/`admin` NEVER grant access).
 * - Every route enforces `requirePlatformAdminAccess()` verified strictly on the server via
 *   `public.platform_administrators` or server-only `SLATE_PLATFORM_ADMIN_EMAILS`.
 * - Ignores any client-provided admin toggles, role headers, or body claims.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  loadPlatformAdminWorkspace,
  platformCreateSupportNote,
  platformUpdateOrganizationControl,
  platformUpsertPlan,
} from '../lib/admin/platform-admin-service';
import { requirePlatformAdminAccess } from '../lib/admin/platform-auth';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  assertValidUuid,
  createSupabaseForExpress,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';

const moduleEntitlementsSchema = z
  .object({
    vault: z.boolean(),
    scout: z.boolean(),
    signal: z.boolean(),
    pulse: z.boolean(),
    flow: z.boolean(),
    verify: z.boolean(),
    agents: z.boolean(),
  })
  .strict();

const upsertPlanSchema = z
  .object({
    planKey: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9_-]+$/i, 'Plan key must use letters, digits, hyphens, or underscores.'),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).default(''),
    isActive: z.boolean().default(true),
    isPublic: z.boolean().default(true),
    monthlyPriceCents: z.number().int().min(0).max(100_000_000),
    annualPriceCents: z.number().int().min(0).max(1_000_000_000),
    trialDays: z.number().int().min(0).max(90),
    maxUsers: z.number().int().min(1).max(100_000),
    maxWorkspaces: z.number().int().min(1).max(10_000),
    aiTokensMonthlyLimit: z.number().int().min(0).max(10_000_000_000),
    aiRequestsMonthlyLimit: z.number().int().min(0).max(100_000_000),
    storageLimitMb: z.number().int().min(100).max(100_000_000),
    workflowRunsMonthlyLimit: z.number().int().min(0).max(100_000_000),
    moduleEntitlements: moduleEntitlementsSchema,
    stripeMonthlyPriceId: z.string().trim().max(120).optional().nullable(),
    stripeAnnualPriceId: z.string().trim().max(120).optional().nullable(),
  })
  .strict();

const entitlementOverridesSchema = z
  .object({
    maxUsers: z.number().int().min(1).max(100_000).optional(),
    maxWorkspaces: z.number().int().min(1).max(10_000).optional(),
    aiTokensMonthlyLimit: z.number().int().min(0).max(10_000_000_000).optional(),
    aiRequestsMonthlyLimit: z.number().int().min(0).max(100_000_000).optional(),
    storageLimitMb: z.number().int().min(100).max(100_000_000).optional(),
    workflowRunsMonthlyLimit: z.number().int().min(0).max(100_000_000).optional(),
    modules: moduleEntitlementsSchema.partial().optional(),
  })
  .strict();

const updateOrgControlSchema = z
  .object({
    orgStatus: z.enum(['active', 'suspended']).optional(),
    planKey: z.string().trim().min(2).max(64).regex(/^[a-z0-9_-]+$/i).optional(),
    subscriptionStatus: z
      .enum(['trialing', 'pending_payment', 'active', 'past_due', 'canceled', 'paused', 'expired'])
      .optional(),
    billingInterval: z.enum(['monthly', 'annual']).optional(),
    entitlementOverrides: entitlementOverridesSchema.optional(),
    reason: z.string().trim().max(400).optional(),
  })
  .strict();

const createSupportNoteSchema = z
  .object({
    organizationId: z.string().uuid(),
    category: z.enum(['support', 'billing', 'security', 'escalation']),
    note: z.string().trim().min(3).max(2000),
  })
  .strict();

function parseStrict<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues.map((i) => i.message).join(' ');
    throw new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message,
      publicMessage: message,
    });
  }
  return parsed.data;
}

export function registerPlatformAdminRoutes(app: Express): void {
  // GET /api/platform-admin/workspace
  app.get(
    '/api/platform-admin/workspace',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const supabase = createSupabaseForExpress(req, res);
        const admin = await requirePlatformAdminAccess(supabase, [
          'super_admin',
          'support_admin',
          'billing_admin',
        ]);
        const payload = await loadPlatformAdminWorkspace(admin);
        res.status(200).json(payload);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // PUT /api/platform-admin/plans — create or update DB-backed subscription plan pricing & limits
  app.put(
    '/api/platform-admin/plans',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const supabase = createSupabaseForExpress(req, res);
        const admin = await requirePlatformAdminAccess(supabase, ['super_admin', 'billing_admin']);
        const input = parseStrict(upsertPlanSchema, req.body);
        const plan = await platformUpsertPlan({
          admin,
          planKey: input.planKey,
          name: input.name,
          description: input.description,
          isActive: input.isActive,
          isPublic: input.isPublic,
          monthlyPriceCents: input.monthlyPriceCents,
          annualPriceCents: input.annualPriceCents,
          trialDays: input.trialDays,
          maxUsers: input.maxUsers,
          maxWorkspaces: input.maxWorkspaces,
          aiTokensMonthlyLimit: input.aiTokensMonthlyLimit,
          aiRequestsMonthlyLimit: input.aiRequestsMonthlyLimit,
          storageLimitMb: input.storageLimitMb,
          workflowRunsMonthlyLimit: input.workflowRunsMonthlyLimit,
          moduleEntitlements: input.moduleEntitlements,
          stripeMonthlyPriceId: input.stripeMonthlyPriceId ?? null,
          stripeAnnualPriceId: input.stripeAnnualPriceId ?? null,
        });
        const workspace = await loadPlatformAdminWorkspace(admin);
        res.status(200).json({ plan, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // PATCH /api/platform-admin/organizations/:orgId — org status, plan, sub status, overrides
  app.patch(
    '/api/platform-admin/organizations/:orgId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const supabase = createSupabaseForExpress(req, res);
        const admin = await requirePlatformAdminAccess(supabase, ['super_admin', 'billing_admin']);
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const input = parseStrict(updateOrgControlSchema, req.body);
        await platformUpdateOrganizationControl({
          admin,
          organizationId: orgId,
          orgStatus: input.orgStatus,
          planKey: input.planKey,
          subscriptionStatus: input.subscriptionStatus,
          billingInterval: input.billingInterval,
          entitlementOverrides: input.entitlementOverrides,
          reason: input.reason,
        });
        const workspace = await loadPlatformAdminWorkspace(admin);
        res.status(200).json({ ok: true, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/platform-admin/support-notes — support tool notes with platform audit log
  app.post(
    '/api/platform-admin/support-notes',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const supabase = createSupabaseForExpress(req, res);
        const admin = await requirePlatformAdminAccess(supabase, [
          'super_admin',
          'support_admin',
          'billing_admin',
        ]);
        const input = parseStrict(createSupportNoteSchema, req.body);
        const note = await platformCreateSupportNote({
          admin,
          organizationId: input.organizationId,
          category: input.category,
          note: input.note,
        });
        const workspace = await loadPlatformAdminWorkspace(admin);
        res.status(201).json({ note, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );
}
