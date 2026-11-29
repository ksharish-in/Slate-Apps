/**
 * Agent Orchestration Interfaces & Governed Runner for Slate AI Core.
 *
 * Provides the shared contract for autonomous and semi-autonomous agents across
 * Slate Vault, Scout, Signal, Pulse, Flow, and Verify. All agent actions still pass
 * through the ToolRegistry and ActionProposal approval boundary.
 */

import { determineInitialActionState } from './actions';
import { buildAskSlateSystemPrompt } from './prompts';
import type { ProviderRegistry } from './providers/registry';
import { scanUserPrompt } from './safety';
import { validateStructuredResponse } from './structured-output';
import type { ToolRegistry } from './tools';
import type {
  ActionProposalState,
  AiTokenUsage,
  RetrievedContextItem,
  StructuredAiResponse,
  TenantCapabilitiesSnapshot,
} from './types';

export interface AgentDefinition {
  id: string;
  name: string;
  module: 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify';
  description: string;
  defaultModelId: string;
  allowedTools: ReadonlyArray<string>;
}

export interface AgentRunInput {
  agent: AgentDefinition;
  goal: string;
  snapshot: TenantCapabilitiesSnapshot;
  retrievedContext: ReadonlyArray<RetrievedContextItem>;
  modelIdOverride?: string;
}

export interface AgentProposedActionOutput {
  toolName: string;
  title: string;
  summary: string;
  arguments: Record<string, unknown>;
  initialState: ActionProposalState;
  requiresApproval: boolean;
  requiredPermission: string;
}

export interface AgentRunResult {
  agentId: string;
  provider: string;
  modelId: string;
  templateId: string;
  structured: StructuredAiResponse;
  actionProposals: AgentProposedActionOutput[];
  usage: AiTokenUsage;
  latencyMs: number;
  safetyFlags: string[];
}

export interface AgentOrchestrator {
  runSingleTurn(input: AgentRunInput): Promise<AgentRunResult>;
}

export class SlateAgentOrchestrator implements AgentOrchestrator {
  private readonly providers: ProviderRegistry;
  private readonly tools: ToolRegistry;

  constructor(params: { providers: ProviderRegistry; tools: ToolRegistry }) {
    this.providers = params.providers;
    this.tools = params.tools;
  }

  public async runSingleTurn(input: AgentRunInput): Promise<AgentRunResult> {
    const startedAt = Date.now();
    const goalScan = scanUserPrompt(input.goal);
    const modelId = input.modelIdOverride ?? input.agent.defaultModelId;
    const { provider } = this.providers.resolveForModel(modelId);

    const authorizedTools = this.tools
      .listAuthorizedSummaries(input.snapshot.permissions)
      .filter((t) => input.agent.allowedTools.includes(t.name));
    const allowedToolNames = new Set(authorizedTools.map((t) => t.name));

    const { templateId, systemInstruction, contextSafetyFlags } = buildAskSlateSystemPrompt({
      mode: 'json',
      snapshot: input.snapshot,
      retrievedContext: input.retrievedContext,
      availableTools: authorizedTools,
      userPromptFlags: goalScan.flags,
    });

    const response = await provider.generate({
      modelId,
      systemInstruction: `Agent: ${input.agent.name} (${input.agent.module})\n${systemInstruction}`,
      messages: [{ role: 'user', content: goalScan.sanitizedText }],
      responseFormat: 'json',
    });

    const structured = validateStructuredResponse(
      response.text,
      input.retrievedContext,
      allowedToolNames,
    );

    const actionProposals: AgentProposedActionOutput[] = [];
    for (const draft of structured.proposedActions) {
      if (!this.tools.has(draft.toolName)) continue;
      const toolDef = this.tools.get(draft.toolName);
      try {
        const validatedArgs = this.tools.validateArguments(draft.toolName, draft.arguments);
        actionProposals.push({
          toolName: toolDef.name,
          title: draft.title,
          summary: draft.summary,
          arguments: validatedArgs,
          initialState: determineInitialActionState({
            sensitivity: toolDef.sensitivity,
            requiresApproval: toolDef.requiresApproval,
          }),
          requiresApproval: toolDef.requiresApproval,
          requiredPermission: toolDef.requiredPermission,
        });
      } catch {
        // Drop malformed model action arguments safely rather than crashing the whole response
      }
    }

    return {
      agentId: input.agent.id,
      provider: response.provider,
      modelId: response.modelId,
      templateId,
      structured,
      actionProposals,
      usage: response.usage,
      latencyMs: Math.max(0, Date.now() - startedAt),
      safetyFlags: Array.from(new Set([...goalScan.flags, ...contextSafetyFlags])),
    };
  }
}
