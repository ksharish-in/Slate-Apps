/**
 * Centralized Slate AI Model Registry.
 * Maintains approved active models, rejects deprecated legacy models,
 * and computes token cost metadata for usage tracking.
 */

import { AiCoreError } from './errors';
import type { AiModelSpec, AiProviderId, AiTaskCapability } from './types';

const DEPRECATED_MODEL_PATTERNS = [
  /^gemini-1\.0/i,
  /^gemini-1\.5/i,
  /^gemini-2\.0/i,
  /^gemini-pro$/i,
];

const INITIAL_MODELS: ReadonlyArray<AiModelSpec> = [
  {
    id: 'gemini-4-hydrogen',
    provider: 'gemini',
    displayName: 'Gemini 4 Hydrogen',
    description:
      'Default balanced model for grounded workspace analysis, structured responses, and multimodal document review.',
    tier: 'balanced',
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 8_192,
    capabilities: ['chat', 'streaming', 'structured_json', 'multimodal'],
    pricingPerMillionTokensUsd: {
      input: 0.30,
      output: 1.20,
    },
    defaultForChat: true,
  },
  {
    id: 'gemini-3.1-flash-lite',
    provider: 'gemini',
    displayName: 'Gemini 3.1 Flash Lite',
    description:
      'Low-latency, cost-efficient model for quick lookups, summarization, and high-throughput workspace triage.',
    tier: 'fast',
    contextWindowTokens: 1_000_000,
    maxOutputTokens: 8_192,
    capabilities: ['chat', 'streaming', 'structured_json', 'multimodal'],
    pricingPerMillionTokensUsd: {
      input: 0.10,
      output: 0.40,
    },
  },
  {
    id: 'gemini-embedding-2',
    provider: 'gemini',
    displayName: 'Gemini Embedding 2',
    description: 'Semantic vector embedding model for Slate Vault retrieval indexing.',
    tier: 'embedding',
    contextWindowTokens: 8_192,
    maxOutputTokens: 0,
    capabilities: ['embeddings'],
    pricingPerMillionTokensUsd: {
      input: 0.02,
      output: 0,
    },
  },
];

export class ModelRegistry {
  private readonly models = new Map<string, AiModelSpec>();

  constructor(initialModels: ReadonlyArray<AiModelSpec> = INITIAL_MODELS) {
    for (const model of initialModels) {
      this.register(model);
    }
  }

  register(spec: AiModelSpec): void {
    if (DEPRECATED_MODEL_PATTERNS.some((re) => re.test(spec.id))) {
      throw new AiCoreError({
        code: 'INVALID_MODEL',
        message: `Model "${spec.id}" is deprecated and prohibited by the Slate AI Model Registry.`,
      });
    }
    this.models.set(spec.id, spec);
  }

  get(modelId: string): AiModelSpec {
    if (DEPRECATED_MODEL_PATTERNS.some((re) => re.test(modelId))) {
      throw new AiCoreError({
        code: 'INVALID_MODEL',
        message: `Model "${modelId}" is deprecated and unsupported.`,
        publicMessage: `Model "${modelId}" is deprecated. Select an active model from the registry.`,
      });
    }
    const spec = this.models.get(modelId);
    if (!spec) {
      throw new AiCoreError({
        code: 'INVALID_MODEL',
        message: `Unknown AI model "${modelId}".`,
        publicMessage: `Model "${modelId}" is not registered in Slate AI.`,
      });
    }
    return spec;
  }

  getDefaultChatModel(): AiModelSpec {
    for (const spec of this.models.values()) {
      if (spec.defaultForChat) return spec;
    }
    const firstChat = Array.from(this.models.values()).find((m) =>
      m.capabilities.includes('chat'),
    );
    if (!firstChat) {
      throw new AiCoreError({
        code: 'INVALID_MODEL',
        message: 'No chat-capable model is registered.',
      });
    }
    return firstChat;
  }

  list(filter?: { provider?: AiProviderId; capability?: AiTaskCapability }): AiModelSpec[] {
    return Array.from(this.models.values()).filter((spec) => {
      if (filter?.provider && spec.provider !== filter.provider) return false;
      if (filter?.capability && !spec.capabilities.includes(filter.capability)) return false;
      return true;
    });
  }

  estimateCostUsd(modelId: string, inputTokens: number, outputTokens: number): number {
    const spec = this.models.get(modelId);
    if (!spec) return 0;
    const inputCost = (Math.max(0, inputTokens) / 1_000_000) * spec.pricingPerMillionTokensUsd.input;
    const outputCost =
      (Math.max(0, outputTokens) / 1_000_000) * spec.pricingPerMillionTokensUsd.output;
    return Number((inputCost + outputCost).toFixed(6));
  }
}

export const defaultModelRegistry = new ModelRegistry();
