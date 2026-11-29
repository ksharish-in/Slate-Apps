/**
 * Centralized Slate AI Tool Registry & Central Tool Authorization/Execution Layer.
 *
 * Security invariants:
 * - Agents and Slate Flow steps NEVER receive unrestricted Supabase or external credentials.
 * - Every tool call MUST pass through `authorizeAndExecuteTool()` (CentralToolExecutor), which enforces:
 *   1. Tool existence in the registry.
 *   2. Caller RBAC permission (`tool.requiredPermission`).
 *   3. Agent tool allowlist (when executed by an AI Agent).
 *   4. Agent knowledge permissions (when invoking Vault/knowledge tools).
 *   5. Strict Zod argument validation.
 *   6. Approval policy gates (mutating/sensitive tools cannot execute directly without an explicit verified approval decision).
 *   7. Tenant isolation (`organizationId`, `workspaceId` derived strictly on the server).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../supabase/types';
import { AiCoreError } from './errors';
import type { AvailableActionToolSummary } from './prompts';
import type { ActionSensitivity } from './types';

export interface ToolExecutionContext {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  userName: string;
  userRoleKey: string;
  permissions: ReadonlyArray<string>;
}

export interface ToolPolicyContext {
  agentAllowedTools?: ReadonlyArray<string>;
  allowedModules?: ReadonlyArray<string>;
  canReadVault?: boolean;
  canSearchVault?: boolean;
  allowedVaultSpaceIds?: ReadonlyArray<string> | null;
  requireApprovalForSensitiveTools?: boolean;
  requireApprovalForAllWrites?: boolean;
  autoApproveReadOnly?: boolean;
  /** Set ONLY by the server after verifying a human approval gate decision. */
  explicitApprovalVerified?: boolean;
  approvedByUserId?: string;
}

export interface ToolAuthorizationDecision {
  authorized: boolean;
  requiresApproval: boolean;
  status: 'authorized' | 'denied' | 'pending_approval';
  reason: string;
  tool?: AiToolDefinition<Record<string, unknown>>;
  validatedArgs?: Record<string, unknown>;
}

export interface CentralizedToolExecutionResult {
  toolName: string;
  authorizationStatus: 'authorized' | 'denied' | 'pending_approval';
  executionStatus: 'skipped' | 'pending_approval' | 'completed' | 'failed';
  validatedArgs: Record<string, unknown>;
  output: Record<string, unknown> | null;
  errorMessage: string | null;
  durationMs: number;
}

export interface AiToolDefinition<TArgs extends Record<string, unknown> = Record<string, unknown>> {
  name: string;
  displayName: string;
  description: string;
  module: 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify';
  kind: 'read' | 'write';
  sensitivity: ActionSensitivity;
  requiresApproval: boolean;
  requiredPermission: string;
  argumentsHint: string;
  inputSchema: z.ZodType<TArgs>;
  execute: (args: TArgs, ctx: ToolExecutionContext) => Promise<Record<string, unknown>>;
}

const createTaskArgsSchema = z.object({
  title: z.string().trim().min(2).max(180),
  module: z.enum(['core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify']).default('core'),
  priority: z.enum(['high', 'medium', 'low']).default('medium'),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
});

const triageAlertArgsSchema = z.object({
  alertId: z.string().uuid(),
  status: z.enum(['acknowledged', 'resolved']),
});

const createApprovalArgsSchema = z.object({
  title: z.string().trim().min(3).max(180),
  module: z.enum(['core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify']).default('verify'),
  summary: z.string().trim().min(5).max(600),
});

const publishBriefingArgsSchema = z.object({
  headline: z.string().trim().min(4).max(200),
  summary: z.string().trim().min(10).max(1500),
  highlights: z.array(z.string().trim().min(3).max(240)).max(5).default([]),
});

const searchVaultArgsSchema = z.object({
  query: z.string().trim().min(2).max(300),
  spaceId: z.string().uuid().optional().nullable(),
  limit: z.number().int().min(1).max(12).default(5),
});

const inspectVerifyJobsArgsSchema = z.object({
  status: z
    .enum(['queued', 'extracting', 'comparing', 'needs_human_review', 'approved', 'rejected', 'failed'])
    .optional(),
  limit: z.number().int().min(1).max(20).default(8),
});

const summarizeMetricsArgsSchema = z.object({
  limit: z.number().int().min(1).max(15).default(8),
});

