/**
 * Shared Slate AI Core Type Definitions.
 * Pure types (safe to import with `import type` anywhere; zero SDK or secret imports).
 */

export type AiProviderId = 'gemini' | (string & {});

export type AiTaskCapability =
  | 'chat'
  | 'streaming'
  | 'structured_json'
  | 'multimodal'
  | 'embeddings';

export interface AiModelSpec {
  id: string;
  provider: AiProviderId;
  displayName: string;
  description: string;
  tier: 'balanced' | 'fast' | 'embedding';
  contextWindowTokens: number;
  maxOutputTokens: number;
  capabilities: ReadonlyArray<AiTaskCapability>;
  pricingPerMillionTokensUsd: {
    input: number;
    output: number;
  };
  defaultForChat?: boolean;
}

export interface AiAttachmentInput {
  name: string;
  mimeType: string;
  sizeBytes: number;
  /** UTF-8 text content for text/csv/json/markdown files */
  textContent?: string;
  /** Base64-encoded payload (without data: prefix) for PDF/image multimodal inputs */
  base64Data?: string;
}

export interface StoredAttachmentMeta {
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'text' | 'multimodal';
}

export interface AiConversationMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: AiAttachmentInput[];
}

export interface RetrievedContextItem {
  sourceId: string;
  sourceType:
    | 'briefing'
    | 'metric'
    | 'document'
    | 'discovery'
    | 'alert'
    | 'workflow'
    | 'approval'
    | 'task';
  recordId: string;
  title: string;
  module: string;
  excerpt: string;
  updatedAt: string;
  isDemo: boolean;
}

export interface TenantCapabilitiesSnapshot {
  organizationId: string;
  organizationName: string;
  workspaceId: string;
  workspaceName: string;
  userRoleKey: string;
  userRoleName: string;
  permissions: ReadonlyArray<string>;
  migrationPending: boolean;
  hasDemoData: boolean;
  recordCounts: {
    briefings: number;
    metrics: number;
    documents: number;
    discoveries: number;
    alerts: number;
    workflows: number;
    approvals: number;
    tasks: number;
  };
  configuredIntegrations: ReadonlyArray<string>;
  unconfiguredIntegrations: ReadonlyArray<string>;
}

export interface AiCitation {
  sourceId: string;
  title: string;
  module: string;
  excerpt: string;
  isDemo?: boolean;
}

export type ActionProposalState =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'executing'
  | 'completed'
  | 'failed';

export type ActionSensitivity = 'standard' | 'sensitive';

export interface ProposedActionDraft {
  toolName: string;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
}

export interface StructuredAiResponse {
  answer: string;
  summary: string;
  confidence: 'high' | 'medium' | 'low';
  citations: AiCitation[];
  followUpSuggestions: string[];
  proposedActions: ProposedActionDraft[];
  dataLimitations: string[];
}

export interface AiTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface AiGenerateRequest {
  modelId: string;
  systemInstruction: string;
  messages: AiConversationMessage[];
  responseFormat?: 'text' | 'json';
  /** When responseFormat is 'json', choose built-in 'ask_slate' schema or 'freeform_json' (validated with Zod) */
  jsonSchemaMode?: 'ask_slate' | 'freeform_json';
  /** Optional provider-agnostic JSON schema hint for structured responses */
  jsonSchema?: Record<string, unknown>;
}

export interface AiGenerateResponse {
  provider: AiProviderId;
  modelId: string;
  text: string;
  usage: AiTokenUsage;
  finishReason?: string;
}

export interface AiEmbedRequest {
  modelId: string;
  texts: ReadonlyArray<string>;
  outputDimensionality?: number;
}

export interface AiEmbedResponse {
  provider: AiProviderId;
  modelId: string;
  embeddings: number[][];
  dimensions: number;
  usage: AiTokenUsage;
}

export interface AiStreamChunk {
  textDelta: string;
  done?: boolean;
  usage?: AiTokenUsage;
  finishReason?: string;
}

export interface SafetyScanResult {
  flags: string[];
  hasHighRiskInjection: boolean;
  sanitizedText: string;
}

export interface ActionProposalRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  conversationId: string | null;
  messageId: string | null;
  executionId: string | null;
  proposedByUserId: string;
  toolName: string;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
  sensitivity: ActionSensitivity;
  requiresApproval: boolean;
  requiredPermission: string;
  state: ActionProposalState;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  executedBy: string | null;
  executedAt: string | null;
  executionResult: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiExecutionRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  conversationId: string | null;
  messageId: string | null;
  userId: string;
  provider: string;
  modelId: string;
  promptTemplateId: string;
  status: 'running' | 'completed' | 'failed' | 'rate_limited' | 'blocked';
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  safetyFlags: string[];
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}
