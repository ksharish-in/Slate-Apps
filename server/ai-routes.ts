/**
 * Express API Routes for Slate AI Core & Ask Slate.
 *
 * Critical Security Invariants:
 * - Resolves authenticated user, active organization, active workspace, and permissions
 *   EXCLUSIVELY on the server from Supabase Auth + user_preferences + organization_members.
 * - NEVER accepts client-provided organizationId, workspaceId, or permissions to establish authority.
 * - Never exposes GEMINI_API_KEY to the browser.
 * - Enforces explicit 7-state action proposal lifecycle and approval gates for sensitive actions.
 * - Persists conversations, messages, execution history, usage logs, and action proposals in Supabase.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { authorizeActionTransition } from '../lib/ai/actions';
import { retrieveWorkspaceContext } from '../lib/ai/context-retrieval';
import {
  createActionProposalRecord,
  createConversation,
  getOrgUsageSummaryToday,
  isAiMigrationMissingError,
  listUserConversations,
  loadConversationDetail,
  mapActionProposalRow,
  mapExecutionRow,
  persistMessage,
  recordExecutionAndUsage,
} from '../lib/ai/conversations';
import { slateAiCore } from '../lib/ai/core';
import { AiCoreError, toSafeAiErrorResponse } from '../lib/ai/errors';
import type { AiAttachmentInput, AiConversationMessage } from '../lib/ai/types';
import { SupabaseFoundationError, normalizeSupabaseError } from '../lib/supabase/errors';
import type { Database } from '../lib/supabase/types';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const createConversationBodySchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    modelId: z.string().trim().min(2).max(80).optional(),
  })
  .strict();

const attachmentBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  mimeType: z.string().trim().min(3).max(80),
  sizeBytes: z.number().int().positive().max(2 * 1024 * 1024),
  textContent: z.string().max(40_000).optional(),
  base64Data: z.string().max(3_000_000).optional(),
});

const sendMessageBodySchema = z
  .object({
    content: z.string().trim().min(1, 'Message cannot be empty.').max(12_000),
    modelId: z.string().trim().min(2).max(80).optional(),
    stream: z.boolean().optional().default(true),
    attachments: z.array(attachmentBodySchema).max(3).optional(),
  })
  .strict();

const actionTransitionBodySchema = z
  .object({
    command: z.enum(['submit_for_approval', 'approve', 'reject', 'execute', 'retry']),
    rejectionReason: z.string().trim().max(400).optional(),
  })
  .strict();

function sendAiRouteError(res: Response, err: unknown): void {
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

function parseStrictBody<T>(schema: z.ZodType<T>, body: unknown): T {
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

/**
 * Resolves the caller's authoritative identity, active organization, active workspace,
 * and canonical RBAC permissions strictly from the server-verified session.
 */
async function resolveAuthoritativeAiContext(req: Request, res: Response) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Ask Slate.',
      publicMessage: 'You must be signed in to use Slate AI.',
    });
  }

  if (!session.activeOrganization || !session.activeWorkspace) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'An active organization and workspace are required.',
      publicMessage: 'Complete organization setup before using Ask Slate.',
    });
  }

  if (!session.permissions.includes('vault.read') && !session.permissions.includes('org.read')) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Insufficient permissions to access Ask Slate.',
    });
  }

  return {
    supabase,
    user: session.user,
    organization: session.activeOrganization,
    workspace: session.activeWorkspace,
    permissions: session.permissions,
  };
}

