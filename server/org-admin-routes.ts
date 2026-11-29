/**
 * Express API Routes for Organization Administration:
 * Departments, Teams, Roles & Permissions Catalog, Integrations, and Audit History.
 *
 * Security invariants:
 * - Strictly tenant-scoped to the server-verified active organization.
 * - Reads require `org.read`; structural mutations require `org.manage` (or `team.manage` for teams).
 * - Never grants platform-wide administration capabilities.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  createOrgDepartment,
  createOrgTeam,
  loadOrgAdminPayload,
  upsertOrgIntegration,
} from '../lib/admin/org-admin-service';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const createDepartmentSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    code: z
      .string()
      .trim()
      .min(2)
      .max(24)
      .regex(/^[A-Za-z0-9_-]+$/, 'Department code may only contain letters, digits, dashes, or underscores.'),
    description: z.string().trim().max(400).optional().nullable(),
    leadName: z.string().trim().max(120).optional().nullable(),
  })
  .strict();

const createTeamSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(400).optional().nullable(),
    workspaceId: z.string().uuid().optional().nullable(),
    departmentId: z.string().uuid().optional().nullable(),
  })
  .strict();

const upsertIntegrationSchema = z
  .object({
    integrationKey: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9_.-]+$/i),
    displayName: z.string().trim().min(2).max(120),
    category: z.enum(['storage', 'identity', 'billing', 'messaging', 'analytics', 'webhook']),
    status: z.enum(['connected', 'degraded', 'disconnected', 'unconfigured']),
    endpointHost: z.string().trim().max(200).optional().nullable(),
    configSummary: z.record(z.string(), z.unknown()).optional(),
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

async function resolveOrgAdminContext(
  req: Request,
  res: Response,
  requiredAnyPermissions: string[],
) {
  const supabase = createSupabaseForExpress(req, res);
  const bootstrap = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
  if (!bootstrap.authenticated || !bootstrap.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Organization Administration.',
    });
  }
  if (!bootstrap.activeOrganization) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Active organization required.',
    });
  }

  const allowed = requiredAnyPermissions.some((p) => bootstrap.permissions.includes(p));
  if (!allowed) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Missing required organization permission (${requiredAnyPermissions.join(' or ')}).`,
      publicMessage: 'Your role does not have permission to perform this organization admin action.',
    });
  }

  return {
    supabase,
    userId: bootstrap.user.id,
    actorLabel: bootstrap.user.fullName || bootstrap.user.email,
    organizationId: bootstrap.activeOrganization.id,
    activeWorkspaceId: bootstrap.activeWorkspace?.id ?? null,
  };
}

export function registerOrgAdminRoutes(app: Express): void {
  // GET /api/org-admin/workspace — full organization admin bundle
  app.get(
    '/api/org-admin/workspace',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveOrgAdminContext(req, res, ['org.read']);
        const payload = await loadOrgAdminPayload(ctx.supabase, ctx.organizationId);
        res.status(200).json(payload);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/org-admin/departments
  app.post(
    '/api/org-admin/departments',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveOrgAdminContext(req, res, ['org.manage']);
        const input = parseStrict(createDepartmentSchema, req.body);
        const department = await createOrgDepartment({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          actorLabel: ctx.actorLabel,
          name: input.name,
          code: input.code,
          description: input.description ?? null,
          leadName: input.leadName ?? null,
        });
        const workspace = await loadOrgAdminPayload(ctx.supabase, ctx.organizationId);
        res.status(201).json({ department, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // POST /api/org-admin/teams
  app.post(
    '/api/org-admin/teams',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveOrgAdminContext(req, res, ['org.manage', 'team.manage']);
        const input = parseStrict(createTeamSchema, req.body);
        const team = await createOrgTeam({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: input.workspaceId ?? ctx.activeWorkspaceId,
          departmentId: input.departmentId ?? null,
          userId: ctx.userId,
          actorLabel: ctx.actorLabel,
          name: input.name,
          description: input.description ?? null,
        });
        const workspace = await loadOrgAdminPayload(ctx.supabase, ctx.organizationId);
        res.status(201).json({ team, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // PUT /api/org-admin/integrations
  app.put(
    '/api/org-admin/integrations',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveOrgAdminContext(req, res, ['org.manage']);
        const input = parseStrict(upsertIntegrationSchema, req.body);
        const integration = await upsertOrgIntegration({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          actorLabel: ctx.actorLabel,
          integrationKey: input.integrationKey,
          displayName: input.displayName,
          category: input.category,
          status: input.status,
          endpointHost: input.endpointHost ?? null,
          configSummary: input.configSummary ?? {},
        });
        const workspace = await loadOrgAdminPayload(ctx.supabase, ctx.organizationId);
        res.status(200).json({ integration, workspace });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );
}
