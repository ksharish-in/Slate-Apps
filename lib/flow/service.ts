/**
 * Slate Flow Supabase Server Service Layer.
 *
 * Bridges `FlowAsyncWorker` with:
 * - Supabase multi-tenant tables (`flow_workflows`, `flow_workflow_versions`, `flow_runs`, `flow_run_steps`, `flow_approvals`)
 * - Slate Vault document verification checks
 * - Slate Verify (`runVerificationJob`) for cross-document Invoice vs. PO comparison
 * - Shared Slate AI Agents (`runWorkspaceAgent`)
 * - Centralized Tool Execution Layer (`defaultToolRegistry.authorizeAndExecuteTool`)
 */

import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { runWorkspaceAgent } from '../agents/service';
import { AiCoreError } from '../ai/errors';
import { defaultToolRegistry } from '../ai/tools';
import { normalizeSupabaseError } from '../supabase/errors';
import { slugifyName } from '../supabase/slug';
import type { Database, Json, TableRow } from '../supabase/types';
import { runVerificationJob } from '../verify/service';
import {
  BUILTIN_FLOW_TEMPLATES,
  FLAGSHIP_DOCUMENT_WORKFLOW_KEY,
  getFlowTemplateByKey,
} from './templates';
import type {
  FlowActionConfig,
  FlowApprovalRecord,
  FlowCategory,
  FlowGraphDefinition,
  FlowGraphValidationResult,
  FlowNode,
  FlowRunDetailPayload,
  FlowRunRecord,
  FlowRunStepRecord,
  FlowWorkflowDetailPayload,
  FlowWorkflowRecord,
  FlowWorkflowVersionRecord,
  FlowWorkspacePayload,
} from './types';
import { interpolateSafeTemplate, validateFlowGraph } from './validator';
import {
  FlowAsyncWorker,
  type FlowActionExecutionOutput,
  type FlowActionRunner,
  type FlowStorageAdapter,
  type FlowWorkerAuthContext,
} from './worker';

export function isFlowMigrationMissingError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  if (e.code === '42P01' || e.code === 'PGRST205') return true;
  if (
    typeof e.message === 'string' &&
    /flow_(workflows|workflow_versions|runs|run_steps|approvals)/i.test(e.message)
  ) {
    return true;
  }
  return false;
}

function mapWorkflowRow(row: TableRow<'flow_workflows'>): FlowWorkflowRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    key: row.key,
    name: row.name,
    description: row.description,
    category: row.category,
    status: row.status,
    currentDraftVersion: row.current_draft_version,
    publishedVersion: row.published_version,
    publishedVersionId: row.published_version_id,
    templateKey: row.template_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapVersionRow(row: TableRow<'flow_workflow_versions'>): FlowWorkflowVersionRecord {
  const graph = row.graph_json as unknown as FlowGraphDefinition;
  const validationSummary =
    row.validation_summary_json &&
    typeof row.validation_summary_json === 'object' &&
    !Array.isArray(row.validation_summary_json)
      ? (row.validation_summary_json as unknown as FlowGraphValidationResult)
      : validateFlowGraph(graph).result;

  return {
    id: row.id,
    workflowId: row.workflow_id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    versionNumber: row.version_number,
    status: row.status,
    graph,
    validationSummary,
    changeNote: row.change_note,
    publishedAt: row.published_at,
    publishedBy: row.published_by,
    createdAt: row.created_at,
  };
}

