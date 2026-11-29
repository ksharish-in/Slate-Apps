/**
 * Slate AI Agents Server Service Layer.
 *
 * Manages:
 * - Idempotent workspace seeding of the 7 initial governed Slate AI Agents
 * - Listing agents, tool catalog, and approved Gemini models
 * - Updating agent configuration (objective, model, allowed tools, knowledge permissions, limits, approval policy)
 * - Executing governed agent runs and inspecting run + tool-call audit history
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { AiCoreError } from '../ai/errors';
import { defaultModelRegistry } from '../ai/models';
import { defaultToolRegistry, type ToolExecutionContext } from '../ai/tools';
import { normalizeSupabaseError } from '../supabase/errors';
import type { Database, Json, TableRow } from '../supabase/types';
import { INITIAL_SLATE_AGENTS } from './catalog';
import { executeGovernedAgentRun } from './executor';
import type {
  AgentApprovalPolicy,
  AgentExecutionLimits,
  AgentKnowledgePermissions,
  AgentModelConfig,
  AgentRecord,
  AgentRunOutput,
  AgentRunRecord,
  AgentToolCallRecord,
  AgentsWorkspacePayload,
} from './types';

export function isAgentsMigrationMissingError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  if (e.code === '42P01' || e.code === 'PGRST205') return true;
  if (typeof e.message === 'string' && /ai_agent(s|_runs|_tool_calls)/i.test(e.message)) {
    return true;
  }
  return false;
}

function mapAgentRow(row: TableRow<'ai_agents'>): AgentRecord {
  const defaultSpec =
    INITIAL_SLATE_AGENTS.find((a) => a.key === row.key) ?? INITIAL_SLATE_AGENTS[0];

  const modelConfig =
    row.model_config_json && typeof row.model_config_json === 'object' && !Array.isArray(row.model_config_json)
      ? ({ ...defaultSpec.modelConfig, ...(row.model_config_json as Record<string, unknown>) } as AgentModelConfig)
      : { ...defaultSpec.modelConfig };

  const allowedTools = Array.isArray(row.allowed_tools_json)
    ? (row.allowed_tools_json as unknown[]).filter((v): v is string => typeof v === 'string')
    : [...defaultSpec.allowedTools];

  const knowledgePermissions =
    row.knowledge_permissions_json &&
    typeof row.knowledge_permissions_json === 'object' &&
    !Array.isArray(row.knowledge_permissions_json)
      ? ({
          ...defaultSpec.knowledgePermissions,
          ...(row.knowledge_permissions_json as Record<string, unknown>),
        } as AgentKnowledgePermissions)
      : { ...defaultSpec.knowledgePermissions };

  const executionLimits =
    row.execution_limits_json &&
    typeof row.execution_limits_json === 'object' &&
    !Array.isArray(row.execution_limits_json)
      ? ({
          ...defaultSpec.executionLimits,
          ...(row.execution_limits_json as Record<string, unknown>),
        } as AgentExecutionLimits)
      : { ...defaultSpec.executionLimits };

  const approvalPolicy =
    row.approval_policy_json &&
    typeof row.approval_policy_json === 'object' &&
    !Array.isArray(row.approval_policy_json)
      ? ({
          ...defaultSpec.approvalPolicy,
          ...(row.approval_policy_json as Record<string, unknown>),
        } as AgentApprovalPolicy)
      : { ...defaultSpec.approvalPolicy };

  return {
    id: row.id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    key: row.key,
    name: row.name,
    roleType: row.role_type,
    module: row.module,
    objective: row.objective,
    modelConfig,
    allowedTools,
    knowledgePermissions,
    executionLimits,
    approvalPolicy,
    isEnabled: row.is_enabled,
    isSystemDefault: row.is_system_default,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAgentRunRow(
  row: TableRow<'ai_agent_runs'>,
  agentMap?: Map<string, AgentRecord>,
): AgentRunRecord {
  const agent = agentMap?.get(row.agent_id);
  return {
    id: row.id,
    agentId: row.agent_id,
    agentName: agent?.name,
    agentKey: agent?.key,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    triggeredByUserId: row.triggered_by_user_id,
    triggeredByName: row.triggered_by_name,
    flowRunId: row.flow_run_id,
    goal: row.goal,
    status: row.status,
    provider: row.provider,
    modelId: row.model_id,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    estimatedCostUsd: Number(row.estimated_cost_usd ?? 0),
    latencyMs: row.latency_ms,
    stepsUsed: row.steps_used,
    toolCallsUsed: row.tool_calls_used,
    output:
      row.output_json && typeof row.output_json === 'object' && !Array.isArray(row.output_json)
        ? (row.output_json as unknown as AgentRunOutput)
        : null,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

function mapToolCallRow(row: TableRow<'ai_agent_tool_calls'>): AgentToolCallRecord {
  return {
    id: row.id,
    agentRunId: row.agent_run_id,
    agentId: row.agent_id,
    toolName: row.tool_name,
    authorizationStatus: row.authorization_status,
    executionStatus: row.execution_status,
    arguments:
      row.arguments_json && typeof row.arguments_json === 'object' && !Array.isArray(row.arguments_json)
        ? (row.arguments_json as Record<string, unknown>)
        : {},
    result:
      row.result_json && typeof row.result_json === 'object' && !Array.isArray(row.result_json)
        ? (row.result_json as Record<string, unknown>)
        : null,
    errorMessage: row.error_message,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
  };
}

export async function ensureInitialWorkspaceAgents(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  canSeed: boolean;
}): Promise<AgentRecord[]> {
  const { data: existing, error } = await params.supabase
    .from('ai_agents')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .order('created_at', { ascending: true });

  if (error) {
    if (isAgentsMigrationMissingError(error)) {
      throw new AiCoreError({
        code: 'MIGRATION_PENDING',
        message: 'Slate AI Agents migration 0010 is pending.',
        publicMessage:
          'Slate AI Agents tables are not yet provisioned. Apply migration 20261129001000_slate_agents_tables.sql.',
      });
    }
    throw normalizeSupabaseError(error);
  }

  const existingKeys = new Set((existing ?? []).map((r) => r.key));
  const missing = INITIAL_SLATE_AGENTS.filter((spec) => !existingKeys.has(spec.key));

  if (missing.length > 0 && params.canSeed) {
    await params.supabase.from('ai_agents').upsert(
      missing.map((spec) => ({
        organization_id: params.organizationId,
        workspace_id: params.workspaceId,
        key: spec.key,
        name: spec.name,
        role_type: spec.roleType,
        module: spec.module,
        objective: spec.objective,
        model_config_json: spec.modelConfig as unknown as Json,
        allowed_tools_json: spec.allowedTools as unknown as Json,
        knowledge_permissions_json: spec.knowledgePermissions as unknown as Json,
        execution_limits_json: spec.executionLimits as unknown as Json,
        approval_policy_json: spec.approvalPolicy as unknown as Json,
        is_enabled: true,
        is_system_default: true,
        created_by: params.userId,
      })),
      { onConflict: 'workspace_id,key', ignoreDuplicates: true },
    );

    const { data: reloaded } = await params.supabase
      .from('ai_agents')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('workspace_id', params.workspaceId)
      .order('created_at', { ascending: true });

    return (reloaded ?? []).map(mapAgentRow);
  }

  return (existing ?? []).map(mapAgentRow);
}

export async function loadAgentsWorkspace(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  canSeed: boolean;
}): Promise<AgentsWorkspacePayload> {
  const availableModels = defaultModelRegistry
    .list({ capability: 'chat' })
    .map((m) => ({
      id: m.id,
      displayName: m.displayName,
      tier: m.tier,
      description: m.description,
    }));

  const toolCatalog = defaultToolRegistry.listCatalogSummaries();

  try {
    const agents = await ensureInitialWorkspaceAgents(params);
    const agentMap = new Map(agents.map((a) => [a.id, a]));

    const { data: runsData } = await params.supabase
      .from('ai_agent_runs')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('workspace_id', params.workspaceId)
      .order('created_at', { ascending: false })
      .limit(25);

    return {
      agents,
      recentRuns: (runsData ?? []).map((r) => mapAgentRunRow(r, agentMap)),
      toolCatalog,
      availableModels,
    };
  } catch (err) {
    if (err instanceof AiCoreError && err.code === 'MIGRATION_PENDING') {
      return {
        agents: [],
        recentRuns: [],
        toolCatalog,
        availableModels,
        migrationPending: true,
      };
    }
    throw err;
  }
}

export async function updateAgentConfiguration(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  agentId: string;
  objective?: string;
  modelConfig?: AgentModelConfig;
  allowedTools?: string[];
  knowledgePermissions?: AgentKnowledgePermissions;
  executionLimits?: AgentExecutionLimits;
  approvalPolicy?: AgentApprovalPolicy;
  isEnabled?: boolean;
}): Promise<AgentRecord> {
  // Validate model & tool names against central registries
  if (params.modelConfig) {
    defaultModelRegistry.get(params.modelConfig.modelId);
  }
  if (params.allowedTools) {
    for (const toolName of params.allowedTools) {
      if (!defaultToolRegistry.has(toolName)) {
        throw new AiCoreError({
          code: 'VALIDATION_ERROR',
          message: `Unknown tool "${toolName}" in agent allowlist.`,
          publicMessage: `Tool "${toolName}" is not registered in the central Tool Registry.`,
        });
      }
    }
  }

  const updatePayload: Database['public']['Tables']['ai_agents']['Update'] = {};
  if (params.objective !== undefined) updatePayload.objective = params.objective;
  if (params.modelConfig !== undefined)
    updatePayload.model_config_json = params.modelConfig as unknown as Json;
  if (params.allowedTools !== undefined)
    updatePayload.allowed_tools_json = params.allowedTools as unknown as Json;
  if (params.knowledgePermissions !== undefined)
    updatePayload.knowledge_permissions_json = params.knowledgePermissions as unknown as Json;
  if (params.executionLimits !== undefined)
    updatePayload.execution_limits_json = params.executionLimits as unknown as Json;
  if (params.approvalPolicy !== undefined)
    updatePayload.approval_policy_json = params.approvalPolicy as unknown as Json;
  if (params.isEnabled !== undefined) updatePayload.is_enabled = params.isEnabled;

  const { data, error } = await params.supabase
    .from('ai_agents')
    .update(updatePayload)
    .eq('id', params.agentId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .select('*')
    .maybeSingle();

  if (error) throw normalizeSupabaseError(error);
  if (!data) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Agent not found in active workspace.',
      publicMessage: 'The requested agent was not found in your active workspace.',
    });
  }

  return mapAgentRow(data);
}

export async function runWorkspaceAgent(params: {
  agentIdOrKey: string;
  goal: string;
  additionalContext?: Record<string, unknown>;
  flowRunId?: string | null;
  ctx: ToolExecutionContext;
}): Promise<{ run: AgentRunRecord; toolCalls: AgentToolCallRecord[] }> {
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.agentIdOrKey);

  // Ensure workspace agents exist if referenced by key
  if (!isUuid) {
    await ensureInitialWorkspaceAgents({
      supabase: params.ctx.supabase,
      organizationId: params.ctx.organizationId,
      workspaceId: params.ctx.workspaceId,
      userId: params.ctx.userId,
      canSeed: true,
    });
  }

  let q = params.ctx.supabase
    .from('ai_agents')
    .select('*')
    .eq('organization_id', params.ctx.organizationId)
    .eq('workspace_id', params.ctx.workspaceId);

  q = isUuid ? q.eq('id', params.agentIdOrKey) : q.eq('key', params.agentIdOrKey);

  const { data, error } = await q.maybeSingle();
  if (error) throw normalizeSupabaseError(error);
  if (!data) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: `Agent "${params.agentIdOrKey}" was not found in the active workspace.`,
      publicMessage: 'The selected AI agent was not found in this workspace.',
    });
  }

  return executeGovernedAgentRun({
    agent: mapAgentRow(data),
    goal: params.goal,
    additionalContext: params.additionalContext,
    flowRunId: params.flowRunId ?? null,
    ctx: params.ctx,
  });
}

export async function getAgentRunDetail(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  runId: string;
}): Promise<{ run: AgentRunRecord; toolCalls: AgentToolCallRecord[] }> {
  const { data: runRow, error } = await params.supabase
    .from('ai_agent_runs')
    .select('*')
    .eq('id', params.runId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .maybeSingle();

  if (error) throw normalizeSupabaseError(error);
  if (!runRow) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Agent run not found.',
      publicMessage: 'Agent execution record was not found.',
    });
  }

  const { data: agentRow } = await params.supabase
    .from('ai_agents')
    .select('*')
    .eq('id', runRow.agent_id)
    .maybeSingle();

  const agentMap = new Map<string, AgentRecord>();
  if (agentRow) agentMap.set(agentRow.id, mapAgentRow(agentRow));

  const { data: toolRows } = await params.supabase
    .from('ai_agent_tool_calls')
    .select('*')
    .eq('agent_run_id', params.runId)
    .eq('organization_id', params.organizationId)
    .order('created_at', { ascending: true });

  return {
    run: mapAgentRunRow(runRow, agentMap),
    toolCalls: (toolRows ?? []).map(mapToolCallRow),
  };
}
