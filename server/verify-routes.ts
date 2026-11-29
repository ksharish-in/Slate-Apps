/**
 * Express API Routes for Slate Verify.
 *
 * Security & Governance Invariants:
 * - Resolves user, active organization, active workspace, and RBAC permissions exclusively on the server.
 * - `verify.read`: view templates, verification jobs, findings, and audit history.
 * - `verify.decide`: adjudicate findings and approve/reject verification jobs.
 * - `verify.manage_policies`: create custom verification templates and rule configurations.
 * - Every review action appends an immutable audit record to `verify_audit_logs`.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { AiCoreError, toSafeAiErrorResponse } from '../lib/ai/errors';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  createVerifyTemplate,
  getVerifyJobDetail,
  listVerifyAuditLogs,
  listVerifyJobs,
  listVerifyTemplates,
  recordFindingDecision,
  recordJobReviewDecision,
  runVerificationJob,
} from '../lib/verify/service';
import type { VerifyRuleDefinition } from '../lib/verify/types';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const verifyRuleSchema = z.object({
  key: z.string().trim().min(2).max(80),
  label: z.string().trim().min(2).max(120),
  fieldName: z.string().trim().min(2).max(80),
  ruleType: z.enum([
    'normalized_text_match',
    'required_presence',
    'cross_reference_match',
    'exact_match',
    'numeric_tolerance',
    'line_items_match',
    'arithmetic_check',
    'confidence_gate',
  ]),
  severity: z.enum(['critical', 'high', 'medium', 'low']),
  enabled: z.boolean(),
  toleranceAbsolute: z.number().min(0).max(100_000).optional(),
  tolerancePercent: z.number().min(0).max(100).optional(),
  minConfidence: z.number().min(0.1).max(0.99).optional(),
  highValueThreshold: z.number().min(0).max(100_000_000).optional(),
  description: z.string().trim().min(4).max(400),
});

const createTemplateBodySchema = z
  .object({
    name: z.string().trim().min(3, 'Template name must be at least 3 characters.').max(120),
    description: z.string().trim().min(6, 'Template description is required.').max(500),
    sourceDocLabel: z.string().trim().min(2).max(60).default('Invoice'),
    targetDocLabel: z.string().trim().min(2).max(60).default('Purchase Order'),
    rules: z.array(verifyRuleSchema).min(1, 'At least one verification rule is required.').max(25),
  })
  .strict();

const createJobBodySchema = z
  .object({
    templateId: z.string().trim().max(80).optional().nullable(),
    sourceDocumentId: z.string().uuid('Select an Invoice document from Slate Vault.'),
    targetDocumentId: z.string().uuid('Select a Purchase Order document from Slate Vault.'),
    title: z.string().trim().min(2).max(200).optional().nullable(),
  })
  .strict();

const findingDecisionBodySchema = z
  .object({
    decision: z.enum(['accepted', 'overridden', 'resolved', 'rejected']),
    note: z.string().trim().max(500).optional().nullable(),
  })
  .strict();

const jobReviewBodySchema = z
  .object({
    decision: z.enum(['approved', 'rejected']),
    reviewNotes: z.string().trim().max(1000).optional().nullable(),
  })
  .strict();

function sendVerifyError(res: Response, err: unknown): void {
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
  const result = schema.safeParse(body);
  if (!result.success) {
    const msg = result.error.issues.map((i) => i.message).join(' ');
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: msg,
      publicMessage: msg,
    });
  }
  return result.data;
}

async function resolveVerifyContext(
  req: Request,
  res: Response,
  requiredPermission: 'verify.read' | 'verify.decide' | 'verify.manage_policies',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate Verify.',
      publicMessage: 'You must be signed in to access Slate Verify.',
    });
  }
  if (!session.activeOrganization || !session.activeWorkspace) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Active organization and workspace required.',
      publicMessage: 'Select or create an organization workspace first.',
    });
  }
  if (!session.permissions.includes(requiredPermission)) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Missing required permission "${requiredPermission}".`,
      publicMessage: `Your role does not include "${requiredPermission}" permission.`,
    });
  }

  return {
    supabase,
    user: session.user,
    actorName: session.user.fullName || session.user.email || 'Workspace Reviewer',
    organizationId: session.activeOrganization.id,
    workspaceId: session.activeWorkspace.id,
    permissions: session.permissions,
  };
}

export function registerVerifyRoutes(app: Express): void {
  // List Verification Templates
  app.get('/api/verify/templates', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVerifyContext(req, res, 'verify.read');
      const result = await listVerifyTemplates({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        canManageTemplates: ctx.permissions.includes('verify.manage_policies'),
      });
      res.status(200).json(result);
    } catch (err) {
      sendVerifyError(res, err);
    }
  });

  // Create Verification Template
  app.post('/api/verify/templates', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVerifyContext(req, res, 'verify.manage_policies');
      const input = parseStrict(createTemplateBodySchema, req.body);
      const template = await createVerifyTemplate({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        name: input.name,
        description: input.description,
        sourceDocLabel: input.sourceDocLabel,
        targetDocLabel: input.targetDocLabel,
        rules: input.rules as VerifyRuleDefinition[],
      });
      res.status(201).json({ template });
    } catch (err) {
      sendVerifyError(res, err);
    }
  });

  // List Verification Jobs
  app.get('/api/verify/jobs', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVerifyContext(req, res, 'verify.read');
      const result = await listVerifyJobs({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
      });
      res.status(200).json(result);
    } catch (err) {
      sendVerifyError(res, err);
    }
  });

  // Create & Run Verification Job
  app.post('/api/verify/jobs', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVerifyContext(req, res, 'verify.read');
      if (!ctx.permissions.includes('vault.read')) {
        throw new SupabaseFoundationError({
          code: 'FORBIDDEN',
          message: 'Missing vault.read permission to verify Vault documents.',
          publicMessage: 'Your role requires vault.read permission to inspect Vault documents.',
        });
      }
      const input = parseStrict(createJobBodySchema, req.body);
      const result = await runVerificationJob({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        actorName: ctx.actorName,
        templateId: input.templateId ?? null,
        sourceDocumentId: input.sourceDocumentId,
        targetDocumentId: input.targetDocumentId,
        title: input.title ?? null,
      });
      res.status(201).json(result);
    } catch (err) {
      sendVerifyError(res, err);
    }
  });

  // Get Verification Job Detail (job + findings + immutable audit trail)
  app.get(
    '/api/verify/jobs/:jobId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVerifyContext(req, res, 'verify.read');
        const jobId = assertValidUuid(req.params.jobId, 'verification job');
        const detail = await getVerifyJobDetail({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          jobId,
        });
        res.status(200).json(detail);
      } catch (err) {
        sendVerifyError(res, err);
      }
    },
  );

  // Per-Finding Human Review Decision
  app.post(
    '/api/verify/findings/:findingId/decision',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVerifyContext(req, res, 'verify.decide');
        const findingId = assertValidUuid(req.params.findingId, 'finding');
        const input = parseStrict(findingDecisionBodySchema, req.body);
        const finding = await recordFindingDecision({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          actorName: ctx.actorName,
          findingId,
          decision: input.decision,
          note: input.note ?? null,
        });
        res.status(200).json({ finding });
      } catch (err) {
        sendVerifyError(res, err);
      }
    },
  );

  // Job-Level Human Review Decision (Approve / Reject)
  app.post(
    '/api/verify/jobs/:jobId/review',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVerifyContext(req, res, 'verify.decide');
        const jobId = assertValidUuid(req.params.jobId, 'verification job');
        const input = parseStrict(jobReviewBodySchema, req.body);
        const detail = await recordJobReviewDecision({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          actorName: ctx.actorName,
          jobId,
          decision: input.decision,
          reviewNotes: input.reviewNotes ?? null,
        });
        res.status(200).json(detail);
      } catch (err) {
        sendVerifyError(res, err);
      }
    },
  );

  // Workspace Verification Audit History
  app.get('/api/verify/audit-logs', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVerifyContext(req, res, 'verify.read');
      const result = await listVerifyAuditLogs({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
      });
      res.status(200).json(result);
    } catch (err) {
      sendVerifyError(res, err);
    }
  });
}
