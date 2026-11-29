/**
 * Supabase-Backed Conversation Management, Message Persistence, Execution History,
 * Usage Tracking, and Action Proposal Persistence for Slate AI Core.
 *
 * Every query is strictly scoped by server-verified (organizationId, workspaceId, userId)
 * and executed through the authenticated user's RLS-enforced Supabase client.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json, TableRow } from '../supabase/types';
import { normalizeSupabaseError } from '../supabase/errors';
import { AiCoreError } from './errors';
import type {
  ActionProposalRecord,
  ActionProposalState,
  ActionSensitivity,
  AiCitation,
  AiExecutionRecord,
  AiTokenUsage,
  StoredAttachmentMeta,
  StructuredAiResponse,
} from './types';

export function isAiMigrationMissingError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    /relation .*ai_(conversations|messages|executions|action_proposals|usage_logs).* does not exist|Could not find the table/i.test(
      err.message ?? '',
    )
  );
}

export function mapActionProposalRow(row: TableRow<'ai_action_proposals'>): ActionProposalRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    executionId: row.execution_id,
    proposedByUserId: row.proposed_by_user_id,
    toolName: row.tool_name,
    title: row.title,
    summary: row.summary,
    arguments:
      row.arguments_json && typeof row.arguments_json === 'object' && !Array.isArray(row.arguments_json)
        ? (row.arguments_json as Record<string, unknown>)
        : {},
    sensitivity: row.sensitivity,
    requiresApproval: row.requires_approval,
    requiredPermission: row.required_permission,
    state: row.state,
    approvedBy: row.approved_by,
    approvedAt: row.approved_at,
    rejectedBy: row.rejected_by,
    rejectedAt: row.rejected_at,
    rejectionReason: row.rejection_reason,
    executedBy: row.executed_by,
    executedAt: row.executed_at,
    executionResult:
      row.execution_result_json &&
      typeof row.execution_result_json === 'object' &&
      !Array.isArray(row.execution_result_json)
        ? (row.execution_result_json as Record<string, unknown>)
        : null,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapExecutionRow(row: TableRow<'ai_executions'>): AiExecutionRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    userId: row.user_id,
    provider: row.provider,
    modelId: row.model_id,
    promptTemplateId: row.prompt_template_id,
    status: row.status,
    latencyMs: row.latency_ms,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    totalTokens: row.total_tokens,
    estimatedCostUsd: Number(row.estimated_cost_usd),
    safetyFlags: Array.isArray(row.safety_flags_json)
      ? (row.safety_flags_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export async function listUserConversations(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
}): Promise<{ migrationPending: boolean; conversations: TableRow<'ai_conversations'>[] }> {
  const { data, error } = await params.supabase
    .from('ai_conversations')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .eq('user_id', params.userId)
    .eq('status', 'active')
    .order('last_message_at', { ascending: false })
    .limit(40);

  if (isAiMigrationMissingError(error)) {
    return { migrationPending: true, conversations: [] };
  }
  if (error) throw normalizeSupabaseError(error);
  return { migrationPending: false, conversations: data ?? [] };
}

export async function createConversation(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  title?: string;
  modelId: string;
}): Promise<TableRow<'ai_conversations'>> {
  const { data, error } = await params.supabase
    .from('ai_conversations')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      user_id: params.userId,
      title: params.title?.trim().slice(0, 120) || 'New conversation',
      model_id: params.modelId,
    })
    .select('*')
    .single();

  if (isAiMigrationMissingError(error)) {
    throw new AiCoreError({
      code: 'MIGRATION_PENDING',
      message: 'Migration 0007 (Slate AI Core tables) is not applied yet.',
      publicMessage:
        'Apply migration 20261129000700_slate_ai_core_tables.sql (`supabase db push`) to persist Ask Slate conversations.',
    });
  }
  if (error || !data) throw normalizeSupabaseError(error ?? new Error('Unable to create conversation'));
  return data;
}

export async function loadConversationDetail(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  conversationId: string;
}): Promise<{
  conversation: TableRow<'ai_conversations'>;
  messages: TableRow<'ai_messages'>[];
  actions: ActionProposalRecord[];
}> {
  const { data: conversation, error: convErr } = await params.supabase
    .from('ai_conversations')
    .select('*')
    .eq('id', params.conversationId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .eq('user_id', params.userId)
    .maybeSingle();

  if (isAiMigrationMissingError(convErr)) {
    throw new AiCoreError({
      code: 'MIGRATION_PENDING',
      message: 'Migration 0007 is pending.',
    });
  }
  if (convErr) throw normalizeSupabaseError(convErr);
  if (!conversation) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Conversation not found in the active workspace.',
      publicMessage: 'Conversation not found in this workspace.',
    });
  }

  const [msgRes, actRes] = await Promise.all([
    params.supabase
      .from('ai_messages')
      .select('*')
      .eq('conversation_id', conversation.id)
      .eq('organization_id', params.organizationId)
      .order('created_at', { ascending: true })
      .limit(100),
    params.supabase
      .from('ai_action_proposals')
      .select('*')
      .eq('conversation_id', conversation.id)
      .eq('organization_id', params.organizationId)
      .order('created_at', { ascending: false })
      .limit(40),
  ]);

  if (msgRes.error) throw normalizeSupabaseError(msgRes.error);
  if (actRes.error) throw normalizeSupabaseError(actRes.error);

  return {
    conversation,
    messages: msgRes.data ?? [],
    actions: (actRes.data ?? []).map(mapActionProposalRow),
  };
}

export async function persistMessage(params: {
  supabase: SupabaseClient<Database>;
  conversationId: string;
  organizationId: string;
  workspaceId: string;
  userId: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: StoredAttachmentMeta[];
  structured?: StructuredAiResponse | null;
  citations?: AiCitation[];
  provider?: string | null;
  modelId?: string | null;
  usage?: AiTokenUsage | null;
}): Promise<TableRow<'ai_messages'>> {
  const { data, error } = await params.supabase
    .from('ai_messages')
    .insert({
      conversation_id: params.conversationId,
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      user_id: params.userId,
      role: params.role,
      content: params.content,
      attachments_json: (params.attachments ?? []) as unknown as Json,
      structured_response_json: (params.structured ?? null) as unknown as Json,
      citations_json: (params.citations ?? []) as unknown as Json,
      provider: params.provider ?? null,
      model_id: params.modelId ?? null,
      token_usage_json: (params.usage ?? null) as unknown as Json,
    })
    .select('*')
    .single();

  if (error || !data) throw normalizeSupabaseError(error ?? new Error('Unable to save message'));

  await params.supabase
    .from('ai_conversations')
    .update({
      last_message_at: new Date().toISOString(),
      ...(params.modelId ? { model_id: params.modelId } : {}),
    })
    .eq('id', params.conversationId)
    .eq('organization_id', params.organizationId);

  return data;
}

export async function recordExecutionAndUsage(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  conversationId: string | null;
  messageId: string | null;
  userId: string;
  provider: string;
  modelId: string;
  promptTemplateId: string;
  requestType: 'chat' | 'stream' | 'structured' | 'agent';
  status: 'completed' | 'failed' | 'rate_limited' | 'blocked';
  latencyMs: number;
  usage: AiTokenUsage;
  safetyFlags: string[];
  errorCode?: string | null;
  errorMessage?: string | null;
}): Promise<AiExecutionRecord | null> {
  const { data: execRow, error: execErr } = await params.supabase
    .from('ai_executions')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      conversation_id: params.conversationId,
      message_id: params.messageId,
      user_id: params.userId,
      provider: params.provider,
      model_id: params.modelId,
      prompt_template_id: params.promptTemplateId,
      status: params.status,
      latency_ms: Math.max(0, Math.round(params.latencyMs)),
      input_tokens: params.usage.inputTokens,
      output_tokens: params.usage.outputTokens,
      total_tokens: params.usage.totalTokens,
      estimated_cost_usd: params.usage.estimatedCostUsd,
      safety_flags_json: params.safetyFlags as unknown as Json,
      error_code: params.errorCode ?? null,
      error_message: params.errorMessage ?? null,
      completed_at: new Date().toISOString(),
    })
    .select('*')
    .maybeSingle();

  if (execErr || !execRow) {
    return null;
  }

  if (params.status === 'completed' || params.usage.totalTokens > 0) {
    await params.supabase.from('ai_usage_logs').insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      user_id: params.userId,
      execution_id: execRow.id,
      provider: params.provider,
      model_id: params.modelId,
      request_type: params.requestType,
      input_tokens: params.usage.inputTokens,
      output_tokens: params.usage.outputTokens,
      total_tokens: params.usage.totalTokens,
      estimated_cost_usd: params.usage.estimatedCostUsd,
    });
  }

  return mapExecutionRow(execRow);
}

export async function createActionProposalRecord(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  conversationId: string | null;
  messageId: string | null;
  executionId: string | null;
  userId: string;
  toolName: string;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
  sensitivity: ActionSensitivity;
  requiresApproval: boolean;
  requiredPermission: string;
  state: ActionProposalState;
}): Promise<ActionProposalRecord | null> {
  const { data, error } = await params.supabase
    .from('ai_action_proposals')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      conversation_id: params.conversationId,
      message_id: params.messageId,
      execution_id: params.executionId,
      proposed_by_user_id: params.userId,
      tool_name: params.toolName,
      title: params.title.slice(0, 200),
      summary: params.summary.slice(0, 600),
      arguments_json: params.arguments as unknown as Json,
      sensitivity: params.sensitivity,
      requires_approval: params.requiresApproval,
      required_permission: params.requiredPermission,
      state: params.state,
    })
    .select('*')
    .maybeSingle();

  if (error || !data) return null;
  return mapActionProposalRow(data);
}

export async function getOrgUsageSummaryToday(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
}): Promise<{
  migrationPending: boolean;
  requestsToday: number;
  tokensToday: number;
  estimatedCostUsdToday: number;
}> {
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);

  const { data, error } = await params.supabase
    .from('ai_usage_logs')
    .select('total_tokens, estimated_cost_usd')
    .eq('organization_id', params.organizationId)
    .gte('recorded_at', startOfDay.toISOString())
    .limit(500);

  if (isAiMigrationMissingError(error)) {
    return {
      migrationPending: true,
      requestsToday: 0,
      tokensToday: 0,
      estimatedCostUsdToday: 0,
    };
  }
  if (error) {
    return {
      migrationPending: false,
      requestsToday: 0,
      tokensToday: 0,
      estimatedCostUsdToday: 0,
    };
  }

  let tokensToday = 0;
  let estimatedCostUsdToday = 0;
  for (const row of data ?? []) {
    tokensToday += row.total_tokens;
    estimatedCostUsdToday += Number(row.estimated_cost_usd);
  }

  return {
    migrationPending: false,
    requestsToday: (data ?? []).length,
    tokensToday,
    estimatedCostUsdToday: Number(estimatedCostUsdToday.toFixed(6)),
  };
}
