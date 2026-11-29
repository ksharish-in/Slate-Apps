/**
 * Pure TypeScript types for the Shared Slate AI Agents Framework.
 * Safe for `import type` in browser components.
 */

export type AgentRoleType =
  | 'research'
  | 'knowledge'
  | 'operations'
  | 'finance'
  | 'verification'
  | 'reporting'
  | 'monitoring';

export type AgentModuleScope = 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify';

export type AgentThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface AgentModelConfig {
  provider: 'gemini';
  modelId: string;
  thinkingLevel: AgentThinkingLevel;
  maxOutputTokensHint: number;
}

export interface AgentKnowledgePermissions {
  allowedModules: AgentModuleScope[];
  canReadVault: boolean;
  canSearchVault: boolean;
  allowedVaultSpaceIds: string[] | null;
}

export interface AgentExecutionLimits {
  maxStepsPerRun: number;
  maxToolCallsPerRun: number;
  maxTokensPerRun: number;
  maxRunsPerHour: number;
  timeoutMs: number;
}

export interface AgentApprovalPolicy {
  requireApprovalForSensitiveTools: boolean;
  requireApprovalForAllWrites: boolean;
  autoApproveReadOnly: boolean;
  requiredApproverPermission: 'verify.decide' | 'flow.manage' | 'org.manage';
}

export interface AgentRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  key: string;
  name: string;
  roleType: AgentRoleType;
  module: AgentModuleScope;
  objective: string;
  modelConfig: AgentModelConfig;
  allowedTools: string[];
  knowledgePermissions: AgentKnowledgePermissions;
  executionLimits: AgentExecutionLimits;
  approvalPolicy: AgentApprovalPolicy;
  isEnabled: boolean;
  isSystemDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AgentRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'limit_exceeded';

export interface AgentRunOutput {
  summary: string;
  findings: string[];
  recommendedActions: Array<{
    toolName: string;
    title: string;
    summary: string;
    requiresApproval: boolean;
    status: 'executed' | 'pending_approval' | 'denied' | 'failed';
  }>;
  citations: string[];
}

export interface AgentRunRecord {
  id: string;
  agentId: string;
  agentName?: string;
  agentKey?: string;
  organizationId: string;
  workspaceId: string;
  triggeredByUserId: string | null;
  triggeredByName: string;
  flowRunId: string | null;
  goal: string;
  status: AgentRunStatus;
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  stepsUsed: number;
  toolCallsUsed: number;
  output: AgentRunOutput | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface AgentToolCallRecord {
  id: string;
  agentRunId: string;
  agentId: string;
  toolName: string;
  authorizationStatus: 'authorized' | 'denied' | 'pending_approval';
  executionStatus: 'skipped' | 'pending_approval' | 'completed' | 'failed';
  arguments: Record<string, unknown>;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  durationMs: number;
  createdAt: string;
}

export interface AgentToolCatalogItem {
  name: string;
  displayName: string;
  description: string;
  module: AgentModuleScope;
  kind: 'read' | 'write';
  sensitivity: 'standard' | 'sensitive';
  requiresApproval: boolean;
  requiredPermission: string;
  argumentsHint: string;
}

export interface AgentsWorkspacePayload {
  agents: AgentRecord[];
  recentRuns: AgentRunRecord[];
  toolCatalog: AgentToolCatalogItem[];
  availableModels: Array<{
    id: string;
    displayName: string;
    tier: string;
    description: string;
  }>;
  migrationPending?: boolean;
}
