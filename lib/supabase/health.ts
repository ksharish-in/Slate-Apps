/**
 * Supabase connection health check utility.
 * Never fabricates connectivity: reports `unconfigured` when environment variables
 * are absent or placeholders, and performs live Auth + PostgREST reachability checks
 * only when valid credentials are present.
 */

import { createClient } from '@supabase/supabase-js';
import {
  getAdminSupabaseEnv,
  getPublicSupabaseEnv,
  getSupabaseConfigStatus,
  type EnvRecord,
} from './env';
import { redactSensitiveText } from './errors';
import type { Database } from './types';

export type HealthState = 'healthy' | 'degraded' | 'unconfigured' | 'unhealthy';

export interface SupabaseHealthReport {
  status: HealthState;
  timestamp: string;
  configured: {
    public: boolean;
    admin: boolean;
  };
  checks: {
    authEndpoint: 'ok' | 'failed' | 'skipped';
    databaseApi: 'ok' | 'failed' | 'skipped';
  };
  schemaReady?: boolean;
  missingCoreTables?: string[];
  latencyMs: number | null;
  message: string;
}

const CORE_SCHEMA_TABLES = [
  'roles',
  'profiles',
  'user_preferences',
  'organizations',
  'workspaces',
  'demo_leads',
] as const;

function isMissingRelationError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    /could not find the table|relation .* does not exist/i.test(err.message ?? '')
  );
}

export async function checkSupabaseHealth(options?: {
  timeoutMs?: number;
  env?: EnvRecord;
}): Promise<SupabaseHealthReport> {
  const timeoutMs = options?.timeoutMs ?? 5000;
  const timestamp = new Date().toISOString();
  const configStatus = getSupabaseConfigStatus(options?.env);

  if (!configStatus.publicReady) {
    return {
      status: 'unconfigured',
      timestamp,
      configured: {
        public: false,
        admin: false,
      },
      checks: {
        authEndpoint: 'skipped',
        databaseApi: 'skipped',
      },
      latencyMs: null,
      message:
        'Supabase environment variables are not configured. Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY to verify live connectivity.',
    };
  }

  const { url, publishableKey } = getPublicSupabaseEnv(options?.env);
  const start = Date.now();
  let authOk = false;
  let dbOk = false;
  let schemaReady: boolean | undefined;
  let missingCoreTables: string[] | undefined;
  let failureReason = '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // 1. Auth GoTrue health / settings endpoint
    const baseUrl = url.replace(/\/+$/, '');
    let authRes = await fetch(`${baseUrl}/auth/v1/health`, {
      method: 'GET',
      headers: { apikey: publishableKey },
      signal: controller.signal,
    });
    if (authRes.status === 404) {
      authRes = await fetch(`${baseUrl}/auth/v1/settings`, {
        method: 'GET',
        headers: { apikey: publishableKey },
        signal: controller.signal,
      });
    }
    authOk = authRes.ok;
    if (!authOk) {
      failureReason = `Auth endpoint returned HTTP ${authRes.status}.`;
    }

    // 2. PostgREST connectivity check via GET (HEAD strips PostgREST JSON error details)
    const client = createClient<Database>(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, signal: controller.signal }),
      },
    });
    const { error: dbError, status: dbStatus } = await client
      .from('roles')
      .select('id')
      .limit(1);

    // Anonymous callers without a session may receive 0 rows or 401/403/42501 when RLS is enabled,
    // and PGRST205/42P01 proves PostgREST + Postgres are reachable even before migrations run.
    const isExpectedPostgrestResponse =
      !dbError ||
      ['42501', 'PGRST301', 'PGRST116', 'PGRST205', '42P01'].includes(dbError.code ?? '') ||
      dbStatus === 401 ||
      dbStatus === 403 ||
      isMissingRelationError(dbError) ||
      /JWT|permission denied|row-level security/i.test(dbError.message ?? '');

    dbOk = isExpectedPostgrestResponse;
    if (!dbOk && dbError) {
      const detail = redactSensitiveText(dbError.message || `HTTP ${dbStatus || 'error'}`);
      failureReason = `${failureReason} Database API error: ${detail}`.trim();
    }

    // 3. Optional core schema probe using server-only admin client when configured
    if (dbOk && configStatus.adminReady) {
      try {
        const { secretKey } = getAdminSupabaseEnv(options?.env);
        const adminClient = createClient<Database>(url, secretKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            fetch: (input, init) => fetch(input, { ...init, signal: controller.signal }),
          },
        });
        const checks = await Promise.all(
          CORE_SCHEMA_TABLES.map(async (table) => {
            const col = table === 'user_preferences' ? 'user_id' : 'id';
            const res = await adminClient.from(table).select(col).limit(1);
            return { table, missing: isMissingRelationError(res.error) };
          }),
        );
        const missing = checks.filter((c) => c.missing).map((c) => c.table);
        missingCoreTables = missing;
        schemaReady = missing.length === 0;
      } catch {
        // Non-fatal: keep connectivity report intact
      }
    } else if (dbOk && isMissingRelationError(dbError)) {
      schemaReady = false;
      missingCoreTables = ['roles'];
    }
  } catch (err) {
    failureReason = redactSensitiveText(
      err instanceof Error ? err.message : 'Network request to Supabase failed.',
    );
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Date.now() - start;
  const status: HealthState =
    authOk && dbOk ? 'healthy' : authOk || dbOk ? 'degraded' : 'unhealthy';

  return {
    status,
    timestamp,
    configured: {
      public: configStatus.publicReady,
      admin: configStatus.adminReady,
    },
    checks: {
      authEndpoint: authOk ? 'ok' : 'failed',
      databaseApi: dbOk ? 'ok' : 'failed',
    },
    ...(schemaReady !== undefined ? { schemaReady } : {}),
    ...(missingCoreTables !== undefined ? { missingCoreTables } : {}),
    latencyMs,
    message:
      status === 'healthy'
        ? schemaReady === false
          ? `Supabase Auth and Database API are reachable, but core tables are missing (${missingCoreTables?.join(', ')}).`
          : 'Supabase Auth and Database API are reachable.'
        : failureReason || 'One or more Supabase health checks failed.',
  };
}
