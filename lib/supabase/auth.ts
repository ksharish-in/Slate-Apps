/**
 * Secure server-side authentication and tenant membership verification.
 *
 * CRITICAL SECURITY INVARIANT:
 * Always verifies user identity against Supabase Auth via `supabase.auth.getUser()`
 * rather than trusting `supabase.auth.getSession()`, because cookie session payloads
 * can be stale or tampered unless revalidated by the Supabase Auth server.
 */

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { SupabaseFoundationError, normalizeSupabaseError } from './errors';
import type { Database, MembershipStatus, SystemRoleKey, TableRow } from './types';

export interface VerifiedSessionContext {
  user: User;
  profile: TableRow<'profiles'> | null;
}

export interface VerifiedOrganizationContext {
  user: User;
  organization: TableRow<'organizations'>;
  membership: {
    id: string;
    organizationId: string;
    userId: string;
    roleId: string;
    roleKey: SystemRoleKey | string;
    status: MembershipStatus;
  };
}

/**
 * Verifies the active session against Supabase Auth. Returns null when unauthenticated.
 */
export async function getVerifiedUser(
  supabase: SupabaseClient<Database>,
): Promise<VerifiedSessionContext | null> {
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return null;
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle();

  return {
    user,
    profile: profile ?? null,
  };
}

/**
 * Requires a verified, server-authenticated user or throws a 401 SupabaseFoundationError.
 */
export async function requireAuthenticatedUser(
  supabase: SupabaseClient<Database>,
): Promise<VerifiedSessionContext> {
  const context = await getVerifiedUser(supabase);
  if (!context) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'No valid authenticated Supabase user session found.',
    });
  }
  return context;
}

/**
 * Verifies that the authenticated user is an active member of the requested organization
 * (by slug or UUID) and optionally enforces a set of permitted organization role keys.
 * Uses the user's RLS-scoped server client so database policies remain enforced.
 */
export async function requireOrganizationAccess(
  supabase: SupabaseClient<Database>,
  identifier: { organizationId?: string; orgSlug?: string },
  allowedRoles?: ReadonlyArray<SystemRoleKey>,
): Promise<VerifiedOrganizationContext> {
  const { user } = await requireAuthenticatedUser(supabase);

  if (!identifier.organizationId && !identifier.orgSlug) {
    throw new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message: 'Either organizationId or orgSlug must be provided.',
    });
  }

  const orgQuery = supabase.from('organizations').select('*');
  const { data: organization, error: orgError } = identifier.organizationId
    ? await orgQuery.eq('id', identifier.organizationId).maybeSingle()
    : await orgQuery.eq('slug', identifier.orgSlug!).maybeSingle();

  if (orgError) {
    throw normalizeSupabaseError(orgError);
  }

  if (!organization) {
    throw new SupabaseFoundationError({
      code: 'TENANT_ACCESS_DENIED',
      message: 'Organization does not exist or user is not a member.',
    });
  }

  const { data: membership, error: memberError } = await supabase
    .from('organization_members')
    .select('id, organization_id, user_id, role_id, status, roles!inner(key)')
    .eq('organization_id', organization.id)
    .eq('user_id', user.id)
    .eq('status', 'active')
    .maybeSingle();

  if (memberError) {
    throw normalizeSupabaseError(memberError);
  }

  if (!membership) {
    throw new SupabaseFoundationError({
      code: 'TENANT_ACCESS_DENIED',
      message: 'Authenticated user does not hold an active membership in this organization.',
    });
  }

  const roleJoin = membership.roles as unknown as { key: string } | { key: string }[];
  const roleKey = Array.isArray(roleJoin) ? roleJoin[0]?.key : roleJoin?.key;

  if (!roleKey) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Unable to resolve organization role for active member.',
    });
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(roleKey as SystemRoleKey)) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Role "${roleKey}" is not authorized for this operation.`,
    });
  }

  return {
    user,
    organization,
    membership: {
      id: membership.id,
      organizationId: membership.organization_id,
      userId: membership.user_id,
      roleId: membership.role_id,
      roleKey,
      status: membership.status,
    },
  };
}

/**
 * Checks a granular RBAC permission via the database's `user_has_org_permission` RPC.
 */
export async function requireOrganizationPermission(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  permissionKey: string,
): Promise<User> {
  const { user } = await requireAuthenticatedUser(supabase);

  const { data: allowed, error } = await supabase.rpc('user_has_org_permission', {
    p_organization_id: organizationId,
    p_permission_key: permissionKey,
  });

  if (error) {
    throw normalizeSupabaseError(error);
  }

  if (!allowed) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Missing required permission "${permissionKey}" in organization.`,
    });
  }

  return user;
}
