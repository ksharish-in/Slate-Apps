/**
 * Secure error handling primitives for Slate AI's Supabase backend foundation.
 * Strips internal PostgreSQL codes, SQL details, and credential strings before
 * serializing error responses to clients.
 */

export type SupabaseErrorCode =
  | 'SUPABASE_NOT_CONFIGURED'
  | 'SUPABASE_INVALID_ENV'
  | 'SERVER_ONLY_VIOLATION'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'TENANT_ACCESS_DENIED'
  | 'RESOURCE_NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION_ERROR'
  | 'DATABASE_ERROR'
  | 'CONNECTION_ERROR';

export interface SafeErrorPayload {
  error: {
    code: SupabaseErrorCode;
    message: string;
  };
}

const SECRET_PATTERNS = [
  /sb_secret_[A-Za-z0-9_\-.]+/gi,
  /sb_publishable_[A-Za-z0-9_\-.]+/gi,
  /eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+/g,
  /Bearer\s+[A-Za-z0-9_\-.]+/gi,
];

export function redactSensitiveText(input: string): string {
  let sanitized = input;
  for (const pattern of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized;
}

export class SupabaseFoundationError extends Error {
  public readonly code: SupabaseErrorCode;
  public readonly statusCode: number;
  public readonly publicMessage: string;
  public readonly cause?: unknown;

  constructor(options: {
    code: SupabaseErrorCode;
    message: string;
    publicMessage?: string;
    statusCode?: number;
    cause?: unknown;
  }) {
    super(redactSensitiveText(options.message));
    this.name = 'SupabaseFoundationError';
    this.code = options.code;
    this.statusCode = options.statusCode ?? defaultStatusForCode(options.code);
    this.publicMessage = redactSensitiveText(
      options.publicMessage ?? defaultPublicMessageForCode(options.code),
    );
    this.cause = options.cause;
  }

  public toSafeResponse(): SafeErrorPayload {
    return {
      error: {
        code: this.code,
        message: this.publicMessage,
      },
    };
  }
}

function defaultStatusForCode(code: SupabaseErrorCode): number {
  switch (code) {
    case 'UNAUTHENTICATED':
      return 401;
    case 'FORBIDDEN':
    case 'TENANT_ACCESS_DENIED':
      return 403;
    case 'RESOURCE_NOT_FOUND':
      return 404;
    case 'CONFLICT':
      return 409;
    case 'VALIDATION_ERROR':
      return 400;
    case 'SUPABASE_NOT_CONFIGURED':
    case 'SUPABASE_INVALID_ENV':
    case 'CONNECTION_ERROR':
      return 503;
    case 'SERVER_ONLY_VIOLATION':
    case 'DATABASE_ERROR':
    default:
      return 500;
  }
}

function defaultPublicMessageForCode(code: SupabaseErrorCode): string {
  switch (code) {
    case 'SUPABASE_NOT_CONFIGURED':
      return 'Backend database service is not configured.';
    case 'SUPABASE_INVALID_ENV':
      return 'Backend database configuration is invalid.';
    case 'SERVER_ONLY_VIOLATION':
      return 'This operation is restricted to trusted server execution.';
    case 'UNAUTHENTICATED':
      return 'Authentication is required to access this resource.';
    case 'FORBIDDEN':
    case 'TENANT_ACCESS_DENIED':
      return 'You do not have permission to access or modify this resource.';
    case 'RESOURCE_NOT_FOUND':
      return 'The requested resource could not be found.';
    case 'CONFLICT':
      return 'The requested change conflicts with an existing record.';
    case 'VALIDATION_ERROR':
      return 'One or more request parameters are invalid.';
    case 'CONNECTION_ERROR':
      return 'Unable to reach the database service.';
    case 'DATABASE_ERROR':
    default:
      return 'An unexpected backend error occurred.';
  }
}

interface PostgrestLikeError {
  code?: string;
  message?: string;
  details?: string | null;
  status?: number;
}

/**
 * Normalizes unknown or PostgREST/Supabase errors into a safe SupabaseFoundationError
 * without leaking table names, SQL predicates, or policy internals to end users.
 */
export function normalizeSupabaseError(err: unknown): SupabaseFoundationError {
  if (err instanceof SupabaseFoundationError) {
    return err;
  }

  const pgErr = (typeof err === 'object' && err !== null ? err : {}) as PostgrestLikeError;
  const pgCode = pgErr.code ?? '';
  const rawMessage = typeof pgErr.message === 'string' ? pgErr.message : String(err);

  if (pgCode === '42501' || pgErr.status === 403) {
    if (
      /permission denied for (schema|table|relation|function|sequence|view)/i.test(rawMessage)
    ) {
      return new SupabaseFoundationError({
        code: 'DATABASE_ERROR',
        statusCode: 500,
        message: rawMessage,
        publicMessage:
          'Your account verified, but Supabase database grants for authenticated users are incomplete. Run migration 20261202001600_fix_authenticated_grants_and_rls.sql in your Supabase SQL Editor and try again.',
        cause: err,
      });
    }
    return new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: rawMessage,
      cause: err,
    });
  }

  if (pgCode === 'PGRST116' || pgErr.status === 404) {
    return new SupabaseFoundationError({
      code: 'RESOURCE_NOT_FOUND',
      message: rawMessage,
      cause: err,
    });
  }

  if (pgCode === '23505') {
    return new SupabaseFoundationError({
      code: 'CONFLICT',
      message: rawMessage,
      cause: err,
    });
  }

  if (pgCode === '22P02' || pgCode === '23502' || pgCode === '23503' || pgCode === '23514') {
    return new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message: rawMessage,
      cause: err,
    });
  }

  if (pgErr.status === 401) {
    return new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: rawMessage,
      cause: err,
    });
  }

  return new SupabaseFoundationError({
    code: 'DATABASE_ERROR',
    message: rawMessage,
    cause: err,
  });
}

export function toSafeErrorPayload(err: unknown): { status: number; body: SafeErrorPayload } {
  const normalized = normalizeSupabaseError(err);
  return {
    status: normalized.statusCode,
    body: normalized.toSafeResponse(),
  };
}