export function registerAiRoutes(app: Express): void {
  // --------------------------------------------------------------------------
  // 1. AI Core Status, Model Catalog, Contextual Suggestions & Usage Summary
  // --------------------------------------------------------------------------
  app.get('/api/ai/status', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuthoritativeAiContext(req, res);
      const [usageToday, retrieval] = await Promise.all([
        getOrgUsageSummaryToday({
          supabase: ctx.supabase,
          organizationId: ctx.organization.id,
        }),
        retrieveWorkspaceContext({
          supabase: ctx.supabase,
          organizationId: ctx.organization.id,
          organizationName: ctx.organization.name,
          workspaceId: ctx.workspace.id,
          workspaceName: ctx.workspace.name,
          userRoleKey: ctx.organization.roleKey,
          userRoleName: ctx.organization.roleName,
          permissions: ctx.permissions,
          query: '',
          maxItems: 4,
        }),
      ]);

      const rateLimit = slateAiCore.rateLimiter.peek({
        userId: ctx.user.id,
        organizationId: ctx.organization.id,
      });

      res.status(200).json({
        providers: slateAiCore.providers.listHealth(),
        models: slateAiCore.models.list({ capability: 'chat' }),
        defaultModelId: slateAiCore.models.getDefaultChatModel().id,
        migrationPending: usageToday.migrationPending,
        capabilities: retrieval.snapshot,
        suggestions: slateAiCore.getContextualSuggestions(retrieval.snapshot),
        usageToday: {
          requestsToday: usageToday.requestsToday,
          tokensToday: usageToday.tokensToday,
          estimatedCostUsdToday: usageToday.estimatedCostUsdToday,
        },
        rateLimit,
        authorizedTools: slateAiCore.tools.listAuthorizedSummaries(ctx.permissions),
      });
    } catch (err) {
      sendAiRouteError(res, err);
    }
  });

  // --------------------------------------------------------------------------
  // 2. Conversation List, Create, Detail & Archive/Delete
  // --------------------------------------------------------------------------
  app.get('/api/ai/conversations', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuthoritativeAiContext(req, res);
      const result = await listUserConversations({
        supabase: ctx.supabase,
        organizationId: ctx.organization.id,
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
      });
      res.status(200).json(result);
    } catch (err) {
      sendAiRouteError(res, err);
    }
  });

  app.post('/api/ai/conversations', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuthoritativeAiContext(req, res);
      const body = parseStrictBody(createConversationBodySchema, req.body ?? {});
      const modelId = body.modelId
        ? slateAiCore.models.get(body.modelId).id
        : slateAiCore.models.getDefaultChatModel().id;

      const conversation = await createConversation({
        supabase: ctx.supabase,
        organizationId: ctx.organization.id,
        workspaceId: ctx.workspace.id,
        userId: ctx.user.id,
        title: body.title,
        modelId,
      });

      res.status(201).json({ conversation });
    } catch (err) {
      sendAiRouteError(res, err);
    }
  });

  app.get(
    '/api/ai/conversations/:conversationId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const conversationId = assertValidUuid(req.params.conversationId, 'conversation');
        const ctx = await resolveAuthoritativeAiContext(req, res);
        const detail = await loadConversationDetail({
          supabase: ctx.supabase,
          organizationId: ctx.organization.id,
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          conversationId,
        });
        res.status(200).json(detail);
      } catch (err) {
        sendAiRouteError(res, err);
      }
    },
  );

  app.delete(
    '/api/ai/conversations/:conversationId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const conversationId = assertValidUuid(req.params.conversationId, 'conversation');
        const ctx = await resolveAuthoritativeAiContext(req, res);
        const { error } = await ctx.supabase
          .from('ai_conversations')
          .update({ status: 'archived' })
          .eq('id', conversationId)
          .eq('organization_id', ctx.organization.id)
          .eq('workspace_id', ctx.workspace.id)
          .eq('user_id', ctx.user.id);

        if (error) throw normalizeSupabaseError(error);
        res.status(200).json({ ok: true });
      } catch (err) {
        sendAiRouteError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3. Ask Slate Send Message (SSE Streaming + Structured Persistence)
  // --------------------------------------------------------------------------
  app.post(
    '/api/ai/conversations/:conversationId/messages',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      let sseStarted = false;
      const sendSseEvent = (event: string, data: unknown) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const conversationId = assertValidUuid(req.params.conversationId, 'conversation');
        const body = parseStrictBody(sendMessageBodySchema, req.body);
        const ctx = await resolveAuthoritativeAiContext(req, res);

        const detail = await loadConversationDetail({
          supabase: ctx.supabase,
          organizationId: ctx.organization.id,
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          conversationId,
        });

        const modelId = body.modelId
          ? slateAiCore.models.get(body.modelId).id
          : detail.conversation.model_id || slateAiCore.models.getDefaultChatModel().id;

        const [usageToday, retrieval] = await Promise.all([
          getOrgUsageSummaryToday({
            supabase: ctx.supabase,
            organizationId: ctx.organization.id,
          }),
          retrieveWorkspaceContext({
            supabase: ctx.supabase,
            organizationId: ctx.organization.id,
            organizationName: ctx.organization.name,
            workspaceId: ctx.workspace.id,
            workspaceName: ctx.workspace.name,
            userRoleKey: ctx.organization.roleKey,
            userRoleName: ctx.organization.roleName,
            permissions: ctx.permissions,
            query: body.content,
          }),
        ]);

        // Auto-title conversation on first user message
        if (detail.messages.length === 0 && detail.conversation.title === 'New conversation') {
          const autoTitle = body.content.replace(/\s+/g, ' ').slice(0, 72);
          await ctx.supabase
            .from('ai_conversations')
            .update({ title: autoTitle })
            .eq('id', conversationId)
            .eq('organization_id', ctx.organization.id);
        }

        const history: AiConversationMessage[] = detail.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-12)
          .map((m) => ({
            role: m.role as 'user' | 'assistant',
            content: m.content,
          }));

        // Persist user message immediately (with attachment metadata only — no raw base64 bloat)
        const storedAttMeta = (body.attachments ?? []).map((att) => ({
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          kind: (att.textContent ? 'text' : 'multimodal') as 'text' | 'multimodal',
        }));

        const userMsgRow = await persistMessage({
          supabase: ctx.supabase,
          conversationId,
          organizationId: ctx.organization.id,
          workspaceId: ctx.workspace.id,
          userId: ctx.user.id,
          role: 'user',
          content: body.content,
          attachments: storedAttMeta,
        });

        const wantStream = Boolean(body.stream);
        if (wantStream) {
          res.status(200);
          res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('Connection', 'keep-alive');
          res.flushHeaders?.();
          sseStarted = true;
          sendSseEvent('user_message', { message: userMsgRow });
        }

        const startedAt = Date.now();
        try {
          const result = await slateAiCore.runAskSlate({
            userId: ctx.user.id,
            snapshot: retrieval.snapshot,
            retrievedContext: retrieval.items,
            history,
            userMessage: body.content,
            attachments: body.attachments as AiAttachmentInput[] | undefined,
            modelId,
            orgTokensUsedToday: usageToday.tokensToday,
            stream: wantStream,
            onDelta: wantStream
              ? (delta) => {
                  sendSseEvent('delta', { text: delta });
                }
              : undefined,
          });

          const assistantMsgRow = await persistMessage({
            supabase: ctx.supabase,
            conversationId,
            organizationId: ctx.organization.id,
            workspaceId: ctx.workspace.id,
            userId: ctx.user.id,
            role: 'assistant',
            content: result.structured.answer,
            structured: result.structured,
            citations: result.structured.citations,
            provider: result.provider,
            modelId: result.modelId,
            usage: result.usage,
          });

          const execution = await recordExecutionAndUsage({
            supabase: ctx.supabase,
            organizationId: ctx.organization.id,
            workspaceId: ctx.workspace.id,
            conversationId,
            messageId: assistantMsgRow.id,
            userId: ctx.user.id,
            provider: result.provider,
            modelId: result.modelId,
            promptTemplateId: result.templateId,
            requestType: wantStream ? 'stream' : 'structured',
            status: 'completed',
            latencyMs: result.latencyMs,
            usage: result.usage,
            safetyFlags: result.safetyFlags,
          });

          const savedActions = [];
          for (const proposal of result.actionProposals) {
            const saved = await createActionProposalRecord({
              supabase: ctx.supabase,
              organizationId: ctx.organization.id,
              workspaceId: ctx.workspace.id,
              conversationId,
              messageId: assistantMsgRow.id,
              executionId: execution?.id ?? null,
              userId: ctx.user.id,
              toolName: proposal.toolName,
              title: proposal.title,
              summary: proposal.summary,
              arguments: proposal.arguments,
              sensitivity: proposal.sensitivity,
              requiresApproval: proposal.requiresApproval,
              requiredPermission: proposal.requiredPermission,
              state: proposal.initialState,
            });
            if (saved) savedActions.push(saved);
          }

          const payload = {
            userMessage: userMsgRow,
            assistantMessage: assistantMsgRow,
            structured: result.structured,
            actions: savedActions,
            execution,
            usage: result.usage,
          };

          if (wantStream) {
            sendSseEvent('complete', payload);
            res.end();
          } else {
            res.status(200).json(payload);
          }
        } catch (aiErr) {
          const safe = toSafeAiErrorResponse(aiErr);
          const errCode = safe.body.error.code;
          const execStatus =
            errCode === 'RATE_LIMITED' || errCode === 'QUOTA_EXCEEDED'
              ? 'rate_limited'
              : errCode === 'PROMPT_INJECTION_BLOCKED'
                ? 'blocked'
                : 'failed';

          await recordExecutionAndUsage({
            supabase: ctx.supabase,
            organizationId: ctx.organization.id,
            workspaceId: ctx.workspace.id,
            conversationId,
            messageId: userMsgRow.id,
            userId: ctx.user.id,
            provider: 'gemini',
            modelId,
            promptTemplateId: wantStream ? 'ask-slate-stream.v1' : 'ask-slate-json.v1',
            requestType: wantStream ? 'stream' : 'structured',
            status: execStatus,
            latencyMs: Math.max(0, Date.now() - startedAt),
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
            safetyFlags: [],
            errorCode: errCode,
            errorMessage: safe.body.error.message,
          });

          if (sseStarted) {
            sendSseEvent('error', safe.body.error);
            res.end();
          } else {
            sendAiRouteError(res, aiErr);
          }
        }
      } catch (err) {
        if (sseStarted) {
          const safe = toSafeAiErrorResponse(err);
          sendSseEvent('error', safe.body.error);
          res.end();
        } else {
          sendAiRouteError(res, err);
        }
      }
    },
  );

  // --------------------------------------------------------------------------
  // 4. Action Proposals Queue & Secure State Machine Transitions
  // --------------------------------------------------------------------------
  app.get('/api/ai/actions', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuthoritativeAiContext(req, res);
      const { data, error } = await ctx.supabase
        .from('ai_action_proposals')
        .select('*')
        .eq('organization_id', ctx.organization.id)
        .eq('workspace_id', ctx.workspace.id)
        .order('created_at', { ascending: false })
        .limit(50);

      if (isAiMigrationMissingError(error)) {
        res.status(200).json({ migrationPending: true, actions: [] });
        return;
      }
      if (error) throw normalizeSupabaseError(error);

      res.status(200).json({
        migrationPending: false,
        actions: (data ?? []).map(mapActionProposalRow),
      });
    } catch (err) {
      sendAiRouteError(res, err);
    }
  });

  app.post(
    '/api/ai/actions/:actionId/transition',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const actionId = assertValidUuid(req.params.actionId, 'action proposal');
        const body = parseStrictBody(actionTransitionBodySchema, req.body);
        const ctx = await resolveAuthoritativeAiContext(req, res);

        const { data: row, error: fetchErr } = await ctx.supabase
          .from('ai_action_proposals')
          .select('*')
          .eq('id', actionId)
          .eq('organization_id', ctx.organization.id)
          .eq('workspace_id', ctx.workspace.id)
          .maybeSingle();

        if (fetchErr) throw normalizeSupabaseError(fetchErr);
        if (!row) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Action proposal not found in active workspace.',
          });
        }

        const { nextState, shouldExecuteTool } = authorizeActionTransition({
          currentState: row.state,
          command: body.command,
          sensitivity: row.sensitivity,
          requiresApproval: row.requires_approval,
          requiredPermission: row.required_permission,
          actorPermissions: ctx.permissions,
          actorIsProposer: row.proposed_by_user_id === ctx.user.id,
        });

        const nowIso = new Date().toISOString();
        const patch: Database['public']['Tables']['ai_action_proposals']['Update'] = {
          state: nextState,
        };
        if (nextState === 'approved') {
          patch.approved_by = ctx.user.id;
          patch.approved_at = nowIso;
        } else if (nextState === 'rejected') {
          patch.rejected_by = ctx.user.id;
          patch.rejected_at = nowIso;
          patch.rejection_reason = body.rejectionReason ?? null;
        } else if (nextState === 'executing') {
          patch.executed_by = ctx.user.id;
          patch.executed_at = nowIso;
          patch.error_message = null;
        } else if (nextState === 'pending_approval') {
          patch.error_message = null;
        }

        const { data: transitioned, error: updateErr } = await ctx.supabase
          .from('ai_action_proposals')
          .update(patch)
          .eq('id', actionId)
          .eq('organization_id', ctx.organization.id)
          .select('*')
          .single();

        if (updateErr || !transitioned) {
          throw normalizeSupabaseError(updateErr ?? new Error('Unable to transition action state'));
        }

        if (!shouldExecuteTool) {
          res.status(200).json({ action: mapActionProposalRow(transitioned) });
          return;
        }

        // Execute tool server-side with authoritative tenant context and transition executing -> completed | failed
        try {
          const toolDef = slateAiCore.tools.get(row.tool_name);
          const validatedArgs = slateAiCore.tools.validateArguments(
            row.tool_name,
            row.arguments_json,
          );
          const result = await toolDef.execute(validatedArgs, {
            supabase: ctx.supabase,
            organizationId: ctx.organization.id,
            workspaceId: ctx.workspace.id,
            userId: ctx.user.id,
            userName: ctx.user.fullName || ctx.user.email,
            userRoleKey: ctx.organization.roleKey,
            permissions: ctx.permissions,
          });

          const { data: completedRow, error: compErr } = await ctx.supabase
            .from('ai_action_proposals')
            .update({
              state: 'completed',
              execution_result_json: result as unknown as Database['public']['Tables']['ai_action_proposals']['Update']['execution_result_json'],
              executed_at: new Date().toISOString(),
            })
            .eq('id', actionId)
            .eq('organization_id', ctx.organization.id)
            .select('*')
            .single();

          if (compErr || !completedRow) {
            throw normalizeSupabaseError(compErr ?? new Error('Failed to mark action completed'));
          }

          res.status(200).json({ action: mapActionProposalRow(completedRow) });
        } catch (execErr) {
          const safe = toSafeAiErrorResponse(execErr);
          const { data: failedRow } = await ctx.supabase
            .from('ai_action_proposals')
            .update({
              state: 'failed',
              error_message: safe.body.error.message,
            })
            .eq('id', actionId)
            .eq('organization_id', ctx.organization.id)
            .select('*')
            .maybeSingle();

          res.status(200).json({
            action: failedRow ? mapActionProposalRow(failedRow) : mapActionProposalRow(transitioned),
          });
        }
      } catch (err) {
        sendAiRouteError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5. Execution History & Token/Cost Telemetry
  // --------------------------------------------------------------------------
  app.get('/api/ai/executions', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveAuthoritativeAiContext(req, res);
      const [execRes, usageToday] = await Promise.all([
        ctx.supabase
          .from('ai_executions')
          .select('*')
          .eq('organization_id', ctx.organization.id)
          .eq('workspace_id', ctx.workspace.id)
          .order('created_at', { ascending: false })
          .limit(30),
        getOrgUsageSummaryToday({
          supabase: ctx.supabase,
          organizationId: ctx.organization.id,
        }),
      ]);

      if (isAiMigrationMissingError(execRes.error)) {
        res.status(200).json({
          migrationPending: true,
          executions: [],
          usageToday,
        });
        return;
      }
      if (execRes.error) throw normalizeSupabaseError(execRes.error);

      res.status(200).json({
        migrationPending: false,
        executions: (execRes.data ?? []).map(mapExecutionRow),
        usageToday,
      });
    } catch (err) {
      sendAiRouteError(res, err);
    }
  });
}
