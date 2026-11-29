/**
 * Centralized Slate AI Core Orchestration Facade.
 *
 * Unifies:
 * - Provider Registry
 * - Model Registry
 * - Prompt Management
 * - Safety & Prompt Injection Defense
 * - Structured Output Validation
 * - Tool Registry
 * - Action Proposal State Machine
 * - Agent Orchestrator
 * - Rate Limiter
 *
 * Fully decoupled from Express HTTP and React UI so it can be unit-tested independently
 * with any AiProvider implementation.
 */

import { determineInitialActionState } from './actions';
import { SlateAgentOrchestrator } from './agent';
import { defaultModelRegistry, type ModelRegistry } from './models';
import { buildAskSlateSystemPrompt, buildContextualSuggestions } from './prompts';
import { defaultProviderRegistry, type ProviderRegistry } from './providers/registry';
import { defaultAiRateLimiter, type AiRateLimiter } from './rate-limit';
import { scanUserPrompt, validateAndSanitizeAttachments } from './safety';
import {
  parseStreamedStructuredOutput,
  StreamProseExtractor,
  validateStructuredResponse,
} from './structured-output';
import { AiCoreError } from './errors';
import { defaultToolRegistry, type ToolRegistry } from './tools';
import type {
  ActionProposalState,
  ActionSensitivity,
  AiAttachmentInput,
  AiConversationMessage,
  AiEmbedResponse,
  AiTokenUsage,
  RetrievedContextItem,
  StoredAttachmentMeta,
  StructuredAiResponse,
  TenantCapabilitiesSnapshot,
} from './types';

export interface ValidatedActionProposalDraft {
  toolName: string;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
  sensitivity: ActionSensitivity;
  requiresApproval: boolean;
  requiredPermission: string;
  initialState: ActionProposalState;
}

export interface AskSlateRunParams {
  userId: string;
  snapshot: TenantCapabilitiesSnapshot;
  retrievedContext: ReadonlyArray<RetrievedContextItem>;
  history: ReadonlyArray<AiConversationMessage>;
  userMessage: string;
  attachments?: ReadonlyArray<AiAttachmentInput>;
  modelId?: string;
  orgTokensUsedToday?: number;
  stream?: boolean;
  onDelta?: (textDelta: string) => void;
}

export interface AskSlateRunResult {
  provider: string;
  modelId: string;
  templateId: string;
  structured: StructuredAiResponse;
  actionProposals: ValidatedActionProposalDraft[];
  storedAttachments: StoredAttachmentMeta[];
  usage: AiTokenUsage;
  latencyMs: number;
  safetyFlags: string[];
}

export class SlateAiCore {
  public readonly providers: ProviderRegistry;
  public readonly models: ModelRegistry;
  public readonly tools: ToolRegistry;
  public readonly rateLimiter: AiRateLimiter;
  public readonly agentOrchestrator: SlateAgentOrchestrator;

  constructor(deps?: {
    providers?: ProviderRegistry;
    models?: ModelRegistry;
    tools?: ToolRegistry;
    rateLimiter?: AiRateLimiter;
  }) {
    this.models = deps?.models ?? defaultModelRegistry;
    this.providers = deps?.providers ?? defaultProviderRegistry;
    this.tools = deps?.tools ?? defaultToolRegistry;
    this.rateLimiter = deps?.rateLimiter ?? defaultAiRateLimiter;
    this.agentOrchestrator = new SlateAgentOrchestrator({
      providers: this.providers,
      tools: this.tools,
    });
  }

  public getContextualSuggestions(snapshot: TenantCapabilitiesSnapshot): string[] {
    return buildContextualSuggestions(snapshot);
  }

  private validateProposedActions(
    structured: StructuredAiResponse,
    permissions: ReadonlyArray<string>,
  ): ValidatedActionProposalDraft[] {
    const proposals: ValidatedActionProposalDraft[] = [];

    for (const draft of structured.proposedActions) {
      if (!this.tools.has(draft.toolName)) continue;
      const tool = this.tools.get(draft.toolName);
      if (!permissions.includes(tool.requiredPermission)) continue;

      try {
        const validatedArgs = this.tools.validateArguments(draft.toolName, draft.arguments);
        proposals.push({
          toolName: tool.name,
          title: draft.title,
          summary: draft.summary,
          arguments: validatedArgs,
          sensitivity: tool.sensitivity,
          requiresApproval: tool.requiresApproval,
          requiredPermission: tool.requiredPermission,
          initialState: determineInitialActionState({
            sensitivity: tool.sensitivity,
            requiresApproval: tool.requiresApproval,
          }),
        });
      } catch {
        // Ignore invalidly parameterized model drafts rather than failing the user's answer
      }
    }

    return proposals;
  }

