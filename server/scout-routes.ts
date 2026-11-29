/**
 * Express API Routes for Slate Scout — Research Missions, Topics, Authorized Sources,
 * Verified Findings, Competitor Research, Scheduled Monitoring & Research Reports.
 *
 * Security invariants:
 * - Server-side authentication & organization/workspace resolution.
 * - Strict module RBAC: `scout.read` for reads, `scout.manage` (or `org.manage`) for mutations.
 * - All external source URLs validated against SSRF rules.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  createScoutMission,
  createScoutSource,
  createScoutTopic,
  generateScoutReport,
  loadScoutWorkspace,
  runScoutMission,
  updateScoutMissionSchedule,
} from '../lib/scout/service';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const createMissionSchema = z
  .object({
    title: z.string().trim().min(2).max(180),
    objective: z.string().trim().min(4).max(2000),
    missionType: z.enum([
      'market_intelligence',
      'competitor_research',
      'regulatory_watch',
      'technology_radar',
    ]),
    scheduleCadence: z.enum(['manual', 'hourly', 'daily', 'weekly']).default('manual'),
    competitorNames: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  })
  .strict();

const updateMissionSchema = z
  .object({
    status: z.enum(['draft', 'active', 'paused', 'completed', 'archived']).optional(),
    scheduleCadence: z.enum(['manual', 'hourly', 'daily', 'weekly']).optional(),
  })
  .strict();

const createTopicSchema = z
  .object({
    missionId: z.string().uuid(),
    name: z.string().trim().min(2).max(140),
    keywords: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
    category: z
      .enum(['market', 'competitor', 'regulatory', 'pricing', 'product', 'supply_chain'])
      .default('market'),
    priority: z.enum(['high', 'medium', 'low']).default('medium'),
  })
  .strict();

const createSourceSchema = z
  .object({
    name: z.string().trim().min(2).max(140),
    sourceType: z.enum(['rss_feed', 'json_api', 'gemini_search_grounding', 'manual_verified']),
    endpointUrl: z.string().trim().max(500).optional().nullable(),
    domain: z.string().trim().max(200).optional(),
    trustTier: z.enum(['primary', 'authorized', 'monitored']).default('authorized'),
  })
  .strict();

const runMissionSchema = z
  .object({
    sourceId: z.string().uuid().optional().nullable(),
    useGeminiSearchGrounding: z.boolean().optional(),
  })
  .strict();

const createReportSchema = z
  .object({
    title: z.string().trim().min(3).max(220),
    missionId: z.string().uuid().optional().nullable(),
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

async function resolveScoutContext(
  req: Request,
  res: Response,
  requiredPermission: 'scout.read' | 'scout.manage',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate Scout.',
      publicMessage: 'You must be signed in to access Slate Scout.',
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
    (requiredPermission === 'scout.manage' && session.permissions.includes('org.manage'));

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

export function registerScoutRoutes(app: Express): void {
  app.get('/api/scout/workspace', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveScoutContext(req, res, 'scout.read');
      const payload = await loadScoutWorkspace(ctx.supabase, ctx.organizationId, ctx.workspaceId);
      res.status(200).json(payload);
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/scout/missions', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveScoutContext(req, res, 'scout.manage');
      const input = parseStrict(createMissionSchema, req.body);
      const mission = await createScoutMission({ ...ctx, ...input });
      res.status(201).json({ mission });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.patch(
    '/api/scout/missions/:missionId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveScoutContext(req, res, 'scout.manage');
        const missionId = assertValidUuid(req.params.missionId, 'mission');
        const input = parseStrict(updateMissionSchema, req.body);
        const mission = await updateScoutMissionSchedule({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          missionId,
          status: input.status,
          scheduleCadence: input.scheduleCadence,
        });
        res.status(200).json({ mission });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post('/api/scout/topics', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveScoutContext(req, res, 'scout.manage');
      const input = parseStrict(createTopicSchema, req.body);
      const topic = await createScoutTopic({ ...ctx, ...input });
      res.status(201).json({ topic });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/scout/sources', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveScoutContext(req, res, 'scout.manage');
      const input = parseStrict(createSourceSchema, req.body);
      const source = await createScoutSource({
        ...ctx,
        name: input.name,
        sourceType: input.sourceType,
        endpointUrl: input.endpointUrl ?? null,
        domain: input.domain,
        trustTier: input.trustTier,
      });
      res.status(201).json({ source });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post(
    '/api/scout/missions/:missionId/run',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveScoutContext(req, res, 'scout.manage');
        const missionId = assertValidUuid(req.params.missionId, 'mission');
        const input = parseStrict(runMissionSchema, req.body ?? {});
        const result = await runScoutMission({
          ...ctx,
          missionId,
          sourceId: input.sourceId ?? null,
          useGeminiSearchGrounding: input.useGeminiSearchGrounding,
        });
        res.status(200).json(result);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post('/api/scout/reports', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveScoutContext(req, res, 'scout.manage');
      const input = parseStrict(createReportSchema, req.body);
      const report = await generateScoutReport({
        ...ctx,
        title: input.title,
        missionId: input.missionId ?? null,
      });
      res.status(201).json({ report });
    } catch (err) {
      sendApiError(res, err);
    }
  });
}