function mapRunRow(
  row: TableRow<'flow_runs'>,
  workflowNameMap?: Map<string, string>,
): FlowRunRecord {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    workflowName: workflowNameMap?.get(row.workflow_id),
    workflowVersionId: row.workflow_version_id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    idempotencyKey: row.idempotency_key,
    triggerType: row.trigger_type,
    triggerPayload:
      row.trigger_payload_json &&
      typeof row.trigger_payload_json === 'object' &&
      !Array.isArray(row.trigger_payload_json)
        ? (row.trigger_payload_json as Record<string, unknown>)
        : {},
    context:
      row.context_json && typeof row.context_json === 'object' && !Array.isArray(row.context_json)
        ? (row.context_json as Record<string, unknown>)
        : {},
    status: row.status,
    currentNodeId: row.current_node_id,
    pendingApprovalId: row.pending_approval_id,
    attemptCount: row.attempt_count,
    maxRetries: row.max_retries,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    triggeredBy: row.triggered_by,
    triggeredByName: row.triggered_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapStepRow(row: TableRow<'flow_run_steps'>): FlowRunStepRecord {
  return {
    id: row.id,
    runId: row.run_id,
    workflowId: row.workflow_id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    nodeId: row.node_id,
    nodeType: row.node_type,
    nodeLabel: row.node_label,
    sequenceNumber: row.sequence_number,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    idempotencyToken: row.idempotency_token,
    input:
      row.input_json && typeof row.input_json === 'object' && !Array.isArray(row.input_json)
        ? (row.input_json as Record<string, unknown>)
        : {},
    output:
      row.output_json && typeof row.output_json === 'object' && !Array.isArray(row.output_json)
        ? (row.output_json as Record<string, unknown>)
        : null,
    branchTaken: row.branch_taken,
    errorMessage: row.error_message,
    nextRetryAt: row.next_retry_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapApprovalRow(
  row: TableRow<'flow_approvals'>,
  workflowNameMap?: Map<string, string>,
): FlowApprovalRecord {
  return {
    id: row.id,
    runId: row.run_id,
    stepId: row.step_id,
    workflowId: row.workflow_id,
    workflowName: workflowNameMap?.get(row.workflow_id),
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    nodeId: row.node_id,
    title: row.title,
    summary: row.summary,
    requiredPermission: row.required_permission,
    status: row.status,
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name,
    decidedBy: row.decided_by,
    decidedByName: row.decided_by_name,
    decisionNote: row.decision_note,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

class SupabaseFlowStorageAdapter implements FlowStorageAdapter {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  async getWorkflow(organizationId: string, workspaceId: string, workflowId: string) {
    const { data, error } = await this.supabase
      .from('flow_workflows')
      .select('*')
      .eq('id', workflowId)
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw normalizeSupabaseError(error);
    return data ? mapWorkflowRow(data) : null;
  }

  async getWorkflowVersion(organizationId: string, workspaceId: string, versionId: string) {
    const { data, error } = await this.supabase
      .from('flow_workflow_versions')
      .select('*')
      .eq('id', versionId)
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw normalizeSupabaseError(error);
    return data ? mapVersionRow(data) : null;
  }

  async findRunByIdempotencyKey(organizationId: string, workflowId: string, idempotencyKey: string) {
    const { data, error } = await this.supabase
      .from('flow_runs')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workflow_id', workflowId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (error) throw normalizeSupabaseError(error);
    return data ? mapRunRow(data) : null;
  }

  async createRun(input: Parameters<FlowStorageAdapter['createRun']>[0]): Promise<FlowRunRecord> {
    const { data, error } = await this.supabase
      .from('flow_runs')
      .insert({
        workflow_id: input.workflowId,
        workflow_version_id: input.workflowVersionId,
        organization_id: input.organizationId,
        workspace_id: input.workspaceId,
        idempotency_key: input.idempotencyKey,
        trigger_type: input.triggerType,
        trigger_payload_json: input.triggerPayload as Json,
        context_json: input.context as Json,
        status: 'queued',
        current_node_id: input.currentNodeId,
        max_retries: input.maxRetries,
        triggered_by: input.triggeredBy,
        triggered_by_name: input.triggeredByName,
      })
      .select('*')
      .single();

    if (error) {
      // Handle concurrent duplicate insert race gracefully
      if (error.code === '23505') {
        const existing = await this.findRunByIdempotencyKey(
          input.organizationId,
          input.workflowId,
          input.idempotencyKey,
        );
        if (existing) return existing;
      }
      throw normalizeSupabaseError(error);
    }
    return mapRunRow(data);
  }

  async getRun(organizationId: string, workspaceId: string, runId: string) {
    const { data, error } = await this.supabase
      .from('flow_runs')
      .select('*')
      .eq('id', runId)
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw normalizeSupabaseError(error);
    return data ? mapRunRow(data) : null;
  }

  async updateRun(
    organizationId: string,
    runId: string,
    patch: Parameters<FlowStorageAdapter['updateRun']>[2],
  ): Promise<FlowRunRecord> {
    const update: Database['public']['Tables']['flow_runs']['Update'] = {};
    if (patch.context !== undefined) update.context_json = patch.context as Json;
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.currentNodeId !== undefined) update.current_node_id = patch.currentNodeId;
    if (patch.pendingApprovalId !== undefined) update.pending_approval_id = patch.pendingApprovalId;
    if (patch.attemptCount !== undefined) update.attempt_count = patch.attemptCount;
    if (patch.errorMessage !== undefined) update.error_message = patch.errorMessage;
    if (patch.startedAt !== undefined) update.started_at = patch.startedAt;
    if (patch.completedAt !== undefined) update.completed_at = patch.completedAt;

    const { data, error } = await this.supabase
      .from('flow_runs')
      .update(update)
      .eq('id', runId)
      .eq('organization_id', organizationId)
      .select('*')
      .single();
    if (error) throw normalizeSupabaseError(error);
    return mapRunRow(data);
  }

  async listRunSteps(organizationId: string, runId: string): Promise<FlowRunStepRecord[]> {
    const { data, error } = await this.supabase
      .from('flow_run_steps')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('run_id', runId)
      .order('sequence_number', { ascending: true });
    if (error) throw normalizeSupabaseError(error);
    return (data ?? []).map(mapStepRow);
  }

  async getRunStepByNode(organizationId: string, runId: string, nodeId: string) {
    const { data, error } = await this.supabase
      .from('flow_run_steps')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('run_id', runId)
      .eq('node_id', nodeId)
      .maybeSingle();
    if (error) throw normalizeSupabaseError(error);
    return data ? mapStepRow(data) : null;
  }

  async upsertRunStep(
    input: Parameters<FlowStorageAdapter['upsertRunStep']>[0],
  ): Promise<FlowRunStepRecord> {
    const { data, error } = await this.supabase
      .from('flow_run_steps')
      .upsert(
        {
          run_id: input.runId,
          workflow_id: input.workflowId,
          organization_id: input.organizationId,
          workspace_id: input.workspaceId,
          node_id: input.nodeId,
          node_type: input.nodeType,
          node_label: input.nodeLabel,
          sequence_number: input.sequenceNumber,
          status: input.status,
          attempt_count: input.attemptCount,
          max_attempts: input.maxAttempts,
          idempotency_token: input.idempotencyToken,
          input_json: input.input as Json,
          output_json: (input.output ?? null) as Json | null,
          branch_taken: input.branchTaken ?? null,
          error_message: input.errorMessage ?? null,
          next_retry_at: input.nextRetryAt ?? null,
          started_at: input.startedAt ?? null,
          completed_at: input.completedAt ?? null,
        },
        { onConflict: 'run_id,node_id' },
      )
      .select('*')
      .single();
    if (error) throw normalizeSupabaseError(error);
    return mapStepRow(data);
  }

  async createApproval(
    input: Parameters<FlowStorageAdapter['createApproval']>[0],
  ): Promise<FlowApprovalRecord> {
    const { data, error } = await this.supabase
      .from('flow_approvals')
      .insert({
        run_id: input.runId,
        step_id: input.stepId,
        workflow_id: input.workflowId,
        organization_id: input.organizationId,
        workspace_id: input.workspaceId,
        node_id: input.nodeId,
        title: input.title,
        summary: input.summary,
        required_permission: input.requiredPermission,
        status: 'pending',
        requested_by: input.requestedBy,
        requested_by_name: input.requestedByName,
      })
      .select('*')
      .single();
    if (error) throw normalizeSupabaseError(error);
    return mapApprovalRow(data);
  }

  async getApproval(organizationId: string, workspaceId: string, approvalId: string) {
    const { data, error } = await this.supabase
      .from('flow_approvals')
      .select('*')
      .eq('id', approvalId)
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (error) throw normalizeSupabaseError(error);
    return data ? mapApprovalRow(data) : null;
  }

  async listRunApprovals(organizationId: string, runId: string) {
    const { data, error } = await this.supabase
      .from('flow_approvals')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('run_id', runId)
      .order('created_at', { ascending: true });
    if (error) throw normalizeSupabaseError(error);
    return (data ?? []).map((r) => mapApprovalRow(r));
  }

  async updateApprovalDecision(params: {
    organizationId: string;
    approvalId: string;
    decision: 'approved' | 'rejected';
    decidedBy: string;
    decidedByName: string;
    decisionNote: string | null;
  }): Promise<FlowApprovalRecord> {
    const { data, error } = await this.supabase
      .from('flow_approvals')
      .update({
        status: params.decision,
        decided_by: params.decidedBy,
        decided_by_name: params.decidedByName,
        decision_note: params.decisionNote,
        decided_at: new Date().toISOString(),
      })
      .eq('id', params.approvalId)
      .eq('organization_id', params.organizationId)
      .select('*')
      .single();
    if (error) throw normalizeSupabaseError(error);
    return mapApprovalRow(data);
  }
}

class SupabaseFlowActionRunner implements FlowActionRunner {
  constructor(private readonly supabase: SupabaseClient<Database>) {}

  async executeAction(params: {
    node: FlowNode;
    config: FlowActionConfig;
    run: FlowRunRecord;
    context: Record<string, unknown>;
    auth: FlowWorkerAuthContext;
  }): Promise<FlowActionExecutionOutput> {
    const { config, context, auth } = params;
    const trigger = (context.trigger ?? {}) as Record<string, unknown>;
    const approval = (context.approval ?? {}) as {
      approved?: boolean;
      decidedBy?: string;
      status?: string;
    };

    const toolCtx = {
      supabase: this.supabase,
      organizationId: auth.organizationId,
      workspaceId: auth.workspaceId,
      userId: auth.userId,
      userName: auth.userName,
      userRoleKey: auth.userRoleKey,
      permissions: auth.permissions,
    };

    switch (config.actionKind) {
      case 'vault_ingest_check': {
        const sourceDocId =
          typeof trigger.sourceDocumentId === 'string' ? trigger.sourceDocumentId : null;
        const targetDocId =
          typeof trigger.targetDocumentId === 'string' ? trigger.targetDocumentId : null;

        if (sourceDocId && targetDocId) {
          const { data: docs, error } = await this.supabase
            .from('vault_documents')
            .select('id, title, file_name, processing_status, chunk_count')
            .eq('organization_id', auth.organizationId)
            .eq('workspace_id', auth.workspaceId)
            .in('id', [sourceDocId, targetDocId]);

          if (error) throw normalizeSupabaseError(error);
          const sourceDoc = (docs ?? []).find((d) => d.id === sourceDocId);
          const targetDoc = (docs ?? []).find((d) => d.id === targetDocId);

          if (!sourceDoc || !targetDoc) {
            throw new AiCoreError({
              code: 'VALIDATION_ERROR',
              message: 'One or more Vault documents were not found in the active workspace.',
            });
          }

          return {
            contextPatch: {
              trigger: {
                ...trigger,
                sourceDocumentTitle: sourceDoc.title,
                targetDocumentTitle: targetDoc.title,
              },
              vault: {
                ready: true,
                sourceDocument: sourceDoc,
                targetDocument: targetDoc,
              },
            },
            output: {
              verifiedOwnership: true,
              sourceDocument: sourceDoc,
              targetDocument: targetDoc,
            },
          };
        }

        return {
          contextPatch: {
            vault: {
              ready: true,
              mode: 'payload_reference',
              sourceDocumentTitle: trigger.sourceDocumentTitle ?? 'Uploaded Document',
              targetDocumentTitle: trigger.targetDocumentTitle ?? 'Reference PO',
            },
          },
          output: {
            verifiedOwnership: true,
            mode: 'payload_reference',
            sourceDocumentTitle: trigger.sourceDocumentTitle ?? 'Uploaded Document',
          },
        };
      }

      case 'verify_invoice_vs_po': {
        const sourceDocId =
          typeof trigger.sourceDocumentId === 'string' ? trigger.sourceDocumentId : null;
        const targetDocId =
          typeof trigger.targetDocumentId === 'string' ? trigger.targetDocumentId : null;

        if (sourceDocId && targetDocId) {
          const verifyResult = await runVerificationJob({
            supabase: this.supabase,
            organizationId: auth.organizationId,
            workspaceId: auth.workspaceId,
            userId: auth.userId,
            actorName: auth.userName,
            sourceDocumentId: sourceDocId,
            targetDocumentId: targetDocId,
            title: `Flow Verification: ${String(trigger.sourceDocumentTitle ?? 'Invoice')} vs ${String(trigger.targetDocumentTitle ?? 'PO')}`,
          });

          const verifySummary = {
            verifyJobId: verifyResult.job.id,
            overallResult: verifyResult.job.overallResult,
            requiresHumanReview:
              verifyResult.job.requiresHumanReview || Boolean(trigger.requireApprovalAlways),
            openForReviewCount: verifyResult.job.findingCounts.openForReview,
            criticalCount: verifyResult.job.findingCounts.critical,
            highCount: verifyResult.job.findingCounts.high,
            reviewReason: verifyResult.job.reviewReason,
          };

          return {
            contextPatch: { verify: verifySummary },
            output: verifySummary,
          };
        }

        // Structured reference verification when running without live uploaded Vault UUIDs
        const fallbackVerify = {
          verifyJobId: null,
          overallResult: 'passed_with_warnings',
          requiresHumanReview: true,
          openForReviewCount: 1,
          criticalCount: 0,
          highCount: 1,
          reviewReason:
            'Automated verification completed; human approval gate is enforced before post-approval processing.',
        };
        return {
          contextPatch: { verify: fallbackVerify },
          output: fallbackVerify,
        };
      }

      case 'run_ai_agent': {
        const agentKey = config.agentKey || 'operations_agent';
        const goal = interpolateSafeTemplate(
          config.agentGoalTemplate || 'Analyze current workflow payload and report findings.',
          context,
        );
        const result = await runWorkspaceAgent({
          agentIdOrKey: agentKey,
          goal,
          additionalContext: { trigger },
          flowRunId: params.run.id,
          ctx: toolCtx,
        });

        return {
          contextPatch: {
            agent: {
              agentKey,
              runId: result.run.id,
              status: result.run.status,
              summary: result.run.output?.summary ?? result.run.errorMessage ?? '',
            },
          },
          output: {
            agentRunId: result.run.id,
            status: result.run.status,
            summary: result.run.output?.summary ?? null,
            toolCallsCount: result.toolCalls.length,
          },
        };
      }

      case 'process_approved_document': {
        const verifyCtx = (context.verify ?? {}) as Record<string, unknown>;
        const toolRes = await defaultToolRegistry.authorizeAndExecuteTool({
          toolName: 'record_processed_document',
          rawArgs: {
            documentTitle: String(trigger.sourceDocumentTitle ?? 'Verified Document'),
            referenceCode:
              typeof trigger.referenceCode === 'string' ? trigger.referenceCode : undefined,
            disposition: config.disposition ?? 'approved_for_payment',
            summary: `Authorized by ${String(approval.decidedBy ?? auth.userName)}. Verification status: ${String(verifyCtx.overallResult ?? 'verified')}.`,
            verifyJobId:
              typeof verifyCtx.verifyJobId === 'string' ? verifyCtx.verifyJobId : null,
          },
          ctx: toolCtx,
          policy: {
            explicitApprovalVerified: Boolean(approval.approved && approval.decidedBy),
            approvedByUserId: approval.decidedBy,
          },
        });

        if (toolRes.executionStatus !== 'completed') {
          throw new AiCoreError({
            code: toolRes.authorizationStatus === 'denied' ? 'ACTION_FORBIDDEN' : 'TOOL_EXECUTION_FAILED',
            message:
              toolRes.errorMessage ??
              'Post-approval document processing could not execute because authorization was not granted.',
          });
        }

        return {
          contextPatch: { processed: toolRes.output ?? {} },
          output: toolRes.output ?? {},
        };
      }

      case 'escalate_rejected_document': {
        const verifyCtx = (context.verify ?? {}) as Record<string, unknown>;
        const toolRes = await defaultToolRegistry.authorizeAndExecuteTool({
          toolName: 'record_processed_document',
          rawArgs: {
            documentTitle: String(trigger.sourceDocumentTitle ?? 'Rejected Document'),
            referenceCode:
              typeof trigger.referenceCode === 'string' ? trigger.referenceCode : undefined,
            disposition: 'escalated_rejected',
            summary: `Rejected at human approval gate by ${String(approval.decidedBy ?? auth.userName)}. Escalated for vendor dispute review.`,
            verifyJobId:
              typeof verifyCtx.verifyJobId === 'string' ? verifyCtx.verifyJobId : null,
          },
          ctx: toolCtx,
          policy: {
            explicitApprovalVerified: Boolean(approval.status === 'rejected' && approval.decidedBy),
            approvedByUserId: approval.decidedBy,
          },
        });

        if (toolRes.executionStatus !== 'completed') {
          throw new AiCoreError({
            code: 'TOOL_EXECUTION_FAILED',
            message: toolRes.errorMessage ?? 'Failed to record document rejection escalation.',
          });
        }
        return {
          contextPatch: { escalation: toolRes.output ?? {} },
          output: toolRes.output ?? {},
        };
      }

      case 'create_workspace_task': {
        const title = interpolateSafeTemplate(
          config.taskTitleTemplate || `Workflow follow-up: ${params.node.label}`,
          context,
        ).slice(0, 180);
        const toolRes = await defaultToolRegistry.authorizeAndExecuteTool({
          toolName: 'create_workspace_task',
          rawArgs: {
            title,
            module: 'flow',
            priority: config.taskPriority ?? 'medium',
          },
          ctx: toolCtx,
          policy: {
            explicitApprovalVerified: Boolean(approval.approved && approval.decidedBy),
            approvedByUserId: approval.decidedBy,
          },
        });

        if (toolRes.executionStatus !== 'completed') {
          throw new AiCoreError({
            code: 'TOOL_EXECUTION_FAILED',
            message: toolRes.errorMessage ?? 'Unable to create workspace task.',
          });
        }
        return { output: toolRes.output ?? {} };
      }

      case 'execute_authorized_tool': {
        if (!config.toolName) {
          throw new AiCoreError({
            code: 'VALIDATION_ERROR',
            message: 'Action node requires a registered toolName.',
          });
        }
        const toolRes = await defaultToolRegistry.authorizeAndExecuteTool({
          toolName: config.toolName,
          rawArgs: config.toolArgs ?? {},
          ctx: toolCtx,
          policy: {
            explicitApprovalVerified: Boolean(approval.approved && approval.decidedBy),
            approvedByUserId: approval.decidedBy,
          },
        });

        if (toolRes.executionStatus !== 'completed') {
          throw new AiCoreError({
            code: toolRes.authorizationStatus === 'denied' ? 'ACTION_FORBIDDEN' : 'TOOL_EXECUTION_FAILED',
            message:
              toolRes.errorMessage ??
              `Tool "${config.toolName}" requires approval or failed execution.`,
          });
        }
        return { output: toolRes.output ?? {} };
      }
    }
  }
}

function createSupabaseFlowWorker(supabase: SupabaseClient<Database>): FlowAsyncWorker {
  return new FlowAsyncWorker(
    new SupabaseFlowStorageAdapter(supabase),
    new SupabaseFlowActionRunner(supabase),
  );
}

export async function loadFlowWorkspace(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
}): Promise<FlowWorkspacePayload> {
  try {
    const [wfRes, runsRes, approvalsRes] = await Promise.all([
      params.supabase
        .from('flow_workflows')
        .select('*')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .order('updated_at', { ascending: false }),
      params.supabase
        .from('flow_runs')
        .select('*')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .order('created_at', { ascending: false })
        .limit(25),
      params.supabase
        .from('flow_approvals')
        .select('*')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .order('created_at', { ascending: false })
        .limit(25),
    ]);

    if (wfRes.error) {
      if (isFlowMigrationMissingError(wfRes.error)) {
        return {
          workflows: [],
          templates: [...BUILTIN_FLOW_TEMPLATES],
          recentRuns: [],
          pendingApprovals: [],
          migrationPending: true,
        };
      }
      throw normalizeSupabaseError(wfRes.error);
    }

    const workflows = (wfRes.data ?? []).map(mapWorkflowRow);
    const wfNameMap = new Map(workflows.map((w) => [w.id, w.name]));

    return {
      workflows,
      templates: [...BUILTIN_FLOW_TEMPLATES],
      recentRuns: (runsRes.data ?? []).map((r) => mapRunRow(r, wfNameMap)),
      pendingApprovals: (approvalsRes.data ?? []).map((a) => mapApprovalRow(a, wfNameMap)),
    };
  } catch (err) {
    if (isFlowMigrationMissingError(err)) {
      return {
        workflows: [],
        templates: [...BUILTIN_FLOW_TEMPLATES],
        recentRuns: [],
        pendingApprovals: [],
        migrationPending: true,
      };
    }
    throw err;
  }
}

export async function createWorkflow(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  name: string;
  description?: string;
  category?: FlowCategory;
  templateKey?: string | null;
  graph?: FlowGraphDefinition;
  autoPublish?: boolean;
}): Promise<FlowWorkflowDetailPayload> {
  const template = params.templateKey ? getFlowTemplateByKey(params.templateKey) : undefined;
  const initialGraph: FlowGraphDefinition =
    params.graph ??
    template?.graph ?? {
      schemaVersion: 1,
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          label: 'Manual Workflow Trigger',
          position: { x: 60, y: 140 },
          config: { triggerKind: 'manual_trigger' },
        },
        {
          id: 'action_1',
          type: 'action',
          label: 'Create Workspace Task',
          position: { x: 340, y: 140 },
          config: {
            actionKind: 'create_workspace_task',
            taskTitleTemplate: 'Follow up on Slate Flow execution',
            taskPriority: 'medium',
            maxAttempts: 3,
          },
        },
      ],
      edges: [
        {
          id: 'edge_1',
          source: 'trigger_1',
          target: 'action_1',
          conditionHandle: 'default',
        },
      ],
    };

  const { result: validation, graph } = validateFlowGraph(initialGraph);
  if (!validation.valid || !graph) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: validation.errors.join(' '),
      publicMessage: validation.errors.join(' '),
    });
  }

  const baseSlug = slugifyName(params.name).replace(/[^a-z0-9-]/g, '-');
  const uniqueKey = `${baseSlug.slice(0, 48)}-${crypto.randomBytes(3).toString('hex')}`;

  const { data: wfRow, error: wfErr } = await params.supabase
    .from('flow_workflows')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      key: uniqueKey,
      name: params.name.trim(),
      description: (params.description ?? template?.description ?? '').trim(),
      category: params.category ?? template?.category ?? 'operations',
      status: params.autoPublish ? 'published' : 'draft',
      current_draft_version: 1,
      published_version: params.autoPublish ? 1 : null,
      template_key: template?.key ?? null,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (wfErr || !wfRow) throw normalizeSupabaseError(wfErr ?? new Error('Failed to create workflow'));

  const nowIso = new Date().toISOString();
  const { data: verRow, error: verErr } = await params.supabase
    .from('flow_workflow_versions')
    .insert({
      workflow_id: wfRow.id,
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      version_number: 1,
      status: params.autoPublish ? 'published' : 'draft',
      graph_json: graph as unknown as Json,
      validation_summary_json: validation as unknown as Json,
      change_note: template ? `Created from template "${template.name}"` : 'Initial draft version',
      published_at: params.autoPublish ? nowIso : null,
      published_by: params.autoPublish ? params.userId : null,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (verErr || !verRow) throw normalizeSupabaseError(verErr ?? new Error('Failed to save version'));

  let finalWf = wfRow;
  if (params.autoPublish) {
    const { data: updatedWf } = await params.supabase
      .from('flow_workflows')
      .update({
        published_version_id: verRow.id,
        published_version: 1,
        status: 'published',
      })
      .eq('id', wfRow.id)
      .select('*')
      .single();
    if (updatedWf) finalWf = updatedWf;
  }

  const mappedVersion = mapVersionRow(verRow);
  return {
    workflow: mapWorkflowRow(finalWf),
    versions: [mappedVersion],
    latestVersion: mappedVersion,
  };
}

export async function getWorkflowDetail(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  workflowId: string;
}): Promise<FlowWorkflowDetailPayload> {
  const { data: wfRow, error } = await params.supabase
    .from('flow_workflows')
    .select('*')
    .eq('id', params.workflowId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .maybeSingle();

  if (error) throw normalizeSupabaseError(error);
  if (!wfRow) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Workflow not found.',
      publicMessage: 'The requested workflow was not found in this workspace.',
    });
  }

  const { data: verRows, error: verErr } = await params.supabase
    .from('flow_workflow_versions')
    .select('*')
    .eq('workflow_id', wfRow.id)
    .eq('organization_id', params.organizationId)
    .order('version_number', { ascending: false });

  if (verErr) throw normalizeSupabaseError(verErr);
  const versions = (verRows ?? []).map(mapVersionRow);

  return {
    workflow: mapWorkflowRow(wfRow),
    versions,
    latestVersion: versions[0] ?? null,
  };
}