const listAlertsArgsSchema = z.object({
  status: z.enum(['open', 'acknowledged', 'resolved']).optional(),
  limit: z.number().int().min(1).max(20).default(8),
});

const listResearchArgsSchema = z.object({
  limit: z.number().int().min(1).max(20).default(8),
});

const recordProcessedDocumentArgsSchema = z.object({
  documentTitle: z.string().trim().min(2).max(200),
  referenceCode: z.string().trim().min(2).max(100).optional(),
  disposition: z.enum(['approved_for_payment', 'processed_and_archived', 'escalated_rejected']),
  summary: z.string().trim().min(5).max(800),
  verifyJobId: z.string().uuid().optional().nullable(),
});

export class ToolRegistry {
  private readonly tools = new Map<string, AiToolDefinition<Record<string, unknown>>>();

  register<TArgs extends Record<string, unknown>>(tool: AiToolDefinition<TArgs>): void {
    this.tools.set(tool.name, tool as unknown as AiToolDefinition<Record<string, unknown>>);
  }

  get(name: string): AiToolDefinition<Record<string, unknown>> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new AiCoreError({
        code: 'TOOL_NOT_FOUND',
        message: `Tool "${name}" is not registered.`,
        publicMessage: `Proposed action tool "${name}" is not available.`,
      });
    }
    return tool;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): AiToolDefinition<Record<string, unknown>>[] {
    return Array.from(this.tools.values());
  }

  listCatalogSummaries(): Array<{
    name: string;
    displayName: string;
    description: string;
    module: AiToolDefinition['module'];
    kind: 'read' | 'write';
    sensitivity: ActionSensitivity;
    requiresApproval: boolean;
    requiredPermission: string;
    argumentsHint: string;
  }> {
    return this.list().map((t) => ({
      name: t.name,
      displayName: t.displayName,
      description: t.description,
      module: t.module,
      kind: t.kind,
      sensitivity: t.sensitivity,
      requiresApproval: t.requiresApproval,
      requiredPermission: t.requiredPermission,
      argumentsHint: t.argumentsHint,
    }));
  }

  listAuthorizedSummaries(permissions: ReadonlyArray<string>): AvailableActionToolSummary[] {
    return this.list()
      .filter((t) => permissions.includes(t.requiredPermission))
      .map((t) => ({
        name: t.name,
        description: t.description,
        sensitivity: t.sensitivity,
        requiresApproval: t.requiresApproval,
        argumentsHint: t.argumentsHint,
      }));
  }

  validateArguments(toolName: string, rawArgs: unknown): Record<string, unknown> {
    const tool = this.get(toolName);
    const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: `Invalid arguments for tool "${toolName}": ${detail}`,
        publicMessage: `Invalid action parameters for "${tool.displayName}": ${detail}`,
      });
    }
    return parsed.data;
  }

  /**
   * Central authorization evaluator for all tool invocations (AI Agents, Ask Slate, Slate Flow).
   */
  evaluateAuthorization(params: {
    toolName: string;
    rawArgs: unknown;
    callerPermissions: ReadonlyArray<string>;
    policy?: ToolPolicyContext;
  }): ToolAuthorizationDecision {
    if (!this.has(params.toolName)) {
      return {
        authorized: false,
        requiresApproval: false,
        status: 'denied',
        reason: `Tool "${params.toolName}" is not registered in the central ToolRegistry.`,
      };
    }

    const tool = this.get(params.toolName);
    const policy = params.policy;

    // 1. Agent allowlist enforcement
    if (policy?.agentAllowedTools && !policy.agentAllowedTools.includes(tool.name)) {
      return {
        authorized: false,
        requiresApproval: false,
        status: 'denied',
        reason: `Agent is not permitted to invoke tool "${tool.name}".`,
        tool,
      };
    }

    // 2. Module scope enforcement
    if (policy?.allowedModules && policy.allowedModules.length > 0) {
      const moduleAllowed =
        tool.module === 'core' || policy.allowedModules.includes(tool.module);
      if (!moduleAllowed) {
        return {
          authorized: false,
          requiresApproval: false,
          status: 'denied',
          reason: `Agent lacks knowledge/module scope for "${tool.module}".`,
          tool,
        };
      }
    }

    // 3. Vault knowledge permission enforcement
    if (tool.name === 'search_vault_knowledge') {
      if (policy?.canReadVault === false || policy?.canSearchVault === false) {
        return {
          authorized: false,
          requiresApproval: false,
          status: 'denied',
          reason: 'Agent does not have permission to search Slate Vault.',
          tool,
        };
      }
    }

    // 4. Caller server-verified RBAC enforcement
    if (!params.callerPermissions.includes(tool.requiredPermission)) {
      return {
        authorized: false,
        requiresApproval: false,
        status: 'denied',
        reason: `Caller lacks required permission "${tool.requiredPermission}" for tool "${tool.name}".`,
        tool,
      };
    }

    // 5. Strict Zod argument validation
    let validatedArgs: Record<string, unknown>;
    try {
      validatedArgs = this.validateArguments(tool.name, params.rawArgs);
    } catch (err) {
      return {
        authorized: false,
        requiresApproval: false,
        status: 'denied',
        reason: err instanceof Error ? err.message : 'Invalid tool arguments.',
        tool,
      };
    }

    // 6. Vault space restriction check (if spaceId was passed and agent restricts spaces)
    if (
      tool.name === 'search_vault_knowledge' &&
      policy?.allowedVaultSpaceIds &&
      policy.allowedVaultSpaceIds.length > 0 &&
      typeof validatedArgs.spaceId === 'string' &&
      !policy.allowedVaultSpaceIds.includes(validatedArgs.spaceId)
    ) {
      return {
        authorized: false,
        requiresApproval: false,
        status: 'denied',
        reason: 'Requested Vault knowledge space is outside this agent’s authorized spaces.',
        tool,
        validatedArgs,
      };
    }

    // 7. Approval policy gate enforcement
    const needsApproval =
      tool.kind === 'write' &&
      !policy?.explicitApprovalVerified &&
      (tool.requiresApproval ||
        (policy?.requireApprovalForSensitiveTools !== false && tool.sensitivity === 'sensitive') ||
        policy?.requireApprovalForAllWrites === true);

    if (needsApproval) {
      return {
        authorized: false,
        requiresApproval: true,
        status: 'pending_approval',
        reason: `Tool "${tool.displayName}" requires explicit human approval before execution.`,
        tool,
        validatedArgs,
      };
    }

    return {
      authorized: true,
      requiresApproval: false,
      status: 'authorized',
      reason: 'Authorized by central tool policy layer.',
      tool,
      validatedArgs,
    };
  }

  /**
   * Central authorized tool execution gateway.
   * All agents and workflow steps MUST execute tools exclusively through this method.
   */
  async authorizeAndExecuteTool(params: {
    toolName: string;
    rawArgs: unknown;
    ctx: ToolExecutionContext;
    policy?: ToolPolicyContext;
  }): Promise<CentralizedToolExecutionResult> {
    const startedAt = Date.now();
    const decision = this.evaluateAuthorization({
      toolName: params.toolName,
      rawArgs: params.rawArgs,
      callerPermissions: params.ctx.permissions,
      policy: params.policy,
    });

    if (decision.status === 'denied') {
      return {
        toolName: params.toolName,
        authorizationStatus: 'denied',
        executionStatus: 'skipped',
        validatedArgs: decision.validatedArgs ?? {},
        output: null,
        errorMessage: decision.reason,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }

    if (decision.status === 'pending_approval') {
      return {
        toolName: params.toolName,
        authorizationStatus: 'pending_approval',
        executionStatus: 'pending_approval',
        validatedArgs: decision.validatedArgs ?? {},
        output: {
          requiresApproval: true,
          message: decision.reason,
        },
        errorMessage: null,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }

    try {
      const output = await decision.tool!.execute(decision.validatedArgs!, params.ctx);
      return {
        toolName: params.toolName,
        authorizationStatus: 'authorized',
        executionStatus: 'completed',
        validatedArgs: decision.validatedArgs!,
        output,
        errorMessage: null,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (err) {
      return {
        toolName: params.toolName,
        authorizationStatus: 'authorized',
        executionStatus: 'failed',
        validatedArgs: decision.validatedArgs ?? {},
        output: null,
        errorMessage: err instanceof Error ? err.message : 'Tool execution failed.',
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }
  }
}

export function createDefaultToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();

  // --------------------------------------------------------------------------
  // Write / Action Tools (Governed)
  // --------------------------------------------------------------------------
  registry.register({
    name: 'create_workspace_task',
    displayName: 'Create Workspace Task',
    description: 'Creates a tracked action item inside the active workspace Tasks queue.',
    module: 'core',
    kind: 'write',
    sensitivity: 'standard',
    requiresApproval: false,
    requiredPermission: 'org.read',
    argumentsHint:
      '{"title": string, "module": "core|vault|scout|signal|pulse|flow|verify", "priority": "high|medium|low"}',
    inputSchema: createTaskArgsSchema,
    execute: async (args, ctx) => {
      if (!['owner', 'admin', 'analyst', 'member'].includes(ctx.userRoleKey)) {
        throw new AiCoreError({
          code: 'ACTION_FORBIDDEN',
          message: 'Viewers cannot create workspace tasks.',
        });
      }
      const { data, error } = await ctx.supabase
        .from('workspace_tasks')
        .insert({
          organization_id: ctx.organizationId,
          workspace_id: ctx.workspaceId,
          title: args.title,
          module: args.module,
          priority: args.priority,
          due_date: args.dueDate ?? null,
          assignee_name: ctx.userName,
          created_by: ctx.userId,
          is_demo: false,
        })
        .select('id, title, priority, status, module')
        .single();

      if (error || !data) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error?.message ?? 'Failed to insert workspace task.',
          publicMessage: 'Unable to create the workspace task in Supabase.',
        });
      }
      return { createdTask: data };
    },
  });

  registry.register({
    name: 'triage_priority_alert',
    displayName: 'Triage Priority Alert',
    description:
      'Marks a Slate Signal priority alert as acknowledged or resolved (sensitive — requires approval).',
    module: 'signal',
    kind: 'write',
    sensitivity: 'sensitive',
    requiresApproval: true,
    requiredPermission: 'signal.triage',
    argumentsHint: '{"alertId": "<uuid>", "status": "acknowledged|resolved"}',
    inputSchema: triageAlertArgsSchema,
    execute: async (args, ctx) => {
      const { data, error } = await ctx.supabase
        .from('priority_alerts')
        .update({
          status: args.status,
          acknowledged_by: ctx.userId,
          acknowledged_at: new Date().toISOString(),
        })
        .eq('id', args.alertId)
        .eq('organization_id', ctx.organizationId)
        .eq('workspace_id', ctx.workspaceId)
        .select('id, title, status')
        .maybeSingle();

      if (error) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error.message,
          publicMessage: 'Unable to update the priority alert.',
        });
      }
      if (!data) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: 'Target alert was not found in the active workspace.',
        });
      }
      return { updatedAlert: data };
    },
  });

  registry.register({
    name: 'create_approval_request',
    displayName: 'Submit Governance Approval Request',
    description:
      'Files a formal review item in the Slate Verify / Approvals queue (sensitive — requires approval).',
    module: 'verify',
    kind: 'write',
    sensitivity: 'sensitive',
    requiresApproval: true,
    requiredPermission: 'verify.read',
    argumentsHint:
      '{"title": string, "module": "verify|flow|signal|vault|scout|pulse|core", "summary": string}',
    inputSchema: createApprovalArgsSchema,
    execute: async (args, ctx) => {
      const { data, error } = await ctx.supabase
        .from('approval_requests')
        .insert({
          organization_id: ctx.organizationId,
          workspace_id: ctx.workspaceId,
          title: args.title,
          module: args.module,
          requested_by_name: ctx.userName,
          summary: args.summary,
          status: 'pending',
          is_demo: false,
        })
        .select('id, title, module, status')
        .single();

      if (error || !data) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error?.message ?? 'Failed to create approval request.',
          publicMessage: 'Unable to file the approval request.',
        });
      }
      return { createdApproval: data };
    },
  });

  registry.register({
    name: 'publish_briefing_note',
    displayName: 'Publish Executive Briefing',
    description:
      'Publishes a new Daily Business Briefing snapshot to the Command Center (sensitive — requires approval).',
    module: 'pulse',
    kind: 'write',
    sensitivity: 'sensitive',
    requiresApproval: true,
    requiredPermission: 'pulse.manage',
    argumentsHint: '{"headline": string, "summary": string, "highlights": string[]}',
    inputSchema: publishBriefingArgsSchema,
    execute: async (args, ctx) => {
      const today = new Date().toISOString().slice(0, 10);
      const { data, error } = await ctx.supabase
        .from('command_briefings')
        .insert({
          organization_id: ctx.organizationId,
          workspace_id: ctx.workspaceId,
          briefing_date: today,
          headline: args.headline,
          summary: args.summary,
          highlights: args.highlights,
          created_by: ctx.userId,
          is_demo: false,
        })
        .select('id, briefing_date, headline')
        .single();

      if (error || !data) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error?.message ?? 'Failed to publish briefing.',
          publicMessage: 'Unable to publish the executive briefing.',
        });
      }
      return { publishedBriefing: data };
    },
  });

  registry.register({
    name: 'record_processed_document',
    displayName: 'Process Approved Document',
    description:
      'Records an authorized post-approval document processing outcome and creates an audited finance/ops follow-up task (sensitive — requires human approval).',
    module: 'flow',
    kind: 'write',
    sensitivity: 'sensitive',
    requiresApproval: true,
    requiredPermission: 'flow.run',
    argumentsHint:
      '{"documentTitle": string, "referenceCode": string, "disposition": "approved_for_payment|processed_and_archived|escalated_rejected", "summary": string}',
    inputSchema: recordProcessedDocumentArgsSchema,
    execute: async (args, ctx) => {
      const taskTitle =
        args.disposition === 'escalated_rejected'
          ? `[Rejected] Escalate ${args.documentTitle}${args.referenceCode ? ` (${args.referenceCode})` : ''}`
          : `[Processed] ${args.documentTitle}${args.referenceCode ? ` (${args.referenceCode})` : ''} — ${args.disposition.replace(/_/g, ' ')}`;

      const { data: task, error: taskErr } = await ctx.supabase
        .from('workspace_tasks')
        .insert({
          organization_id: ctx.organizationId,
          workspace_id: ctx.workspaceId,
          title: taskTitle.slice(0, 180),
          module: 'flow',
          priority: args.disposition === 'escalated_rejected' ? 'high' : 'medium',
          assignee_name: ctx.userName,
          created_by: ctx.userId,
          is_demo: false,
        })
        .select('id, title, status, priority')
        .single();

      if (taskErr || !task) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: taskErr?.message ?? 'Failed to record processed document task.',
        });
      }

      const { data: activity } = await ctx.supabase
        .from('business_activities')
        .insert({
          organization_id: ctx.organizationId,
          workspace_id: ctx.workspaceId,
          actor_type: 'workflow',
          actor_name: ctx.userName,
          module: 'flow',
          action_title: `${args.disposition.replace(/_/g, ' ')}: ${args.documentTitle}`.slice(0, 180),
          detail: args.summary.slice(0, 300),
          status: args.disposition === 'escalated_rejected' ? 'attention' : 'completed',
          is_demo: false,
        })
        .select('id, action_title, created_at')
        .maybeSingle();

      return {
        disposition: args.disposition,
        processedAt: new Date().toISOString(),
        task,
        activity: activity ?? null,
      };
    },
  });

  // --------------------------------------------------------------------------
  // Read-Only Scoped Intelligence Tools (Governed)
  // --------------------------------------------------------------------------
  registry.register({
    name: 'search_vault_knowledge',
    displayName: 'Search Slate Vault Knowledge',
    description: 'Searches indexed Slate Vault documents and summaries scoped to the active workspace.',
    module: 'vault',
    kind: 'read',
    sensitivity: 'standard',
    requiresApproval: false,
    requiredPermission: 'vault.read',
    argumentsHint: '{"query": string, "spaceId"?: "<uuid>", "limit"?: number}',
    inputSchema: searchVaultArgsSchema,
    execute: async (args, ctx) => {
      const safeTerm = args.query.replace(/[,%()]/g, ' ').trim();
      let q = ctx.supabase
        .from('vault_documents')
        .select('id, title, file_name, processing_status, summary_text, extracted_text_preview, space_id, created_at')
        .eq('organization_id', ctx.organizationId)
        .eq('workspace_id', ctx.workspaceId)
        .order('created_at', { ascending: false })
        .limit(args.limit);

      if (args.spaceId) {
        q = q.eq('space_id', args.spaceId);
      }
      if (safeTerm) {
        q = q.or(`title.ilike.%${safeTerm}%,summary_text.ilike.%${safeTerm}%,extracted_text_preview.ilike.%${safeTerm}%`);
      }

      const { data, error } = await q;
      if (error) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error.message,
        });
      }
      return {
        query: args.query,
        matchCount: (data ?? []).length,
        documents: (data ?? []).map((d) => ({
          id: d.id,
          title: d.title,
          fileName: d.file_name,
          status: d.processing_status,
          summary: d.summary_text ?? d.extracted_text_preview?.slice(0, 260) ?? null,
        })),
      };
    },
  });

  registry.register({
    name: 'inspect_verify_jobs',
    displayName: 'Inspect Slate Verify Jobs',
    description: 'Reads recent Slate Verify cross-document verification jobs and finding counts.',
    module: 'verify',
    kind: 'read',
    sensitivity: 'standard',
    requiresApproval: false,
    requiredPermission: 'verify.read',
    argumentsHint: '{"status"?: "needs_human_review|approved|rejected|failed", "limit"?: number}',
    inputSchema: inspectVerifyJobsArgsSchema,
    execute: async (args, ctx) => {
      let q = ctx.supabase
        .from('verify_jobs')
        .select(
          'id, title, status, overall_result, requires_human_review, review_reason, finding_counts_json, source_document_title, target_document_title, created_at',
        )
        .eq('organization_id', ctx.organizationId)
        .eq('workspace_id', ctx.workspaceId)
        .order('created_at', { ascending: false })
        .limit(args.limit);

      if (args.status) {
        q = q.eq('status', args.status);
      }

      const { data, error } = await q;
      if (error) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error.message,
        });
      }
      return {
        count: (data ?? []).length,
        jobs: data ?? [],
      };
    },
  });

  registry.register({
    name: 'summarize_workspace_metrics',
    displayName: 'Summarize Workspace KPI Metrics',
    description: 'Reads active Slate Pulse business metrics for executive and financial reporting.',
    module: 'pulse',
    kind: 'read',
    sensitivity: 'standard',
    requiresApproval: false,
    requiredPermission: 'pulse.read',
    argumentsHint: '{"limit"?: number}',
    inputSchema: summarizeMetricsArgsSchema,
    execute: async (args, ctx) => {
      const { data, error } = await ctx.supabase
        .from('business_metrics')
        .select('id, label, value_display, delta_display, trend, period_label')
        .eq('organization_id', ctx.organizationId)
        .eq('workspace_id', ctx.workspaceId)
        .order('sort_order', { ascending: true })
        .limit(args.limit);

      if (error) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error.message,
        });
      }
      return { metrics: data ?? [] };
    },
  });

  registry.register({
    name: 'list_priority_alerts',
    displayName: 'List Priority Alerts',
    description: 'Reads active Slate Signal priority alerts scoped to the active workspace.',
    module: 'signal',
    kind: 'read',
    sensitivity: 'standard',
    requiresApproval: false,
    requiredPermission: 'signal.read',
    argumentsHint: '{"status"?: "open|acknowledged|resolved", "limit"?: number}',
    inputSchema: listAlertsArgsSchema,
    execute: async (args, ctx) => {
      let q = ctx.supabase
        .from('priority_alerts')
        .select('id, title, severity, status, source_module, summary, created_at')
        .eq('organization_id', ctx.organizationId)
        .eq('workspace_id', ctx.workspaceId)
        .order('created_at', { ascending: false })
        .limit(args.limit);

      if (args.status) {
        q = q.eq('status', args.status);
      }

      const { data, error } = await q;
      if (error) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error.message,
        });
      }
      return { alerts: data ?? [] };
    },
  });

  registry.register({
    name: 'list_research_discoveries',
    displayName: 'List Research Discoveries',
    description: 'Reads Slate Scout research discoveries and confidence scores in the active workspace.',
    module: 'scout',
    kind: 'read',
    sensitivity: 'standard',
    requiresApproval: false,
    requiredPermission: 'scout.read',
    argumentsHint: '{"limit"?: number}',
    inputSchema: listResearchArgsSchema,
    execute: async (args, ctx) => {
      const { data, error } = await ctx.supabase
        .from('research_discoveries')
        .select('id, title, topic, source_label, summary, confidence, created_at')
        .eq('organization_id', ctx.organizationId)
        .eq('workspace_id', ctx.workspaceId)
        .order('created_at', { ascending: false })
        .limit(args.limit);

      if (error) {
        throw new AiCoreError({
          code: 'TOOL_EXECUTION_FAILED',
          message: error.message,
        });
      }
      return { discoveries: data ?? [] };
    },
  });

  return registry;
}

export const defaultToolRegistry = createDefaultToolRegistry();
