/**
 * Centralized AI Core error taxonomy, safe public error mapping, and retry helper.
 * Never exposes provider API keys or raw internal stack traces to callers.
 */

export type AiErrorCode =
  | 'AI_NOT_CONFIGURED'
  | 'INVALID_PROVIDER'
  | 'INVALID_MODEL'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_AUTH_ERROR'
  | 'STRUCTURED_OUTPUT_INVALID'
  | 'PROMPT_INJECTION_BLOCKED'
  | 'ACTION_FORBIDDEN'
  | 'INVALID_STATE_TRANSITION'
  | 'TOOL_NOT_FOUND'
  | 'TOOL_EXECUTION_FAILED'
  | 'VALIDATION_ERROR'
  | 'MIGRATION_PENDING';

const ERROR_HTTP_STATUS: Record<AiErrorCode, number> = {
  AI_NOT_CONFIGURED: 503,
  INVALID_PROVIDER: 400,
  INVALID_MODEL: 400,
  RATE_LIMITED: 429,
  QUOTA_EXCEEDED: 429,
  PROVIDER_UNAVAILABLE: 502,
  PROVIDER_AUTH_ERROR: 502,
  STRUCTURED_OUTPUT_INVALID: 502,
  PROMPT_INJECTION_BLOCKED: 400,
  ACTION_FORBIDDEN: 403,
  INVALID_STATE_TRANSITION: 409,
  TOOL_NOT_FOUND: 404,
  TOOL_EXECUTION_FAILED: 500,
  VALIDATION_ERROR: 400,
  MIGRATION_PENDING: 503,
};

export class AiCoreError extends Error {
  public readonly code: AiErrorCode;
  public readonly status: number;
  public readonly publicMessage: string;
  public readonly retryable: boolean;
  public readonly retryAfterSeconds?: number;

  constructor(params: {
    code: AiErrorCode;
    message: string;
    publicMessage?: string;
    retryable?: boolean;
    retryAfterSeconds?: number;
    cause?: unknown;
  }) {
    super(params.message);
    this.name = 'AiCoreError';
    this.code = params.code;
    this.status = ERROR_HTTP_STATUS[params.code];
    this.publicMessage = params.publicMessage ?? params.message;
    this.retryable = Boolean(params.retryable);
    this.retryAfterSeconds = params.retryAfterSeconds;
    if (params.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = params.cause;
    }
  }
}

export function normalizeProviderError(err: unknown, providerName = 'AI provider'): AiCoreError {
  if (err instanceof AiCoreError) {
    return err;
  }

  const rawMsg = err instanceof Error ? err.message : String(err ?? 'Unknown provider error');
  const lower = rawMsg.toLowerCase();
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : undefined;

  if (
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('api key not valid')
  ) {
    return new AiCoreError({
      code: 'PROVIDER_AUTH_ERROR',
      message: `${providerName} authentication failed.`,
      publicMessage:
        'The configured AI provider key was rejected. Check GEMINI_API_KEY in your server Secrets panel.',
      retryable: false,
      cause: err,
    });
  }

  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit')
  ) {
    return new AiCoreError({
      code: 'QUOTA_EXCEEDED',
      message: `${providerName} quota or rate limit reached.`,
      publicMessage:
        'The AI provider rate limit or quota was reached. Wait briefly and retry, or check your billing quota in Settings > Secrets.',
      retryable: true,
      retryAfterSeconds: 15,
      cause: err,
    });
  }

  if (status === 404 || lower.includes('not_found') || lower.includes('model not found')) {
    return new AiCoreError({
      code: 'INVALID_MODEL',
      message: `Requested model was not found on ${providerName}.`,
      publicMessage:
        'The selected AI model is unavailable on the configured provider. Switch to a supported model in the Model Registry.',
      retryable: false,
      cause: err,
    });
  }

  const transient =
    (status !== undefined && status >= 500) ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded');

  return new AiCoreError({
    code: 'PROVIDER_UNAVAILABLE',
    message: `${providerName} request failed: ${rawMsg.slice(0, 240)}`,
    publicMessage:
      'The AI service encountered a temporary error. Please retry in a moment.',
    retryable: transient,
    cause: err,
  });
}

export async function withExponentialBackoff<T>(
  operation: () => Promise<T>,
  options?: { maxAttempts?: number; baseDelayMs?: number },
): Promise<T> {
  const maxAttempts = options?.maxAttempts ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 300;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      const normalized = normalizeProviderError(err);
      lastError = normalized;
      if (!normalized.retryable || attempt >= maxAttempts) {
        throw normalized;
      }
      const jitter = Math.floor(Math.random() * 120);
      const delayMs = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw normalizeProviderError(lastError);
}

export function toSafeAiErrorResponse(err: unknown): {
  status: number;
  headers?: Record<string, string>;
  body: { error: { code: string; message: string; retryAfterSeconds?: number } };
} {
  if (err instanceof AiCoreError) {
    return {
      status: err.status,
      headers: err.retryAfterSeconds
        ? { 'Retry-After': String(err.retryAfterSeconds) }
        : undefined,
      body: {
        error: {
          code: err.code,
          message: err.publicMessage,
          ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
        },
      },
    };
  }
  const normalized = normalizeProviderError(err);
  return {
    status: normalized.status,
    body: {
      error: {
        code: normalized.code,
        message: normalized.publicMessage,
      },
    },
  };
}
