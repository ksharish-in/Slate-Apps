/**
 * Express API Routes for the Shared Slate AI Agents Framework.
 *
 * Security invariants:
 * - Resolves authenticated user, active organization, active workspace, and RBAC permissions exclusively on the server.
 * - `flow.read`: view workspace agents, tool catalog, execution history, and tool-call audit logs.
 * - `flow.run`: execute enabled governed agents.
 * - `flow.manage` or `org.manage`: configure agent objective, model, authorized tools, knowledge permissions, limits, and approval policy.
 * - Agents NEVER bypass the Central Tool Authorization Layer.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  getAgentRunDetail,
  loadAgentsWorkspace,
  runWorkspaceAgent,
  updateAgentConfiguration,
} from '../lib/agents/service';
import { AiCoreError, toSafeAiErrorResponse } from '../lib/ai/errors';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const updateAgentBodySchema = z
  .object({
    objective: z.string().trim().min(10).max(1200).optional(),
    isEnabled: z.boolean().optional(),
    modelConfig: z
      .object({
        provider: z.literal('gemini'),
        modelId: z.string().trim().min(3).max(80),
        thinkingLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']),
        maxOutputTokensHint: z.number().int().min(256).max(8192),
      })
      .strict()
      .optional(),
    allowedTools: z.array(z.string().trim().min(2).max(80)).max(20).optional(),
    knowledgePermissions: z
      .object({
        allowedModules: z
          .array(z.enum(['core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify']))
          .max(7),
        canReadVault: z.boolean(),
        canSearchVault: z.boolean(),
        allowedVaultSpaceIds: z.array(z.string().uuid()).max(20).nullable(),
      })
      .strict()
      .optional(),
    executionLimits: z
      .object({
        maxStepsPerRun: z.number().int().min(1).max(15),
        maxToolCallsPerRun: z.number().int().min(0).max(12),
        maxTokensPerRun: z.number().int().min(1000).max(100_000),
        maxRunsPerHour: z.number().int().min(1).max(200),
        timeoutMs: z.number().int().min(5000).max(120_000),
      })
      .strict()
      .optional(),
    approvalPolicy: z
      .object({
        requireApprovalForSensitiveTools: z.boolean(),
        requireApprovalForAllWrites: z.boolean(),
        autoApproveReadOnly: z.boolean(),
        requiredApproverPermission: z.enum(['verify.decide', 'flow.manage', 'org.manage']),
      })
      .strict()
      .optional(),
  })
  .strict();

const runAgentBodySchema = z
  .object({
    goal: z.string().trim().min(4, 'Enter a clear task objective for the agent.').max(4000),
    additionalContext: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

function sendAgentError(res: Response, err: unknown): void {
  if (err instanceof AiCoreError) {
    const safe = toSafeAiErrorResponse(err);
    if (safe.headers) {
      for (const [k, v] of Object.entries(safe.headers)) {
        res.setHeader(k, v);
      }
    }
    res.status(safe.status).json(safe.body);
    return;
  }
  sendApiError(res, err);
}

function parseStrict<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => i.message).join(' ');
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: msg,
      publicMessage: msg,
    });
  }
  return parsed.data;
}

async function resolveAgentContext(
  req: Request,
  res: Response,
  requiredPermission: 'flow.read' | 'flow.run' | 'flow.manage',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate AI Agents.',
      publicMessage: 'You must be signed in to access Slate AI Agents.',
    });
  }
  if (!session.activeOrganization || !session.activeWorkspace) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Active organization and workspace required.',
      publicMessage: 'Select or create an organization workspace first.',
    });
  }
  const hasPerm =
    session.permissions.includes(requiredPermission) ||
    (requiredPermission === 'flow.manage' && session.permissions.includes('org.manage'));

  if (!hasPerm) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Missing required permission "${requiredPermission}".`,
      publicMessage: `Your role does not include "${requiredPermission}" permission.`,
    });
  }

  return {
    supabase,
    user: session.user,
    userName: session.user.fullName || session.user.email || 'Workspace Member',
    userRoleKey: session.activeOrganization.roleKey,
    organizationId: session.activeOrganization.id,
    workspaceId: session.activeWorkspace.id,
    permissions: session.permissions,
  };
}

export function registerAgentRoutes(app: Express): void {
  // List workspace agents (auto-seeding the 7 initial agents), recent runs, tool catalog & models
  app.get('/api/agents', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAgentContext(req, res, 'flow.read');
      const canSeed =
        ctx.permissions.includes('flow.manage') ||
        ctx.permissions.includes('flow.run') ||
        ctx.permissions.includes('org.manage');

      const payload = await loadAgentsWorkspace({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        canSeed,
      });
      res.status(200).json(payload);
    } catch (err) {
      sendAgentError(res, err);
    }
  });

  // Update agent governance settings (objective, model, allowed tools, knowledge permissions, limits, approval policy)
  app.patch('/api/agents/:agentId', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAgentContext(req, res, 'flow.manage');
      const agentId = assertValidUuid(req.params.agentId, 'agent');
      const input = parseStrict(updateAgentBodySchema, req.body);

      const agent = await updateAgentConfiguration({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        agentId,
        ...input,
      });

      res.status(200).json({ agent });
    } catch (err) {
      sendAgentError(res, err);
    }
  });

  // Execute a governed agent run
  app.post('/api/agents/:agentId/run', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAgentContext(req, res, 'flow.run');
      const agentId = assertValidUuid(req.params.agentId, 'agent');
      const input = parseStrict(runAgentBodySchema, req.body);

      const result = await runWorkspaceAgent({
        agentIdOrKey: agentId,
        goal: input.goal,
        additionalContext: input.additionalContext,
        ctx: {
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          userName: ctx.userName,
          userRoleKey: ctx.userRoleKey,
          permissions: ctx.permissions,
        },
      });

      res.status(201).json(result);
    } catch (err) {
      sendAgentError(res, err);
    }
  });

  // Get detailed execution record + tool call authorization log
  app.get('/api/agents/runs/:runId', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAgentContext(req, res, 'flow.read');
      const runId = assertValidUuid(req.params.runId, 'agent run');

      const detail = await getAgentRunDetail({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        runId,
      });

      res.status(200).json(detail);
    } catch (err) {
      sendAgentError(res, err);
    }
  });
}
