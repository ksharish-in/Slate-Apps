/**
 * Server-side session bootstrap and organization overview builders.
 * Every organization, workspace, role, and permission returned here is computed
 * strictly on the server from the verified Supabase Auth user and PostgreSQL RLS.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { resolvePlatformAdminContext } from '../lib/admin/platform-auth';
import type { PlatformAdminRole } from '../lib/billing/types';
import { getVerifiedUser, requireOrganizationAccess } from '../lib/supabase/auth';
import { SupabaseFoundationError, normalizeSupabaseError } from '../lib/supabase/errors';
import type {
  AccountType,
  Database,
  SystemRoleKey,
  ThemePreference,
} from '../lib/supabase/types';

export interface SessionOrganizationSummary {
  id: string;
  name: string;
  slug: string;
  accountType: AccountType;
  planTier: string;
  roleKey: SystemRoleKey | string;
  roleName: string;
  roleId: string;
}

export interface SessionWorkspaceSummary {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  description: string | null;
  isDefault: boolean;
}

export interface ReviewAccessStatus {
  available: boolean;
  configuredByEnv: boolean;
  claimed: boolean;
  active: boolean;
}

export interface SessionPlatformAdminSummary {
  isPlatformAdmin: boolean;
  role: PlatformAdminRole | null;
  authorizedBy?: 'database' | 'env_allowlist' | 'review_operator';
}

export interface SessionBootstrap {
  authenticated: boolean;
  configured: boolean;
  googleOAuthEnabled: boolean;
  needsOnboarding: boolean;
  user: {
    id: string;
    email: string;
    fullName: string | null;
    emailVerified: boolean;
  } | null;
  organizations: SessionOrganizationSummary[];
  activeOrganization: SessionOrganizationSummary | null;
  workspaces: SessionWorkspaceSummary[];
  activeWorkspace: SessionWorkspaceSummary | null;
  permissions: string[];
  theme: ThemePreference;
  platformAdmin?: SessionPlatformAdminSummary;
  reviewAccess?: ReviewAccessStatus;
  demoAccessEnabled?: boolean;
  isDemoSession?: boolean;
}

export interface OrgMemberDetail {
  id: string;
  userId: string;
  email: string;
  fullName: string | null;
  roleKey: string;
  roleName: string;
  status: string;
  joinedAt: string;
}

export interface WorkspaceMemberDetail {
  id: string;
  workspaceId: string;
  userId: string;
  email: string;
  fullName: string | null;
  roleKey: string;
  roleName: string;
}

export interface PendingInvitationDetail {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  email: string;
  roleKey: string;
  roleName: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}

export interface OrganizationOverviewPayload {
  organization: SessionOrganizationSummary;
  permissions: string[];
  workspaces: SessionWorkspaceSummary[];
  members: OrgMemberDetail[];
  workspaceMembers: WorkspaceMemberDetail[];
  invitations: PendingInvitationDetail[];
}

async function fetchRolePermissions(
  supabase: SupabaseClient<Database>,
  roleId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from('role_permissions')
    .select('permissions!inner(key)')
    .eq('role_id', roleId);

  if (error || !data) {
    return [];
  }

  return data
    .map((row) => {
      const joined = row.permissions as unknown as { key: string } | { key: string }[];
      return Array.isArray(joined) ? joined[0]?.key : joined?.key;
    })
    .filter((k): k is string => Boolean(k));
}

export async function buildSessionBootstrap(
  supabase: SupabaseClient<Database>,
  googleOAuthEnabled: boolean,
): Promise<SessionBootstrap> {
  const verified = await getVerifiedUser(supabase);
  if (!verified) {
    return {
      authenticated: false,
      configured: true,
      googleOAuthEnabled,
      needsOnboarding: false,
      user: null,
      organizations: [],
      activeOrganization: null,
      workspaces: [],
      activeWorkspace: null,
      permissions: [],
      theme: 'light',
      platformAdmin: { isPlatformAdmin: false, role: null },
    };
  }

  const { user, profile } = verified;

  const [{ data: prefs }, { data: membershipRows, error: memError }, platformAdminCtx] = await Promise.all([
    supabase
      .from('user_preferences')
      .select('active_organization_id, active_workspace_id, theme, notification_settings')
      .eq('user_id', user.id)
      .maybeSingle(),
    supabase
      .from('organization_members')
      .select(
        'organization_id, role_id, status, organizations!inner(id, name, slug, account_type, plan_tier, status), roles!inner(id, key, name)',
      )
      .eq('user_id', user.id)
      .eq('status', 'active')
      .order('joined_at', { ascending: true }),
    resolvePlatformAdminContext(supabase),
  ]);

  const platformAdmin: SessionPlatformAdminSummary = platformAdminCtx
    ? {
        isPlatformAdmin: true,
        role: platformAdminCtx.role,
        authorizedBy: platformAdminCtx.authorizedBy,
      }
    : { isPlatformAdmin: false, role: null };

  if (memError) {
    const pgCode = (memError as { code?: string }).code ?? '';
    const msg = memError.message ?? '';
    if (pgCode === 'PGRST205' || pgCode === '42P01' || /could not find the table|relation .* does not exist/i.test(msg)) {
      throw new SupabaseFoundationError({
        code: 'DATABASE_ERROR',
        message: msg,
        publicMessage:
          'Your Supabase account signed in, but Slate AI database tables are not initialized yet. Run the core SQL migrations in your Supabase SQL Editor and try again.',
      });
    }
    throw normalizeSupabaseError(memError);
  }

  const organizations: SessionOrganizationSummary[] = (membershipRows ?? [])
    .map((row) => {
      const org = (Array.isArray(row.organizations)
        ? row.organizations[0]
        : row.organizations) as {
        id: string;
        name: string;
        slug: string;
        account_type: AccountType;
        plan_tier: string;
        status: string;
      } | null;
      const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as {
        id: string;
        key: string;
        name: string;
      } | null;

      if (!org || !role || org.status !== 'active') {
        return null;
      }

      return {
        id: org.id,
        name: org.name,
        slug: org.slug,
        accountType: org.account_type ?? 'business',
        planTier: org.plan_tier,
        roleKey: role.key,
        roleName: role.name,
        roleId: role.id,
      };
    })
    .filter((item): item is SessionOrganizationSummary => item !== null);

  const resolveUserTheme = (): ThemePreference => {
    const raw = prefs?.theme as ThemePreference | undefined;
    if (raw === 'dark' || raw === 'light') return raw;
    if (raw === 'system') {
      const settings = prefs?.notification_settings as Record<string, unknown> | null | undefined;
      return settings?.theme_explicit === true ? 'system' : 'light';
    }
    return 'light';
  };

  const resolvedPreference = resolveUserTheme();

  if (organizations.length === 0) {
    return {
      authenticated: true,
      configured: true,
      googleOAuthEnabled,
      needsOnboarding: true,
      theme: resolvedPreference,
      user: {
        id: user.id,
        email: user.email ?? profile?.email ?? '',
        fullName: profile?.full_name ?? (user.user_metadata?.full_name as string | undefined) ?? null,
        emailVerified: Boolean(user.email_confirmed_at),
      },
      organizations: [],
      activeOrganization: null,
      workspaces: [],
      activeWorkspace: null,
      permissions: [],
      platformAdmin,
    };
  }

  const preferredOrgId = prefs?.active_organization_id ?? profile?.default_organization_id;
  const activeOrganization =
    organizations.find((o) => o.id === preferredOrgId) ?? organizations[0];

  const [{ data: workspaceRows, error: wsError }, permissions] = await Promise.all([
    supabase
      .from('workspaces')
      .select('id, organization_id, name, slug, description, is_default')
      .eq('organization_id', activeOrganization.id)
      .is('archived_at', null)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true }),
    fetchRolePermissions(supabase, activeOrganization.roleId),
  ]);

  if (wsError) {
    throw normalizeSupabaseError(wsError);
  }

  const workspaces: SessionWorkspaceSummary[] = (workspaceRows ?? []).map((w) => ({
    id: w.id,
    organizationId: w.organization_id,
    name: w.name,
    slug: w.slug,
    description: w.description,
    isDefault: w.is_default,
  }));

  const activeWorkspace =
    workspaces.find((w) => w.id === prefs?.active_workspace_id) ?? workspaces[0] ?? null;

  return {
    authenticated: true,
    configured: true,
    googleOAuthEnabled,
    needsOnboarding: false,
    user: {
      id: user.id,
      email: user.email ?? profile?.email ?? '',
      fullName: profile?.full_name ?? (user.user_metadata?.full_name as string | undefined) ?? null,
      emailVerified: Boolean(user.email_confirmed_at),
    },
    organizations,
    activeOrganization,
    workspaces,
    activeWorkspace,
    permissions,
    theme: resolvedPreference,
    platformAdmin,
  };
}

export async function buildOrganizationOverview(
  supabase: SupabaseClient<Database>,
  organizationId: string,
): Promise<OrganizationOverviewPayload> {
  const access = await requireOrganizationAccess(supabase, { organizationId });
  const permissions = await fetchRolePermissions(supabase, access.membership.roleId);
  const canViewInvitations = permissions.includes('members.invite');

  const [wsRes, membersRes, wsMembersRes, roleMetaRes, invitesRes] = await Promise.all([
    supabase
      .from('workspaces')
      .select('id, organization_id, name, slug, description, is_default')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true }),
    supabase
      .from('organization_members')
      .select(
        'id, user_id, status, joined_at, roles!inner(key, name), profiles!organization_members_user_id_profile_fkey(email, full_name)',
      )
      .eq('organization_id', organizationId)
      .order('joined_at', { ascending: true }),
    supabase
      .from('workspace_members')
      .select('id, workspace_id, user_id, roles!inner(key, name)')
      .eq('organization_id', organizationId),
    supabase.from('roles').select('id, key, name').eq('id', access.membership.roleId).single(),
    canViewInvitations
      ? supabase
          .from('invitations')
          .select('id, organization_id, workspace_id, email, status, expires_at, created_at, roles!inner(key, name)')
          .eq('organization_id', organizationId)
          .in('status', ['pending', 'expired'])
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (wsRes.error) throw normalizeSupabaseError(wsRes.error);
  if (membersRes.error) throw normalizeSupabaseError(membersRes.error);
  if (wsMembersRes.error) throw normalizeSupabaseError(wsMembersRes.error);
  if (invitesRes.error) throw normalizeSupabaseError(invitesRes.error);

  const profileByUserId = new Map<string, { email: string; fullName: string | null }>();

  const members: OrgMemberDetail[] = (membersRes.data ?? []).map((row) => {
    const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as {
      key: string;
      name: string;
    };
    const profile = (Array.isArray(row.profiles) ? row.profiles[0] : row.profiles) as {
      email: string;
      full_name: string | null;
    } | null;

    const email = profile?.email ?? '';
    const fullName = profile?.full_name ?? null;
    profileByUserId.set(row.user_id, { email, fullName });

    return {
      id: row.id,
      userId: row.user_id,
      email,
      fullName,
      roleKey: role.key,
      roleName: role.name,
      status: row.status,
      joinedAt: row.joined_at,
    };
  });

  const workspaceMembers: WorkspaceMemberDetail[] = (wsMembersRes.data ?? []).map((row) => {
    const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as {
      key: string;
      name: string;
    };
    const profile = profileByUserId.get(row.user_id);
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      userId: row.user_id,
      email: profile?.email ?? '',
      fullName: profile?.fullName ?? null,
      roleKey: role.key,
      roleName: role.name,
    };
  });

  const invitations: PendingInvitationDetail[] = (invitesRes.data ?? []).map((row) => {
    const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as {
      key: string;
      name: string;
    };
    return {
      id: row.id,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
      email: row.email,
      roleKey: role.key,
      roleName: role.name,
      status: row.status,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  });

  return {
    organization: {
      id: access.organization.id,
      name: access.organization.name,
      slug: access.organization.slug,
      accountType: access.organization.account_type ?? 'business',
      planTier: access.organization.plan_tier,
      roleKey: access.membership.roleKey,
      roleName: roleMetaRes.data?.name ?? access.membership.roleKey,
      roleId: access.membership.roleId,
    },
    permissions,
    workspaces: (wsRes.data ?? []).map((w) => ({
      id: w.id,
      organizationId: w.organization_id,
      name: w.name,
      slug: w.slug,
      description: w.description,
      isDefault: w.is_default,
    })),
    members,
    workspaceMembers,
    invitations,
  };
}