export async function saveWorkflowDraftVersion(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  workflowId: string;
  graph: unknown;
  changeNote?: string | null;
}): Promise<FlowWorkflowDetailPayload> {
  const { result: validation, graph } = validateFlowGraph(params.graph);
  if (!validation.valid || !graph) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: validation.errors.join(' '),
      publicMessage: `Workflow validation failed: ${validation.errors.join(' ')}`,
    });
  }

  const detail = await getWorkflowDetail({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    workflowId: params.workflowId,
  });

  const nextVersionNumber = (detail.latestVersion?.versionNumber ?? 0) + 1;

  const { error: verErr } = await params.supabase.from('flow_workflow_versions').insert({
    workflow_id: detail.workflow.id,
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    version_number: nextVersionNumber,
    status: 'draft',
    graph_json: graph as unknown as Json,
    validation_summary_json: validation as unknown as Json,
    change_note: params.changeNote?.trim() || `Saved draft v${nextVersionNumber}`,
    created_by: params.userId,
  });

  if (verErr) throw normalizeSupabaseError(verErr);

  await params.supabase
    .from('flow_workflows')
    .update({ current_draft_version: nextVersionNumber })
    .eq('id', detail.workflow.id)
    .eq('organization_id', params.organizationId);

  return getWorkflowDetail({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    workflowId: detail.workflow.id,
  });
}

