/**
 * Provider-Agnostic AI Provider Interface.
 * All concrete AI providers (Google Gemini, future providers, and test doubles)
 * implement this contract so Slate AI Core stays decoupled from any single vendor SDK.
 */

import type {
  AiEmbedRequest,
  AiEmbedResponse,
  AiGenerateRequest,
  AiGenerateResponse,
  AiProviderId,
  AiStreamChunk,
} from '../types';

export interface AiProviderHealth {
  provider: AiProviderId;
  displayName: string;
  configured: boolean;
  supportsStreaming: boolean;
  supportsStructuredOutput: boolean;
  supportsMultimodal: boolean;
}

export interface AiProvider {
  readonly id: AiProviderId;
  readonly displayName: string;
  readonly supportsStreaming: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly supportsMultimodal: boolean;

  isConfigured(): boolean;
  getHealth(): AiProviderHealth;
  generate(request: AiGenerateRequest): Promise<AiGenerateResponse>;
  generateStream(request: AiGenerateRequest): AsyncIterable<AiStreamChunk>;
  embed?(request: AiEmbedRequest): Promise<AiEmbedResponse>;
}
