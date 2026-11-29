/**
 * Express API Routes for Slate Signal — Monitoring Rules, Real Event Ingestion,
 * Deterministic Rule Alerts vs AI Observations, Assignment, Escalation & Resolution.
 *
 * Security invariants:
 * - Server-side authentication & organization/workspace resolution.
 * - Strict module RBAC: `signal.read`, `signal.manage_rules`, `signal.triage`.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  createAiSignalObservationRecord,
  createSignalRule,
  createSignalSource,
  ingestSignalEventAndEvaluate,
  loadSignalWorkspace,
  toggleSignalRule,
  updateSignalAlertLifecycle,
} from '../lib/signal/service';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const createSourceSchema = z
  .object({
    name: z.string().trim().min(2).max(140),
    sourceKey: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_.-]{1,63}$/i, 'Source key must use letters, digits, dots, dashes, or underscores.'),
    sourceType: z.enum(['webhook', 'api_poll', 'internal_module', 'kpi_threshold', 'manual_ingest']),
    description: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

const createRuleSchema = z
  .object({
    sourceId: z.string().uuid().optional().nullable(),
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().max(600).optional().nullable(),
    metricKey: z.string().trim().min(1).max(100),
    operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'contains', 'pct_change_gt']),
    thresholdValue: z.number().finite().optional().nullable(),
    thresholdText: z.string().trim().max(200).optional().nullable(),
    priority: z.enum(['critical', 'high', 'medium', 'low']).default('high'),
    escalationTarget: z.string().trim().max(140).optional().nullable(),
    escalationSlaMinutes: z.number().int().min(5).max(10080).default(60),
  })
  .strict();

const toggleRuleSchema = z
  .object({
    isEnabled: z.boolean(),
  })
  .strict();

const ingestEventSchema = z
  .object({
    sourceId: z.string().uuid(),
    eventType: z.string().trim().min(2).max(100),
    metricKey: z.string().trim().min(1).max(100),
    metricValue: z.number().finite().optional().nullable(),
    previousValue: z.number().finite().optional().nullable(),
    textValue: z.string().trim().max(500).optional().nullable(),
    payload: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const aiObservationSchema = z
  .object({
    focusPrompt: z.string().trim().max(400).optional(),
  })
  .strict();

const alertActionSchema = z
  .object({
    action: z.enum(['assign', 'acknowledge', 'escalate', 'resolve']),
    assignedToName: z.string().trim().max(120).optional(),
    escalatedTo: z.string().trim().max(140).optional(),
    resolutionNote: z.string().trim().max(600).optional(),
  })
  .strict();

function parseStrict<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join(' ');
    throw new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message: msg,
      publicMessage: msg,
    });
  }
  return parsed.data;
}

async function resolveSignalContext(
  req: Request,
  res: Response,
  requiredPermission: 'signal.read' | 'signal.manage_rules' | 'signal.triage',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate Signal.',
      publicMessage: 'You must be signed in to access Slate Signal.',
    });
  }
  if (!session.activeOrganization || !session.activeWorkspace) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Active organization and workspace required.',
      publicMessage: 'Select or create an organization workspace first.',
    });
  }

  const allowed =
    session.permissions.includes(requiredPermission) ||
    (requiredPermission !== 'signal.read' && session.permissions.includes('org.manage'));

  if (!allowed) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Missing required permission "${requiredPermission}".`,
      publicMessage: `Your role does not include "${requiredPermission}" permission.`,
    });
  }

  return {
    supabase,
    userId: session.user.id,
    actorName: session.user.fullName || session.user.email || 'Operator',
    organizationId: session.activeOrganization.id,
    workspaceId: session.activeWorkspace.id,
  };
}

export function registerSignalRoutes(app: Express): void {
  app.get('/api/signal/workspace', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveSignalContext(req, res, 'signal.read');
      const payload = await loadSignalWorkspace(ctx.supabase, ctx.organizationId, ctx.workspaceId);
      res.status(200).json(payload);
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/signal/sources', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveSignalContext(req, res, 'signal.manage_rules');
      const input = parseStrict(createSourceSchema, req.body);
      const source = await createSignalSource({ ...ctx, ...input });
      res.status(201).json({ source });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/signal/rules', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveSignalContext(req, res, 'signal.manage_rules');
      const input = parseStrict(createRuleSchema, req.body);
      const rule = await createSignalRule({ ...ctx, ...input });
      res.status(201).json({ rule });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.patch(
    '/api/signal/rules/:ruleId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveSignalContext(req, res, 'signal.manage_rules');
        const ruleId = assertValidUuid(req.params.ruleId, 'rule');
        const input = parseStrict(toggleRuleSchema, req.body);
        const rule = await toggleSignalRule({ ...ctx, ruleId, isEnabled: input.isEnabled });
        res.status(200).json({ rule });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post('/api/signal/events', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveSignalContext(req, res, 'signal.manage_rules');
      const input = parseStrict(ingestEventSchema, req.body);
      const result = await ingestSignalEventAndEvaluate({ ...ctx, ...input });
      res.status(201).json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post(
    '/api/signal/observations',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveSignalContext(req, res, 'signal.triage');
        const input = parseStrict(aiObservationSchema, req.body ?? {});
        const alert = await createAiSignalObservationRecord({
          ...ctx,
          focusPrompt: input.focusPrompt,
        });
        res.status(201).json({ alert });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/signal/alerts/:alertId/action',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveSignalContext(req, res, 'signal.triage');
        const alertId = assertValidUuid(req.params.alertId, 'alert');
        const input = parseStrict(alertActionSchema, req.body);
        const alert = await updateSignalAlertLifecycle({
          ...ctx,
          alertId,
          ...input,
        });
        res.status(200).json({ alert });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );
}
