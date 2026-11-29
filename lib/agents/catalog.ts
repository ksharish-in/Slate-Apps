/**
 * Canonical Catalog of the 7 Initial Governed Slate AI Agents.
 *
 * Every agent defines:
 * - Objective
 * - Model configuration (approved Gemini models only)
 * - Authorized tools (narrow least-privilege allowlist)
 * - Knowledge permissions
 * - Execution limits
 * - Approval policy
 */

import type {
  AgentApprovalPolicy,
  AgentExecutionLimits,
  AgentKnowledgePermissions,
  AgentModelConfig,
  AgentModuleScope,
  AgentRoleType,
} from './types';

export interface SystemAgentSeedSpec {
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
}

export const INITIAL_SLATE_AGENTS: ReadonlyArray<SystemAgentSeedSpec> = [
  {
    key: 'research_agent',
    name: 'Research Agent',
    roleType: 'research',
    module: 'scout',
    objective:
      'Synthesize competitive intelligence, market signals, and Slate Scout discoveries with Vault context to produce sourced research memos.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'MEDIUM',
      maxOutputTokensHint: 2048,
    },
    allowedTools: ['list_research_discoveries', 'search_vault_knowledge', 'create_workspace_task'],
    knowledgePermissions: {
      allowedModules: ['scout', 'vault'],
      canReadVault: true,
      canSearchVault: true,
      allowedVaultSpaceIds: null,
    },
    executionLimits: {
      maxStepsPerRun: 4,
      maxToolCallsPerRun: 3,
      maxTokensPerRun: 12_000,
      maxRunsPerHour: 30,
      timeoutMs: 30_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: false,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
  {
    key: 'knowledge_agent',
    name: 'Knowledge Agent',
    roleType: 'knowledge',
    module: 'vault',
    objective:
      'Retrieve, summarize, and cross-reference indexed Slate Vault documents while strictly respecting tenant knowledge space boundaries.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'LOW',
      maxOutputTokensHint: 2048,
    },
    allowedTools: ['search_vault_knowledge', 'create_workspace_task'],
    knowledgePermissions: {
      allowedModules: ['vault'],
      canReadVault: true,
      canSearchVault: true,
      allowedVaultSpaceIds: null,
    },
    executionLimits: {
      maxStepsPerRun: 4,
      maxToolCallsPerRun: 3,
      maxTokensPerRun: 14_000,
      maxRunsPerHour: 40,
      timeoutMs: 30_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: false,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
  {
    key: 'operations_agent',
    name: 'Operations Agent',
    roleType: 'operations',
    module: 'flow',
    objective:
      'Coordinate multi-step operational workflows, surface bottlenecks across tasks and signals, and propose governed operational follow-ups.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'MEDIUM',
      maxOutputTokensHint: 2048,
    },
    allowedTools: [
      'search_vault_knowledge',
      'list_priority_alerts',
      'create_workspace_task',
      'create_approval_request',
      'record_processed_document',
    ],
    knowledgePermissions: {
      allowedModules: ['flow', 'vault', 'signal', 'verify', 'core'],
      canReadVault: true,
      canSearchVault: true,
      allowedVaultSpaceIds: null,
    },
    executionLimits: {
      maxStepsPerRun: 5,
      maxToolCallsPerRun: 4,
      maxTokensPerRun: 12_000,
      maxRunsPerHour: 30,
      timeoutMs: 30_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: true,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
  {
    key: 'finance_agent',
    name: 'Finance Agent',
    roleType: 'finance',
    module: 'verify',
    objective:
      'Analyze vendor invoices, purchase orders, financial variance findings, and KPI trends. Never executes payment or ledger actions without human sign-off.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'HIGH',
      maxOutputTokensHint: 2048,
    },
    allowedTools: [
      'inspect_verify_jobs',
      'summarize_workspace_metrics',
      'search_vault_knowledge',
      'create_approval_request',
      'record_processed_document',
    ],
    knowledgePermissions: {
      allowedModules: ['verify', 'vault', 'pulse', 'flow'],
      canReadVault: true,
      canSearchVault: true,
      allowedVaultSpaceIds: null,
    },
    executionLimits: {
      maxStepsPerRun: 4,
      maxToolCallsPerRun: 3,
      maxTokensPerRun: 12_000,
      maxRunsPerHour: 25,
      timeoutMs: 35_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: true,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
  {
    key: 'verification_agent',
    name: 'Verification Agent',
    roleType: 'verification',
    module: 'verify',
    objective:
      'Audit document verification jobs, explain discrepancies between invoices and purchase orders, and route low-confidence items to human reviewers.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'MEDIUM',
      maxOutputTokensHint: 2048,
    },
    allowedTools: ['inspect_verify_jobs', 'search_vault_knowledge', 'create_approval_request'],
    knowledgePermissions: {
      allowedModules: ['verify', 'vault'],
      canReadVault: true,
      canSearchVault: true,
      allowedVaultSpaceIds: null,
    },
    executionLimits: {
      maxStepsPerRun: 4,
      maxToolCallsPerRun: 3,
      maxTokensPerRun: 12_000,
      maxRunsPerHour: 35,
      timeoutMs: 30_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: true,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
  {
    key: 'reporting_agent',
    name: 'Reporting Agent',
    roleType: 'reporting',
    module: 'pulse',
    objective:
      'Compile executive KPI digests and cross-module operational summaries for Slate Pulse. Publishing briefings requires explicit human approval.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      thinkingLevel: 'LOW',
      maxOutputTokensHint: 2048,
    },
    allowedTools: [
      'summarize_workspace_metrics',
      'inspect_verify_jobs',
      'list_priority_alerts',
      'publish_briefing_note',
    ],
    knowledgePermissions: {
      allowedModules: ['pulse', 'verify', 'signal'],
      canReadVault: false,
      canSearchVault: false,
      allowedVaultSpaceIds: [],
    },
    executionLimits: {
      maxStepsPerRun: 4,
      maxToolCallsPerRun: 4,
      maxTokensPerRun: 10_000,
      maxRunsPerHour: 20,
      timeoutMs: 30_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: true,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
  {
    key: 'monitoring_agent',
    name: 'Monitoring Agent',
    roleType: 'monitoring',
    module: 'signal',
    objective:
      'Monitor Slate Signal priority alerts, assess operational risk severity, and recommend governed alert triage decisions.',
    modelConfig: {
      provider: 'gemini',
      modelId: 'gemini-3.1-flash-lite',
      thinkingLevel: 'LOW',
      maxOutputTokensHint: 1536,
    },
    allowedTools: ['list_priority_alerts', 'triage_priority_alert', 'create_workspace_task'],
    knowledgePermissions: {
      allowedModules: ['signal', 'core'],
      canReadVault: false,
      canSearchVault: false,
      allowedVaultSpaceIds: [],
    },
    executionLimits: {
      maxStepsPerRun: 3,
      maxToolCallsPerRun: 3,
      maxTokensPerRun: 8_000,
      maxRunsPerHour: 40,
      timeoutMs: 25_000,
    },
    approvalPolicy: {
      requireApprovalForSensitiveTools: true,
      requireApprovalForAllWrites: false,
      autoApproveReadOnly: true,
      requiredApproverPermission: 'verify.decide',
    },
  },
];
