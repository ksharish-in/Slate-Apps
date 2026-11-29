/**
 * Server-Only Platform Super Admin Authorization Guard.
 *
 * Security Invariants:
 * - Strictly separated from organization-level roles (`owner`, `admin`, etc.).
 *   Being an Organization Owner NEVER grants Platform Super Admin privileges.
 * - Never trusts client-provided flags, headers, query parameters, or localStorage.
 * - Authorizes exclusively via:
 *   1. Active record in `public.platform_administrators` (verified against `auth.users`), OR
 *   2. Server-side `SLATE_PLATFORM_ADMIN_EMAILS` allowlist matched against a verified user email.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { PlatformAdminRole } from '../billing/types';
import { getVerifiedUser } from '../supabase/auth';
import { SupabaseFoundationError } from '../supabase/errors';
import type { Database } from '../supabase/types';

export interface PlatformAdminContext {
  userId: string;
  email: string;
  role: PlatformAdminRole;
  authorizedBy: 'database' | 'env_allowlist';
}

function getEnvPlatformAdminEmails(): Set<string> {
  const raw = process.env.SLATE_PLATFORM_ADMIN_EMAILS?.trim() ?? '';
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => e.includes('@')),
  );
}

/**
 * Non-throwing lookup used by session bootstrap so the UI knows whether
 * to expose the protected Platform Admin navigation entry.
 */
export async function resolvePlatformAdminContext(
  supabase: SupabaseClient<Database>,
): Promise<PlatformAdminContext | null> {
  const verified = await getVerifiedUser(supabase);
  if (!verified) {
    return null;
  }

  const userId = verified.user.id;
  const email = (verified.user.email ?? verified.profile?.email ?? '').trim().toLowerCase();
  const emailVerified = Boolean(verified.user.email_confirmed_at);

  // 1. Check dedicated `platform_administrators` table (RLS allows reading own active row only)
  try {
    const db = supabase as unknown as SupabaseClient;
    const { data, error } = await db
      .from('platform_administrators')
      .select('user_id, email, admin_role, is_active')
      .eq('user_id', userId)
      .eq('is_active', true)
      .maybeSingle();

    if (!error && data && data.is_active) {
      const role = (data.admin_role as PlatformAdminRole) || 'super_admin';
      return {
        userId,
        email: (data.email as string) || email,
        role,
        authorizedBy: 'database',
      };
    }
  } catch {
    // Table may not be migrated yet; fall through to env allowlist check
  }

  // 2. Check server-only env allowlist (requires verified email address)
  if (email && emailVerified && getEnvPlatformAdminEmails().has(email)) {
    return {
      userId,
      email,
      role: 'super_admin',
      authorizedBy: 'env_allowlist',
    };
  }

  return null;
}

/**
 * Enforcing guard for every `/api/platform-admin/*` route.
 * Throws 401 when unauthenticated, 403 when caller is not an authorized platform admin.
 */
export async function requirePlatformAdminAccess(
  supabase: SupabaseClient<Database>,
  allowedRoles: ReadonlyArray<PlatformAdminRole> = ['super_admin', 'support_admin', 'billing_admin'],
): Promise<PlatformAdminContext> {
  const verified = await getVerifiedUser(supabase);
  if (!verified) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Platform Administration.',
      publicMessage: 'Sign in with an authorized platform administrator account.',
    });
  }

  const ctx = await resolvePlatformAdminContext(supabase);
  if (!ctx || !allowedRoles.includes(ctx.role)) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Caller is not an authorized platform administrator.',
      publicMessage:
        'Platform Administration is strictly restricted to authorized Slate platform administrators.',
    });
  }

  return ctx;
}
