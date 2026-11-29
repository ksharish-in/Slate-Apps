/**
 * Express API Routes for Slate Flow — Structured Workflows, Versioning,
 * Publishing, Idempotent Execution, Retries & Human Approval Gates.
 *
 * Security invariants:
 * - User, active organization, active workspace, and RBAC permissions are resolved exclusively on the server.
 * - `flow.read`: view workflows, versions, runs, steps, and approval queue.
 * - `flow.manage` (or `org.manage`): create workflows, save validated draft versions, publish versions.
 * - `flow.run`: trigger published workflows (with idempotency deduplication) and retry failed runs.
 * - `verify.decide` (or `org.manage`): approve or reject human Approval Gates and resume workflow runs.
 * - Zero arbitrary user-provided JavaScript is accepted; every graph passes `validateFlowGraph()`.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { AiCoreError, toSafeAiErrorResponse } from '../lib/ai/errors';
import {
  createWorkflow,
  decideWorkflowApproval,
  getWorkflowDetail,
  getWorkflowRunDetail,
  loadFlowWorkspace,
  publishWorkflowVersion,
  retryWorkflowRun,
  saveWorkflowDraftVersion,
  triggerWorkflowExecution,
} from '../lib/flow/service';
import type { FlowGraphDefinition } from '../lib/flow/types';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const createWorkflowBodySchema = z
  .object({
    name: z.string().trim().min(2, 'Workflow name must be at least 2 characters.').max(140),
    description: z.string().trim().max(600).optional(),
    category: z
      .enum(['document_processing', 'verification', 'operations', 'finance', 'monitoring', 'reporting'])
      .optional(),
    templateKey: z.string().trim().max(80).optional().nullable(),
    autoPublish: z.boolean().optional(),
    graph: z.unknown().optional(),
  })
  .strict();

const saveVersionBodySchema = z
  .object({
    graph: z.unknown(),
    changeNote: z.string().trim().max(300).optional().nullable(),
  })
  .strict();

const publishVersionBodySchema = z
  .object({
    versionNumber: z.number().int().min(1).optional(),
  })
  .strict();

const executeWorkflowBodySchema = z
  .object({
    idempotencyKey: z.string().trim().min(3).max(160).optional().nullable(),
    triggerPayload: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

const approvalDecisionBodySchema = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    decisionNote: z.string().trim().max(600).optional().nullable(),
  })
  .strict();

function sendFlowError(res: Response, err: unknown): void {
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

async function resolveFlowContext(
  req: Request,
  res: Response,
  requiredPermission: 'flow.read' | 'flow.run' | 'flow.manage' | 'verify.decide',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate Flow.',
      publicMessage: 'You must be signed in to access Slate Flow.',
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
    ((requiredPermission === 'flow.manage' || requiredPermission === 'verify.decide') &&
      session.permissions.includes('org.manage'));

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

export function registerFlowRoutes(app: Express): void {
  // Workspace overview (workflows, templates, recent runs, approvals)
  app.get('/api/flow/workspace', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveFlowContext(req, res, 'flow.read');
      const payload = await loadFlowWorkspace({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
      });
      res.status(200).json(payload);
    } catch (err) {
      sendFlowError(res, err);
    }
  });

  // Create workflow (blank or from template)
  app.post('/api/flow/workflows', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveFlowContext(req, res, 'flow.manage');
      const input = parseStrict(createWorkflowBodySchema, req.body);

      const detail = await createWorkflow({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        name: input.name,
        description: input.description,
        category: input.category,
        templateKey: input.templateKey ?? null,
        graph: input.graph as FlowGraphDefinition | undefined,
        autoPublish: input.autoPublish,
      });

      res.status(201).json(detail);
    } catch (err) {
      sendFlowError(res, err);
    }
  });

  // Get workflow detail + version history
  app.get(
    '/api/flow/workflows/:workflowId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveFlowContext(req, res, 'flow.read');
        const workflowId = assertValidUuid(req.params.workflowId, 'workflow');
        const detail = await getWorkflowDetail({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          workflowId,
        });
        res.status(200).json(detail);
      } catch (err) {
        sendFlowError(res, err);
      }
    },
  );

  // Save a new validated draft version
  app.post(
    '/api/flow/workflows/:workflowId/versions',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveFlowContext(req, res, 'flow.manage');
        const workflowId = assertValidUuid(req.params.workflowId, 'workflow');
        const input = parseStrict(saveVersionBodySchema, req.body);

        const detail = await saveWorkflowDraftVersion({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          workflowId,
          graph: input.graph,
          changeNote: input.changeNote ?? null,
        });

        res.status(201).json(detail);
      } catch (err) {
        sendFlowError(res, err);
      }
    },
  );

  // Publish a validated workflow version
  app.post(
    '/api/flow/workflows/:workflowId/publish',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveFlowContext(req, res, 'flow.manage');
        const workflowId = assertValidUuid(req.params.workflowId, 'workflow');
        const input = parseStrict(publishVersionBodySchema, req.body ?? {});

        const detail = await publishWorkflowVersion({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          workflowId,
          versionNumber: input.versionNumber,
        });

        res.status(200).json(detail);
      } catch (err) {
        sendFlowError(res, err);
      }
    },
  );

  // Execute a published workflow (with idempotency deduplication)
  app.post(
    '/api/flow/workflows/:workflowId/execute',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveFlowContext(req, res, 'flow.run');
        const workflowId = assertValidUuid(req.params.workflowId, 'workflow');
        const input = parseStrict(executeWorkflowBodySchema, req.body ?? {});

        const result = await triggerWorkflowExecution({
          supabase: ctx.supabase,
          workflowId,
          idempotencyKey: input.idempotencyKey ?? null,
          triggerPayload: input.triggerPayload,
          auth: {
            organizationId: ctx.organizationId,
            workspaceId: ctx.workspaceId,
            userId: ctx.user.id,
            userName: ctx.userName,
            userRoleKey: ctx.userRoleKey,
            permissions: ctx.permissions,
          },
        });

        const detail = await getWorkflowRunDetail({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          runId: result.run.id,
        });

        res.status(result.deduplicated ? 200 : 201).json({
          deduplicated: result.deduplicated,
          ...detail,
        });
      } catch (err) {
        sendFlowError(res, err);
      }
    },
  );

  // Get workflow run detail (run + ordered step trace + approval records)
  app.get('/api/flow/runs/:runId', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveFlowContext(req, res, 'flow.read');
      const runId = assertValidUuid(req.params.runId, 'workflow run');
      const detail = await getWorkflowRunDetail({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        runId,
      });
      res.status(200).json(detail);
    } catch (err) {
      sendFlowError(res, err);
    }
  });

  // Manually retry a failed workflow run from the failed step
  app.post(
    '/api/flow/runs/:runId/retry',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveFlowContext(req, res, 'flow.run');
        const runId = assertValidUuid(req.params.runId, 'workflow run');
        const detail = await retryWorkflowRun({
          supabase: ctx.supabase,
          runId,
          auth: {
            organizationId: ctx.organizationId,
            workspaceId: ctx.workspaceId,
            userId: ctx.user.id,
            userName: ctx.userName,
            userRoleKey: ctx.userRoleKey,
            permissions: ctx.permissions,
          },
        });
        res.status(200).json(detail);
      } catch (err) {
        sendFlowError(res, err);
      }
    },
  );

  // Decide a pending human Approval Gate & resume workflow execution
  app.post(
    '/api/flow/approvals/:approvalId/decide',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveFlowContext(req, res, 'verify.decide');
        const approvalId = assertValidUuid(req.params.approvalId, 'approval');
        const input = parseStrict(approvalDecisionBodySchema, req.body);

        const result = await decideWorkflowApproval({
          supabase: ctx.supabase,
          approvalId,
          decision: input.decision,
          decisionNote: input.decisionNote ?? null,
          auth: {
            organizationId: ctx.organizationId,
            workspaceId: ctx.workspaceId,
            userId: ctx.user.id,
            userName: ctx.userName,
            userRoleKey: ctx.userRoleKey,
            permissions: ctx.permissions,
          },
        });

        res.status(200).json(result);
      } catch (err) {
        sendFlowError(res, err);
      }
    },
  );
}
