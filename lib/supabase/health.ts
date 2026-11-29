/**
 * Supabase connection health check utility.
 * Never fabricates connectivity: reports `unconfigured` when environment variables
 * are absent or placeholders, and performs live Auth + PostgREST reachability checks
 * only when valid credentials are present.
 */

import { createClient } from '@supabase/supabase-js';
import { getPublicSupabaseEnv, getSupabaseConfigStatus, type EnvRecord } from './env';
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
  latencyMs: number | null;
  message: string;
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

    // 2. PostgREST connectivity check against read-only roles catalog (HEAD / count query)
    const client = createClient<Database>(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: (input, init) => fetch(input, { ...init, signal: controller.signal }),
      },
    });
    const { error: dbError } = await client
      .from('roles')
      .select('id', { head: true, count: 'exact' })
      .limit(1);

    // Note: Anonymous callers without a session will receive 0 rows or 401/42501 when RLS is enabled,
    // which still proves PostgREST + Postgres are reachable. Only network/5xx errors indicate outage.
    const isNetworkOrServerFailure =
      Boolean(dbError) &&
      !['42501', 'PGRST301', 'PGRST116'].includes(dbError?.code ?? '') &&
      !/JWT|permission denied|row-level security/i.test(dbError?.message ?? '');

    dbOk = !isNetworkOrServerFailure;
    if (!dbOk && dbError) {
      failureReason = `${failureReason} Database API error: ${redactSensitiveText(dbError.message)}`.trim();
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
    latencyMs,
    message:
      status === 'healthy'
        ? 'Supabase Auth and Database API are reachable.'
        : failureReason || 'One or more Supabase health checks failed.',
  };
}
