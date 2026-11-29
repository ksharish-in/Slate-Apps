/**
 * Express API Routes for Commercial SaaS Subscriptions, Usage Metering,
 * Checkout Initiation, and Cryptographically Verified Payment Webhooks.
 *
 * Security invariants:
 * - Active organization is resolved strictly on the server from the verified session.
 * - Client requests can NEVER mark a subscription `active` or an invoice `paid`.
 * - Payment webhooks validate HMAC-SHA256 signatures over the exact raw request body
 *   using constant-time comparison and enforce 5-minute replay protection + idempotency.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  normalizeWebhookEvent,
  verifyWebhookSignature,
} from '../lib/billing/providers';
import {
  initiateSubscriptionCheckout,
  loadBillingWorkspace,
  processVerifiedPaymentWebhook,
  recordOrganizationUsageSnapshot,
  setSubscriptionCancelAtPeriodEnd,
  startFreeTrialForOrganization,
} from '../lib/billing/service';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  resolveAppOrigin,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const startTrialSchema = z
  .object({
    planKey: z.string().trim().min(2).max(64).regex(/^[a-z0-9_-]+$/i),
    billingInterval: z.enum(['monthly', 'annual']).default('monthly'),
  })
  .strict();

const initiateCheckoutSchema = z
  .object({
    planKey: z.string().trim().min(2).max(64).regex(/^[a-z0-9_-]+$/i),
    billingInterval: z.enum(['monthly', 'annual']).default('monthly'),
  })
  .strict();

const cancelScheduleSchema = z
  .object({
    cancelAtPeriodEnd: z.boolean(),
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

async function resolveBillingContext(
  req: Request,
  res: Response,
  requireManage: boolean,
) {
  const supabase = createSupabaseForExpress(req, res);
  const bootstrap = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
  if (!bootstrap.authenticated || !bootstrap.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for billing operations.',
    });
  }
  if (!bootstrap.activeOrganization) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'An active organization is required.',
    });
  }
  const perms = bootstrap.permissions;
  if (requireManage) {
    const allowed = perms.includes('billing.manage') || perms.includes('org.manage');
    if (!allowed) {
      throw new SupabaseFoundationError({
        code: 'FORBIDDEN',
        message: 'Missing billing.manage or org.manage permission.',
        publicMessage: 'Only organization Owners or Admins can modify subscription settings.',
      });
    }
  } else if (!perms.includes('org.read')) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Missing org.read permission.',
    });
  }

  return {
    supabase,
    userId: bootstrap.user.id,
    userEmail: bootstrap.user.email,
    actorLabel: bootstrap.user.fullName || bootstrap.user.email,
    organizationId: bootstrap.activeOrganization.id,
    organizationName: bootstrap.activeOrganization.name,
  };
}

export function getConfiguredWebhookSecret(provider: string): string | null {
  const normalized = provider.toLowerCase();
  if (normalized === 'stripe') {
    const stripeSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (stripeSecret) return stripeSecret;
  }
  const genericSecret = process.env.BILLING_WEBHOOK_SECRET?.trim();
  return genericSecret || null;
}

export function registerBillingRoutes(app: Express): void {
  // GET /api/billing/workspace — plans, subscription, entitlements, live usage, invoices & audit log
  app.get(
    '/api/billing/workspace',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveBillingContext(req, res, false);
        const payload = await loadBillingWorkspace(ctx.supabase, ctx.organizationId);
        res.status(200).json(payload);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/billing/trial — start database-configured free trial (once per organization)
  app.post(
    '/api/billing/trial',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveBillingContext(req, res, true);
        const input = parseStrict(startTrialSchema, req.body);
        const subscription = await startFreeTrialForOrganization({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          actorLabel: ctx.actorLabel,
          planKey: input.planKey,
          billingInterval: input.billingInterval,
        });
        const workspace = await loadBillingWorkspace(ctx.supabase, ctx.organizationId);
        res.status(201).json({ subscription, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/billing/checkout — initiate provider checkout (never fabricates payment success)
  app.post(
    '/api/billing/checkout',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveBillingContext(req, res, true);
        const input = parseStrict(initiateCheckoutSchema, req.body);
        const result = await initiateSubscriptionCheckout({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          organizationName: ctx.organizationName,
          userId: ctx.userId,
          userEmail: ctx.userEmail,
          planKey: input.planKey,
          billingInterval: input.billingInterval,
          appOrigin: resolveAppOrigin(req),
        });
        const workspace = await loadBillingWorkspace(ctx.supabase, ctx.organizationId);
        res.status(200).json({ result, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/billing/cancel-schedule — schedule or revert cancel_at_period_end
  app.post(
    '/api/billing/cancel-schedule',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveBillingContext(req, res, true);
        const input = parseStrict(cancelScheduleSchema, req.body);
        const subscription = await setSubscriptionCancelAtPeriodEnd({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          actorLabel: ctx.actorLabel,
          cancelAtPeriodEnd: input.cancelAtPeriodEnd,
        });
        const workspace = await loadBillingWorkspace(ctx.supabase, ctx.organizationId);
        res.status(200).json({ subscription, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/billing/usage/snapshot — persist a computed usage record for billing auditability
  app.post(
    '/api/billing/usage/snapshot',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveBillingContext(req, res, true);
        const snapshot = await recordOrganizationUsageSnapshot({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
        });
        const workspace = await loadBillingWorkspace(ctx.supabase, ctx.organizationId);
        res.status(201).json({ snapshot, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/billing/webhooks/:provider — HMAC-SHA256 verified, replay-protected, idempotent
  app.post(
    '/api/billing/webhooks/:provider',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const provider = String(req.params.provider ?? '').trim().toLowerCase();
        if (!['stripe', 'manual_invoice', 'billing'].includes(provider)) {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: `Unsupported webhook provider "${provider}".`,
            },
          });
          return;
        }

        const secret = getConfiguredWebhookSecret(provider);
        if (!secret) {
          res.status(503).json({
            error: {
              code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
              message:
                'Webhook signing secret is not configured on the server. Configure STRIPE_WEBHOOK_SECRET or BILLING_WEBHOOK_SECRET.',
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

        const providerKey = provider === 'stripe' ? 'stripe' : 'manual_invoice';
        let normalized;
        try {
          normalized = normalizeWebhookEvent(providerKey, rawBody);
        } catch (parseErr) {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message:
                parseErr instanceof Error
                  ? parseErr.message
                  : 'Webhook payload missing required event id or valid JSON.',
            },
          });
          return;
        }

        const outcome = await processVerifiedPaymentWebhook(normalized);
        res.status(200).json({ ok: true, ...outcome });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );
}