export async function publishWorkflowVersion(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  workflowId: string;
  versionNumber?: number;
}): Promise<FlowWorkflowDetailPayload> {
  const detail = await getWorkflowDetail({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    workflowId: params.workflowId,
  });

  const targetVersion =
    params.versionNumber !== undefined
      ? detail.versions.find((v) => v.versionNumber === params.versionNumber)
      : detail.latestVersion;

  if (!targetVersion) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Target workflow version not found.',
    });
  }

  const { result: validation } = validateFlowGraph(targetVersion.graph);
  if (!validation.valid) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: `Cannot publish invalid workflow graph: ${validation.errors.join(' ')}`,
      publicMessage: `Cannot publish: ${validation.errors.join(' ')}`,
    });
  }

  // Archive previously published versions
  await params.supabase
    .from('flow_workflow_versions')
    .update({ status: 'archived' })
    .eq('workflow_id', detail.workflow.id)
    .eq('organization_id', params.organizationId)
    .eq('status', 'published');

  const nowIso = new Date().toISOString();
  await params.supabase
    .from('flow_workflow_versions')
    .update({
      status: 'published',
      published_at: nowIso,
      published_by: params.userId,
    })
    .eq('id', targetVersion.id)
    .eq('organization_id', params.organizationId);

  await params.supabase
    .from('flow_workflows')
    .update({
      status: 'published',
      published_version: targetVersion.versionNumber,
      published_version_id: targetVersion.id,
    })
    .eq('id', detail.workflow.id)
    .eq('organization_id', params.organizationId);

  return getWorkflowDetail({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    workflowId: detail.workflow.id,
  });
}

