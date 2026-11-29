/**
 * Pure TypeScript types for Slate Flow — Structured Workflows, Versions,
 * Async Step Execution, Retries, Idempotency & Human Approval Gates.
 * Safe for `import type` in browser components.
 */

export type FlowNodeType = 'trigger' | 'action' | 'condition' | 'approval';

export type FlowTriggerKind = 'manual_trigger' | 'document_uploaded_trigger';

export type FlowActionKind =
  | 'vault_ingest_check'
  | 'verify_invoice_vs_po'
  | 'run_ai_agent'
  | 'execute_authorized_tool'
  | 'process_approved_document'
  | 'create_workspace_task'
  | 'escalate_rejected_document';

export type FlowConditionOperator =
  | 'equals'
  | 'not_equals'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'contains'
  | 'exists'
  | 'is_true'
  | 'is_false';

export type FlowEdgeConditionHandle = 'default' | 'true' | 'false' | 'approved' | 'rejected';

export interface FlowNodePosition {
  x: number;
  y: number;
}

export interface FlowTriggerConfig {
  triggerKind: FlowTriggerKind;
  description?: string;
}

export interface FlowActionConfig {
  actionKind: FlowActionKind;
  agentKey?: string;
  agentGoalTemplate?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  taskTitleTemplate?: string;
  taskPriority?: 'high' | 'medium' | 'low';
  disposition?: 'approved_for_payment' | 'processed_and_archived' | 'escalated_rejected';
  requiresPriorApproval?: boolean;
  maxAttempts?: number;
  retryDelayMs?: number;
}

export interface FlowConditionConfig {
  fieldPath: string;
  operator: FlowConditionOperator;
  expectedValue?: string | number | boolean | null;
}

export interface FlowApprovalConfig {
  title: string;
  summaryTemplate: string;
  requiredPermission: 'verify.decide' | 'flow.manage' | 'org.manage';
}

export interface FlowNode {
  id: string;
  type: FlowNodeType;
  label: string;
  description?: string;
  position: FlowNodePosition;
  config: FlowTriggerConfig | FlowActionConfig | FlowConditionConfig | FlowApprovalConfig;
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  conditionHandle: FlowEdgeConditionHandle;
  label?: string;
}

export interface FlowGraphDefinition {
  schemaVersion: 1;
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface FlowGraphValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  nodeCount: number;
  edgeCount: number;
  triggerNodeId: string | null;
  hasApprovalGate: boolean;
}

export type FlowCategory =
  | 'document_processing'
  | 'verification'
  | 'operations'
  | 'finance'
  | 'monitoring'
  | 'reporting';

export interface FlowTemplateDefinition {
  key: string;
  name: string;
  description: string;
  category: FlowCategory;
  featured: boolean;
  graph: FlowGraphDefinition;
  samplePayloadHint: Record<string, unknown>;
}

export interface FlowWorkflowRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  key: string;
  name: string;
  description: string;
  category: FlowCategory;
  status: 'draft' | 'published' | 'archived';
  currentDraftVersion: number;
  publishedVersion: number | null;
  publishedVersionId: string | null;
  templateKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FlowWorkflowVersionRecord {
  id: string;
  workflowId: string;
  organizationId: string;
  workspaceId: string;
  versionNumber: number;
  status: 'draft' | 'published' | 'archived';
  graph: FlowGraphDefinition;
  validationSummary: FlowGraphValidationResult;
  changeNote: string | null;
  publishedAt: string | null;
  publishedBy: string | null;
  createdAt: string;
}

export type FlowRunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type FlowRunStepStatus =
  | 'pending'
  | 'running'
  | 'retrying'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface FlowRunRecord {
  id: string;
  workflowId: string;
  workflowName?: string;
  workflowVersionId: string;
  organizationId: string;
  workspaceId: string;
  idempotencyKey: string;
  triggerType: FlowTriggerKind;
  triggerPayload: Record<string, unknown>;
  context: Record<string, unknown>;
  status: FlowRunStatus;
  currentNodeId: string | null;
  pendingApprovalId: string | null;
  attemptCount: number;
  maxRetries: number;
  errorMessage: string | null;
  startedAt: string | null;
  completedAt: string | null;
  triggeredBy: string | null;
  triggeredByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface FlowRunStepRecord {
  id: string;
  runId: string;
  workflowId: string;
  organizationId: string;
  workspaceId: string;
  nodeId: string;
  nodeType: FlowNodeType;
  nodeLabel: string;
  sequenceNumber: number;
  status: FlowRunStepStatus;
  attemptCount: number;
  maxAttempts: number;
  idempotencyToken: string;
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  branchTaken: string | null;
  errorMessage: string | null;
  nextRetryAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FlowApprovalRecord {
  id: string;
  runId: string;
  stepId: string;
  workflowId: string;
  workflowName?: string;
  organizationId: string;
  workspaceId: string;
  nodeId: string;
  title: string;
  summary: string;
  requiredPermission: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedBy: string | null;
  requestedByName: string;
  decidedBy: string | null;
  decidedByName: string | null;
  decisionNote: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FlowWorkflowDetailPayload {
  workflow: FlowWorkflowRecord;
  versions: FlowWorkflowVersionRecord[];
  latestVersion: FlowWorkflowVersionRecord | null;
}

export interface FlowRunDetailPayload {
  run: FlowRunRecord;
  steps: FlowRunStepRecord[];
  approvals: FlowApprovalRecord[];
}

export interface FlowWorkspacePayload {
  workflows: FlowWorkflowRecord[];
  templates: FlowTemplateDefinition[];
  recentRuns: FlowRunRecord[];
  pendingApprovals: FlowApprovalRecord[];
  migrationPending?: boolean;
}
