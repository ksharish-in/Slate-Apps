/**
 * Root Supabase connection module (Hostinger Web App integration).
 *
 * Uses `@supabase/supabase-js` (^2.x, installed in package.json) and reads
 * Supabase environment variables automatically injected by Hostinger or set
 * in `.env` (`NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_URL` and
 * `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` / `SUPABASE_PUBLISHABLE_KEY` /
 * `SUPABASE_ANON_KEY`).
 *
 * Run directly to verify database connectivity:
 *   node db.js
 */

import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const rawSupabaseUrl = (
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  ''
).trim();

const supabaseUrl = (() => {
  if (!rawSupabaseUrl) return '';
  try {
    const parsed = new URL(rawSupabaseUrl);
    if (
      parsed.hostname.toLowerCase().endsWith('.supabase.co') ||
      parsed.hostname.toLowerCase().endsWith('.supabase.in')
    ) {
      return parsed.origin;
    }
    return rawSupabaseUrl.replace(/\/+$/, '');
  } catch {
    return rawSupabaseUrl;
  }
})();

const supabaseKey = (
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_KEY ||
  ''
).trim();

export const supabase =
  supabaseUrl && supabaseKey
    ? createClient(supabaseUrl, supabaseKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      })
    : null;

/**
 * Queries Slate AI's `roles` catalog table to confirm live Supabase connectivity.
 */
export async function testDatabaseConnection() {
  if (!supabase) {
    return {
      connected: false,
      error:
        'Supabase environment variables are not set yet. Expected SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_ANON_KEY / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.',
      data: null,
    };
  }

  const { data, error } = await supabase
    .from('roles')
    .select('id, key, name')
    .limit(10);

  if (error) {
    return {
      connected: false,
      error: error.message,
      data: null,
    };
  }

  return {
    connected: true,
    error: null,
    data,
  };
}

export default supabase;

// Allow direct CLI verification via `node db.js`
const isDirectExecution =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  testDatabaseConnection()
    .then((result) => {
      if (result.connected) {
        console.log('Connected to Supabase successfully. Roles found:', result.data?.length ?? 0);
      } else {
        console.error('Supabase connection check failed:', result.error);
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error('Unexpected Supabase connection error:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