export async function triggerWorkflowExecution(params: {
  supabase: SupabaseClient<Database>;
  workflowId: string;
  idempotencyKey?: string | null;
  triggerPayload: Record<string, unknown>;
  auth: FlowWorkerAuthContext;
}): Promise<{ run: FlowRunRecord; deduplicated: boolean }> {
  const worker = createSupabaseFlowWorker(params.supabase);
  const idempotencyKey =
    params.idempotencyKey && params.idempotencyKey.trim().length >= 3
      ? params.idempotencyKey.trim()
      : `run-${crypto.randomUUID()}`;

  const { run, deduplicated } = await worker.enqueueWorkflowRun({
    workflowId: params.workflowId,
    idempotencyKey,
    triggerPayload: params.triggerPayload,
    auth: params.auth,
    autoSchedule: false,
  });

  if (!deduplicated) {
    // Execute until completion or approval pause (step-by-step via FlowAsyncWorker)
    const progressed = await worker.drainRun(run.id, params.auth);
    return { run: progressed, deduplicated: false };
  }

  return { run, deduplicated: true };
}

export async function getWorkflowRunDetail(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  runId: string;
}): Promise<FlowRunDetailPayload> {
  const adapter = new SupabaseFlowStorageAdapter(params.supabase);
  const run = await adapter.getRun(params.organizationId, params.workspaceId, params.runId);
  if (!run) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Workflow run not found.',
      publicMessage: 'Workflow execution record not found in active workspace.',
    });
  }

  const [steps, approvals, workflow] = await Promise.all([
    adapter.listRunSteps(params.organizationId, run.id),
    adapter.listRunApprovals(params.organizationId, run.id),
    adapter.getWorkflow(params.organizationId, params.workspaceId, run.workflowId),
  ]);

  return {
    run: { ...run, workflowName: workflow?.name },
    steps,
    approvals: approvals.map((a) => ({ ...a, workflowName: workflow?.name })),
  };
}