  public async runAskSlate(params: AskSlateRunParams): Promise<AskSlateRunResult> {
    const startedAt = Date.now();

    // 1. Enforce sensible per-user, per-org, and daily token rate limits
    this.rateLimiter.checkAndConsume({
      userId: params.userId,
      organizationId: params.snapshot.organizationId,
      orgTokensUsedToday: params.orgTokensUsedToday,
    });

    // 2. Scan user prompt and validate/sanitize attachments
    const promptScan = scanUserPrompt(params.userMessage);
    const {
      sanitized: sanitizedAttachments,
      storedMeta: storedAttachments,
      safetyFlags: attachmentFlags,
    } = validateAndSanitizeAttachments(params.attachments);

    // 3. Resolve approved model + provider
    const resolvedModelId = params.modelId ?? this.models.getDefaultChatModel().id;
    const { provider } = this.providers.resolveForModel(resolvedModelId);

    // 4. Build grounded system prompt with authorized tools only
    const authorizedTools = this.tools.listAuthorizedSummaries(params.snapshot.permissions);
    const allowedToolNames = new Set(authorizedTools.map((t) => t.name));
    const useStream = Boolean(params.stream && provider.supportsStreaming);

    const { templateId, systemInstruction, contextSafetyFlags } = buildAskSlateSystemPrompt({
      mode: useStream ? 'stream' : 'json',
      snapshot: params.snapshot,
      retrievedContext: params.retrievedContext,
      availableTools: authorizedTools,
      userPromptFlags: promptScan.flags,
    });

    const safetyFlags = Array.from(
      new Set([...promptScan.flags, ...attachmentFlags, ...contextSafetyFlags]),
    );

    const messages: AiConversationMessage[] = [
      ...params.history.slice(-12),
      {
        role: 'user',
        content: promptScan.sanitizedText,
        attachments: sanitizedAttachments,
      },
    ];

    // 5. Execute via centralized provider abstraction (streaming or strict JSON)
    let structured: StructuredAiResponse;
    let usage: AiTokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };

    if (useStream) {
      const extractor = new StreamProseExtractor();
      for await (const chunk of provider.generateStream({
        modelId: resolvedModelId,
        systemInstruction,
        messages,
        responseFormat: 'text',
      })) {
        if (chunk.textDelta) {
          const visibleDelta = extractor.push(chunk.textDelta);
          if (visibleDelta && params.onDelta) {
            params.onDelta(visibleDelta);
          }
        }
        if (chunk.usage) {
          usage = chunk.usage;
        }
      }
      const { remainingVisible, fullRaw } = extractor.flush();
      if (remainingVisible && params.onDelta) {
        params.onDelta(remainingVisible);
      }
      structured = parseStreamedStructuredOutput(
        fullRaw,
        params.retrievedContext,
        allowedToolNames,
      );
    } else {
      const generated = await provider.generate({
        modelId: resolvedModelId,
        systemInstruction,
        messages,
        responseFormat: 'json',
      });
      usage = generated.usage;
      structured = validateStructuredResponse(
        generated.text,
        params.retrievedContext,
        allowedToolNames,
      );
      if (params.onDelta) {
        params.onDelta(structured.answer);
      }
    }

    const actionProposals = this.validateProposedActions(
      structured,
      params.snapshot.permissions,
    );

    return {
      provider: provider.id,
      modelId: resolvedModelId,
      templateId,
      structured,
      actionProposals,
      storedAttachments,
      usage,
      latencyMs: Math.max(0, Date.now() - startedAt),
      safetyFlags,
    };
  }

  /**
   * Generates semantic vector embeddings via the centralized ProviderRegistry
   * (defaults to `gemini-embedding-2` at 768 dimensions for pgvector indexing).
   */
  public async embedTexts(params: {
    texts: ReadonlyArray<string>;
    modelId?: string;
    outputDimensionality?: number;
  }): Promise<AiEmbedResponse> {
    const modelId = params.modelId ?? 'gemini-embedding-2';
    const { provider } = this.providers.resolveForModel(modelId);
    if (!provider.embed) {
      throw new AiCoreError({
        code: 'PROVIDER_UNAVAILABLE',
        message: `Provider "${provider.id}" does not implement vector embeddings.`,
      });
    }
    return provider.embed({
      modelId,
      texts: params.texts,
      outputDimensionality: params.outputDimensionality ?? 768,
    });
  }

  /**
   * Runs a governed, rate-limited, structured-JSON task (used by Slate Vault summaries,
   * Q&A, document comparisons, and Slate Verify structured field extraction).
   */
  public async runStructuredTask<T>(params: {
    userId: string;
    organizationId: string;
    systemInstruction: string;
    userPrompt: string;
    modelId?: string;
    orgTokensUsedToday?: number;
    parse: (jsonObject: unknown) => T;
  }): Promise<{
    provider: string;
    modelId: string;
    data: T;
    usage: AiTokenUsage;
    latencyMs: number;
  }> {
    const startedAt = Date.now();
    this.rateLimiter.checkAndConsume({
      userId: params.userId,
      organizationId: params.organizationId,
      orgTokensUsedToday: params.orgTokensUsedToday,
    });

    const resolvedModelId = params.modelId ?? this.models.getDefaultChatModel().id;
    const { provider } = this.providers.resolveForModel(resolvedModelId);
    const response = await provider.generate({
      modelId: resolvedModelId,
      systemInstruction: params.systemInstruction,
      messages: [{ role: 'user', content: params.userPrompt }],
      responseFormat: 'json',
      jsonSchemaMode: 'freeform_json',
    });

    const cleaned = response.text
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(cleaned);
    } catch (err) {
      throw new AiCoreError({
        code: 'STRUCTURED_OUTPUT_INVALID',
        message: 'AI returned malformed JSON for structured task.',
        publicMessage: 'The AI model returned an invalid structured response. Please retry.',
        cause: err,
      });
    }

    const data = params.parse(parsedJson);
    return {
      provider: response.provider,
      modelId: response.modelId,
      data,
      usage: response.usage,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }
}

export const slateAiCore = new SlateAiCore();
