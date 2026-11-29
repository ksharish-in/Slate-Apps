/**
 * Official Supabase browser client using @supabase/ssr.
 * Uses ONLY NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.
 * Every query executed by this client is strictly constrained by PostgreSQL RLS.
 */

import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPublicSupabaseEnv } from './env';
import type { Database } from './types';

let browserClientSingleton: SupabaseClient<Database> | null = null;

/**
 * Creates (or returns the memoized) typed Supabase browser client.
 */
export function createBrowserSupabaseClient(): SupabaseClient<Database> {
  if (typeof window !== 'undefined' && browserClientSingleton) {
    return browserClientSingleton;
  }

  const { url, publishableKey } = getPublicSupabaseEnv();
  const client = createBrowserClient<Database>(url, publishableKey);

  if (typeof window !== 'undefined') {
    browserClientSingleton = client;
  }

  return client;
}

/**
 * Clears the cached browser client singleton (useful in tests or sign-out resets).
 */
export function resetBrowserSupabaseClient(): void {
  browserClientSingleton = null;
}