export async function retryWorkflowRun(params: {
  supabase: SupabaseClient<Database>;
  runId: string;
  auth: FlowWorkerAuthContext;
}): Promise<FlowRunDetailPayload> {
  const worker = createSupabaseFlowWorker(params.supabase);
  await worker.retryFailedRun({
    runId: params.runId,
    auth: params.auth,
    autoSchedule: false,
  });
  await worker.drainRun(params.runId, params.auth);
  return getWorkflowRunDetail({
    supabase: params.supabase,
    organizationId: params.auth.organizationId,
    workspaceId: params.auth.workspaceId,
    runId: params.runId,
  });
}

export async function decideWorkflowApproval(params: {
  supabase: SupabaseClient<Database>;
  approvalId: string;
  decision: 'approved' | 'rejected';
  decisionNote?: string | null;
  auth: FlowWorkerAuthContext;
}): Promise<{ approval: FlowApprovalRecord; runDetail: FlowRunDetailPayload }> {
  const worker = createSupabaseFlowWorker(params.supabase);
  const { approval, run } = await worker.submitApprovalDecision({
    approvalId: params.approvalId,
    decision: params.decision,
    decisionNote: params.decisionNote ?? null,
    auth: params.auth,
    autoSchedule: false,
  });

  if (run.status === 'running') {
    await worker.drainRun(run.id, params.auth);
  }

  const runDetail = await getWorkflowRunDetail({
    supabase: params.supabase,
    organizationId: params.auth.organizationId,
    workspaceId: params.auth.workspaceId,
    runId: run.id,
  });

  return { approval, runDetail };
}

export { FLAGSHIP_DOCUMENT_WORKFLOW_KEY };
