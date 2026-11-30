/**
 * Environment variable validation for Slate AI's Supabase integration.
 * Enforces the current Supabase Publishable (`sb_publishable_*`) and
 * Secret (`sb_secret_*`) key format and fails closed on misconfiguration.
 */

import { z } from 'zod';
import { SupabaseFoundationError } from './errors';

export interface PublicSupabaseEnv {
  url: string;
  publishableKey: string;
}

export interface AdminSupabaseEnv extends PublicSupabaseEnv {
  secretKey: string;
}

export interface SupabaseConfigStatus {
  hasUrl: boolean;
  hasPublishableKey: boolean;
  hasSecretKey: boolean;
  publicReady: boolean;
  adminReady: boolean;
  issues: string[];
}

const PLACEHOLDER_RE = /(your-project-ref|replace_with|placeholder|example\.com|MY_)/i;
const SUPABASE_JWT_RE = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function readJwtRole(token: string): string | null {
  if (!SUPABASE_JWT_RE.test(token)) {
    return null;
  }
  try {
    const payloadSegment = token.split('.')[1];
    if (!payloadSegment) return null;
    const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
    const decoded =
      typeof Buffer !== 'undefined'
        ? Buffer.from(base64, 'base64').toString('utf8')
        : atob(base64);
    const parsed = JSON.parse(decoded) as { role?: unknown };
    return typeof parsed.role === 'string' ? parsed.role : null;
  } catch {
    return null;
  }
}

function normalizeSupabaseBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    // Hosted Supabase project URLs are always the bare origin (e.g. https://<ref>.supabase.co).
    // Strip accidentally pasted API paths such as /rest/v1, /auth/v1, /storage/v1, etc.
    if (host.endsWith('.supabase.co') || host.endsWith('.supabase.in')) {
      return parsed.origin;
    }
    const strippedPath = parsed.pathname
      .replace(/\/+(rest|auth|storage|graphql|realtime|functions)\/v\d+\/?.*$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${strippedPath}`;
  } catch {
    return trimmed;
  }
}

const supabaseUrlSchema = z
  .string()
  .trim()
  .min(1, 'NEXT_PUBLIC_SUPABASE_URL is required.')
  .url('NEXT_PUBLIC_SUPABASE_URL must be a valid http(s) URL.')
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
      } catch {
        return false;
      }
    },
    'NEXT_PUBLIC_SUPABASE_URL must use https:// (or http://localhost for local Supabase CLI).',
  )
  .refine(
    (val) => !PLACEHOLDER_RE.test(val),
    'NEXT_PUBLIC_SUPABASE_URL still contains a placeholder value.',
  )
  .transform(normalizeSupabaseBaseUrl);

const publishableKeySchema = z
  .string()
  .trim()
  .min(1, 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is required.')
  .refine(
    (val) => !val.startsWith('sb_secret_') && readJwtRole(val) !== 'service_role',
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must never hold a secret key (sb_secret_*).',
  )
  .refine(
    (val) => val.startsWith('sb_publishable_') || SUPABASE_JWT_RE.test(val),
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must use the current Supabase publishable key format (sb_publishable_*) or valid Supabase anon key.',
  )
  .refine(
    (val) => !PLACEHOLDER_RE.test(val),
    'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY still contains a placeholder value.',
  );

const secretKeySchema = z
  .string()
  .trim()
  .min(1, 'SUPABASE_SECRET_KEY is required for server-side admin operations.')
  .refine(
    (val) => !val.startsWith('sb_publishable_') && readJwtRole(val) !== 'anon',
    'SUPABASE_SECRET_KEY must not be set to a publishable key.',
  )
  .refine(
    (val) => val.startsWith('sb_secret_') || SUPABASE_JWT_RE.test(val),
    'SUPABASE_SECRET_KEY must use the current Supabase secret key format (sb_secret_*) or valid Supabase service_role key.',
  )
  .refine(
    (val) => !PLACEHOLDER_RE.test(val),
    'SUPABASE_SECRET_KEY still contains a placeholder value.',
  );

export type EnvRecord = Record<string, string | undefined>;

function readRuntimeEnv(overrideEnv?: EnvRecord): EnvRecord {
  if (overrideEnv) {
    return {
      NEXT_PUBLIC_SUPABASE_URL:
        overrideEnv.NEXT_PUBLIC_SUPABASE_URL ??
        overrideEnv.SUPABASE_URL ??
        overrideEnv.VITE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
        overrideEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
        overrideEnv.SUPABASE_PUBLISHABLE_KEY ??
        overrideEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
        overrideEnv.SUPABASE_ANON_KEY ??
        overrideEnv.VITE_SUPABASE_PUBLISHABLE_KEY ??
        overrideEnv.VITE_SUPABASE_ANON_KEY,
      SUPABASE_SECRET_KEY:
        overrideEnv.SUPABASE_SECRET_KEY ?? overrideEnv.SUPABASE_SERVICE_ROLE_KEY,
    };
  }

  const fromProcess: EnvRecord =
    typeof process !== 'undefined' && process.env ? process.env : {};

  // Support Vite browser builds where NEXT_PUBLIC_* / VITE_* is exposed via import.meta.env
  const viteMeta = (import.meta as unknown as { env?: EnvRecord })?.env ?? {};

  return {
    NEXT_PUBLIC_SUPABASE_URL:
      fromProcess.NEXT_PUBLIC_SUPABASE_URL ??
      fromProcess.SUPABASE_URL ??
      viteMeta.NEXT_PUBLIC_SUPABASE_URL ??
      viteMeta.VITE_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      fromProcess.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      fromProcess.SUPABASE_PUBLISHABLE_KEY ??
      fromProcess.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      fromProcess.SUPABASE_ANON_KEY ??
      viteMeta.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      viteMeta.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      viteMeta.VITE_SUPABASE_PUBLISHABLE_KEY ??
      viteMeta.VITE_SUPABASE_ANON_KEY,
    // Secret key is strictly read from Node/server process.env only.
    SUPABASE_SECRET_KEY:
      fromProcess.SUPABASE_SECRET_KEY ?? fromProcess.SUPABASE_SERVICE_ROLE_KEY,
  };
}

/**
 * Validates and returns public Supabase environment variables (safe for browser & server).
 */
export function getPublicSupabaseEnv(overrideEnv?: EnvRecord): PublicSupabaseEnv {
  const env = readRuntimeEnv(overrideEnv);
  const rawUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const rawKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!rawUrl || !rawKey) {
    throw new SupabaseFoundationError({
      code: 'SUPABASE_NOT_CONFIGURED',
      message:
        'Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY environment variables.',
    });
  }

  const parsed = z
    .object({
      url: supabaseUrlSchema,
      publishableKey: publishableKeySchema,
    })
    .safeParse({
      url: rawUrl,
      publishableKey: rawKey,
    });

  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => i.message).join(' ');
    throw new SupabaseFoundationError({
      code: 'SUPABASE_INVALID_ENV',
      message: `Invalid public Supabase environment configuration: ${details}`,
    });
  }

  return parsed.data;
}

/**
 * Validates and returns privileged server-only Supabase environment variables.
 * Throws immediately if called from a browser runtime.
 */
export function getAdminSupabaseEnv(overrideEnv?: EnvRecord): AdminSupabaseEnv {
  if (typeof window !== 'undefined' || typeof document !== 'undefined') {
    throw new SupabaseFoundationError({
      code: 'SERVER_ONLY_VIOLATION',
      message: 'Attempted to access SUPABASE_SECRET_KEY from a browser environment.',
    });
  }

  const publicEnv = getPublicSupabaseEnv(overrideEnv);
  const env = readRuntimeEnv(overrideEnv);
  const rawSecret = env.SUPABASE_SECRET_KEY;

  if (!rawSecret) {
    throw new SupabaseFoundationError({
      code: 'SUPABASE_NOT_CONFIGURED',
      message: 'Missing SUPABASE_SECRET_KEY environment variable.',
    });
  }

  const parsedSecret = secretKeySchema.safeParse(rawSecret);
  if (!parsedSecret.success) {
    const details = parsedSecret.error.issues.map((i) => i.message).join(' ');
    throw new SupabaseFoundationError({
      code: 'SUPABASE_INVALID_ENV',
      message: `Invalid SUPABASE_SECRET_KEY configuration: ${details}`,
    });
  }

  return {
    ...publicEnv,
    secretKey: parsedSecret.data,
  };
}

/**
 * Non-throwing diagnostic check suitable for health endpoints and test skip guards.
 * Never returns raw key values.
 */
export function getSupabaseConfigStatus(overrideEnv?: EnvRecord): SupabaseConfigStatus {
  const env = readRuntimeEnv(overrideEnv);
  const issues: string[] = [];

  const urlResult = supabaseUrlSchema.safeParse(env.NEXT_PUBLIC_SUPABASE_URL ?? '');
  if (!urlResult.success) {
    issues.push(urlResult.error.issues[0]?.message ?? 'Invalid NEXT_PUBLIC_SUPABASE_URL.');
  }

  const pubResult = publishableKeySchema.safeParse(
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '',
  );
  if (!pubResult.success) {
    issues.push(
      pubResult.error.issues[0]?.message ?? 'Invalid NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.',
    );
  }

  const isServer = typeof window === 'undefined' && typeof document === 'undefined';
  let secretValid = false;
  if (isServer) {
    const secretResult = secretKeySchema.safeParse(env.SUPABASE_SECRET_KEY ?? '');
    secretValid = secretResult.success;
    if (!secretResult.success) {
      issues.push(secretResult.error.issues[0]?.message ?? 'Invalid SUPABASE_SECRET_KEY.');
    }
  }

  return {
    hasUrl: Boolean(env.NEXT_PUBLIC_SUPABASE_URL),
    hasPublishableKey: Boolean(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY),
    hasSecretKey: isServer ? Boolean(env.SUPABASE_SECRET_KEY) : false,
    publicReady: urlResult.success && pubResult.success,
    adminReady: urlResult.success && pubResult.success && secretValid,
    issues,
  };
}
