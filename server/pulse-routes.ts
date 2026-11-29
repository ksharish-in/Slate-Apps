/**
 * Express API Routes for Slate Pulse — Validated Datasets, SQL-Backed KPI Definitions,
 * Historical Snapshots, Dashboard Builder, Executive Reports & Grounded NL Analytics.
 *
 * Security invariants:
 * - Server-side authentication & organization/workspace resolution.
 * - Strict module RBAC: `pulse.read` for reads/NL queries, `pulse.manage` (or `org.manage`) for mutations.
 * - All SQL aggregations run parameterized against validated tenant datasets.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  createPulseKpiAndComputeSnapshots,
  createValidatedPulseDataset,
  generatePulseReport,
  loadPulseWorkspace,
  recomputePulseKpiSnapshots,
  runPulseNaturalLanguageQuery,
  savePulseDashboard,
} from '../lib/pulse/service';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const columnSchemaItem = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/, 'Column names must be valid SQL identifiers.'),
  type: z.enum(['string', 'number', 'currency_usd', 'percent', 'date']),
  required: z.boolean().optional(),
});

const createDatasetSchema = z
  .object({
    name: z.string().trim().min(2).max(160),
    datasetKey: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_.-]{1,63}$/i, 'Dataset key must use letters, digits, dots, dashes, or underscores.'),
    description: z.string().trim().max(500).optional().nullable(),
    sourceSystem: z.string().trim().max(80).optional(),
    schema: z.array(columnSchemaItem).min(1).max(30),
    rows: z.array(z.record(z.string(), z.unknown())).max(500).optional(),
    csvText: z.string().max(250_000).optional(),
  })
  .strict();

const createKpiSchema = z
  .object({
    datasetId: z.string().uuid(),
    kpiKey: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9_.-]{1,63}$/i, 'KPI key must use letters, digits, dots, dashes, or underscores.'),
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().max(500).optional().nullable(),
    aggregation: z.enum(['sum', 'avg', 'min', 'max', 'count', 'ratio']),
    valueColumn: z.string().trim().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/),
    denominatorColumn: z
      .string()
      .trim()
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
      .optional()
      .nullable(),
    periodColumn: z
      .string()
      .trim()
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
      .optional()
      .nullable(),
    filterColumn: z
      .string()
      .trim()
      .regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/)
      .optional()
      .nullable(),
    filterValue: z.string().trim().max(120).optional().nullable(),
    unit: z.enum(['currency_usd', 'percent', 'number', 'count', 'days']).default('number'),
    targetValue: z.number().finite().optional().nullable(),
    direction: z.enum(['higher_is_better', 'lower_is_better']).default('higher_is_better'),
  })
  .strict();

const dashboardWidgetSchema = z.object({
  id: z.string().trim().min(1).max(80),
  widgetType: z.enum(['kpi_card', 'trend_line', 'category_bar', 'snapshot_table']),
  title: z.string().trim().min(2).max(120),
  kpiId: z.string().uuid().optional().nullable(),
  datasetId: z.string().uuid().optional().nullable(),
  groupByColumn: z.string().trim().max(64).optional().nullable(),
  valueColumn: z.string().trim().max(64).optional().nullable(),
  span: z.union([z.literal(1), z.literal(2)]).default(1),
});

const saveDashboardSchema = z
  .object({
    dashboardId: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(160),
    description: z.string().trim().max(500).optional().nullable(),
    layout: z.array(dashboardWidgetSchema).min(1).max(12),
  })
  .strict();

const createReportSchema = z
  .object({
    title: z.string().trim().min(3).max(220),
    dashboardId: z.string().uuid().optional().nullable(),
  })
  .strict();

const nlQuerySchema = z
  .object({
    question: z.string().trim().min(3).max(500),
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

async function resolvePulseContext(
  req: Request,
  res: Response,
  requiredPermission: 'pulse.read' | 'pulse.manage',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate Pulse.',
      publicMessage: 'You must be signed in to access Slate Pulse.',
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
    (requiredPermission === 'pulse.manage' && session.permissions.includes('org.manage'));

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
    organizationId: session.activeOrganization.id,
    workspaceId: session.activeWorkspace.id,
  };
}

export function registerPulseRoutes(app: Express): void {
  app.get('/api/pulse/workspace', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolvePulseContext(req, res, 'pulse.read');
      const payload = await loadPulseWorkspace(ctx.supabase, ctx.organizationId, ctx.workspaceId);
      res.status(200).json(payload);
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/pulse/datasets', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolvePulseContext(req, res, 'pulse.manage');
      const input = parseStrict(createDatasetSchema, req.body);
      const dataset = await createValidatedPulseDataset({ ...ctx, ...input });
      res.status(201).json({ dataset });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/pulse/kpis', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolvePulseContext(req, res, 'pulse.manage');
      const input = parseStrict(createKpiSchema, req.body);
      const result = await createPulseKpiAndComputeSnapshots({ ...ctx, ...input });
      res.status(201).json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post(
    '/api/pulse/kpis/:kpiId/compute',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolvePulseContext(req, res, 'pulse.manage');
        const kpiId = assertValidUuid(req.params.kpiId, 'kpi');
        const snapshots = await recomputePulseKpiSnapshots({ ...ctx, kpiId });
        res.status(200).json({ snapshots });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/pulse/dashboards',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolvePulseContext(req, res, 'pulse.manage');
        const input = parseStrict(saveDashboardSchema, req.body);
        const dashboard = await savePulseDashboard({ ...ctx, ...input });
        res.status(201).json({ dashboard });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post('/api/pulse/reports', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolvePulseContext(req, res, 'pulse.manage');
      const input = parseStrict(createReportSchema, req.body);
      const report = await generatePulseReport({
        ...ctx,
        title: input.title,
        dashboardId: input.dashboardId ?? null,
      });
      res.status(201).json({ report });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post(
    '/api/pulse/analytics/query',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolvePulseContext(req, res, 'pulse.read');
        const input = parseStrict(nlQuerySchema, req.body);
        const result = await runPulseNaturalLanguageQuery({
          ...ctx,
          question: input.question,
        });
        res.status(200).json(result);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );
}
