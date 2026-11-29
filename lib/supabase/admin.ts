/**
 * SERVER-ONLY Supabase Admin Client.
 *
 * SECURITY WARNING:
 * - Authenticates with SUPABASE_SECRET_KEY (`sb_secret_*`), which BYPASSES Row Level Security.
 * - MUST NEVER be imported into browser components or Client Components.
 * - Enforced at runtime (browser guard below) AND at build time (vite.config.ts client bundle guard).
 * - Restricted to trusted server operations: background workers, invitation validation,
 *   platform provisioning, and isolated integration test setup/teardown.
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getAdminSupabaseEnv } from './env';
import { SupabaseFoundationError } from './errors';
import type { Database } from './types';

function assertStrictServerOnly(): void {
  if (typeof window !== 'undefined' || typeof document !== 'undefined') {
    throw new SupabaseFoundationError({
      code: 'SERVER_ONLY_VIOLATION',
      message:
        'lib/supabase/admin.ts is strictly server-only and must never be imported or executed in browser code.',
    });
  }
}

// Fail fast at module evaluation if ever loaded in a browser runtime.
assertStrictServerOnly();

let adminClientSingleton: SupabaseClient<Database> | null = null;

/**
 * Returns a server-only privileged Supabase client with auto-refresh and session persistence disabled.
 * Every query executed via this client MUST explicitly scope by `organization_id`.
 */
export function createAdminSupabaseClient(): SupabaseClient<Database> {
  assertStrictServerOnly();

  if (adminClientSingleton) {
    return adminClientSingleton;
  }

  const { url, secretKey } = getAdminSupabaseEnv();

  adminClientSingleton = createClient<Database>(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });

  return adminClientSingleton;
}

/**
 * Resets the memoized admin client (for tests only).
 */
export function resetAdminSupabaseClient(): void {
  assertStrictServerOnly();
  adminClientSingleton = null;
}
