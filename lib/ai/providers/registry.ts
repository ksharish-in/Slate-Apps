/**
 * Centralized AI Provider Registry.
 * Decouples Slate AI Core from concrete vendor SDKs and allows registering
 * additional providers or deterministic test providers for isolated testing.
 */

import { AiCoreError } from '../errors';
import { defaultModelRegistry, type ModelRegistry } from '../models';
import type { AiProviderId } from '../types';
import type { AiProvider, AiProviderHealth } from './base';
import { GeminiAiProvider } from './gemini';

export class ProviderRegistry {
  private readonly providers = new Map<AiProviderId, AiProvider>();
  private readonly modelRegistry: ModelRegistry;

  constructor(modelRegistry: ModelRegistry = defaultModelRegistry) {
    this.modelRegistry = modelRegistry;
  }

  register(provider: AiProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(providerId: AiProviderId): AiProvider {
    const provider = this.providers.get(providerId);
    if (!provider) {
      throw new AiCoreError({
        code: 'INVALID_PROVIDER',
        message: `AI provider "${providerId}" is not registered.`,
      });
    }
    return provider;
  }

  resolveForModel(modelId: string): { provider: AiProvider; modelId: string } {
    const spec = this.modelRegistry.get(modelId);
    const provider = this.get(spec.provider);
    return { provider, modelId: spec.id };
  }

  isConfiguredForModel(modelId: string): boolean {
    try {
      const { provider } = this.resolveForModel(modelId);
      return provider.isConfigured();
    } catch {
      return false;
    }
  }

  listHealth(): AiProviderHealth[] {
    return Array.from(this.providers.values()).map((p) => p.getHealth());
  }
}

export function createDefaultProviderRegistry(
  modelRegistry: ModelRegistry = defaultModelRegistry,
): ProviderRegistry {
  const registry = new ProviderRegistry(modelRegistry);
  registry.register(new GeminiAiProvider(modelRegistry));
  return registry;
}

export const defaultProviderRegistry = createDefaultProviderRegistry();
