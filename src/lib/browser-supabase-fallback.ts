/**
 * Direct Browser Supabase Fallback for Static Hosting Environments (e.g., Hostinger Static / CDN).
 *
 * Security & Architecture Invariants:
 * - Strictly dormant whenever the Express Node.js backend (`/api/*`) is reachable.
 * - Activates ONLY when `/api/*` returns HTTP 404 (no Node.js API server running on host)
 *   AND `NEXT_PUBLIC_SUPABASE_URL` + `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are configured.
 * - Uses ONLY the official `@supabase/ssr` browser client (`createBrowserSupabaseClient()`).
 * - Every query and mutation is authenticated by real Supabase Auth and enforced by PostgreSQL RLS.
 * - Zero service-role keys, zero server-only imports, zero localStorage/sessionStorage auth substitutes.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  CommandCenterPayload,
  GlobalSearchResultItem,
} from '../../server/command-center';
import type {
  OrgMemberDetail,
  OrganizationOverviewPayload,
  PendingInvitationDetail,
  SessionBootstrap,
  SessionOrganizationSummary,
  SessionWorkspaceSummary,
  WorkspaceMemberDetail,
} from '../../server/session-context';
import { createBrowserSupabaseClient } from '../../lib/supabase/client';
import { sanitizeInternalRedirect, slugifyName } from '../../lib/supabase/slug';
import type {
  AccountType,
  Database,
  Json,
  TableRow,
  ThemePreference,
} from '../../lib/supabase/types';
import { ClientApiError } from './api-error';

type AllowedOtpType = 'signup' | 'recovery' | 'email' | 'invite' | 'magiclink' | 'email_change';

function parseBody(init?: RequestInit): Record<string, unknown> {
  if (!init?.body || typeof init.body !== 'string') return {};
  try {
    const parsed = JSON.parse(init.body) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    /relation .* does not exist|could not find the table/i.test(err.message ?? '')
  );
}

function mapSupabaseError(err: { code?: string; message?: string; status?: number } | null): ClientApiError {
  const msg = err?.message ?? 'An unexpected database error occurred.';
  const code = err?.code ?? '';
  if (err?.status === 429 || /rate limit|security purposes|after \d+ seconds/i.test(msg)) {
    return new ClientApiError(
      429,
      'RATE_LIMITED',
      'Too many requests were sent recently. Please wait a minute and try again.',
    );
  }
  if (code === '42501' || err?.status === 403) {
    return new ClientApiError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
  }
  if (code === '23505') {
    return new ClientApiError(409, 'CONFLICT', 'A record with this identifier already exists.');
  }
  if (isMissingTableError(err)) {
    return new ClientApiError(
      500,
      'DATABASE_ERROR',
      'Your Supabase account is authenticated, but Slate AI database tables are not initialized yet. Run the SQL migrations in Supabase SQL Editor and refresh.',
    );
  }
  return new ClientApiError(err?.status ?? 400, 'SUPABASE_ERROR', msg);
}

async function fetchRolePermissionsBrowser(
  supabase: SupabaseClient<Database>,
  roleId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from('role_permissions')
    .select('permissions!inner(key)')
    .eq('role_id', roleId);

  if (error || !data) return [];

  return data
    .map((row) => {
      const joined = row.permissions as unknown as { key: string } | { key: string }[];
      return Array.isArray(joined) ? joined[0]?.key : joined?.key;
    })
    .filter((k): k is string => Boolean(k));
}

export async function buildBrowserSessionBootstrap(): Promise<SessionBootstrap> {
  const supabase = createBrowserSupabaseClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      authenticated: false,
      configured: true,
      googleOAuthEnabled: false,
      needsOnboarding: false,
      user: null,
      organizations: [],
      activeOrganization: null,
      workspaces: [],
      activeWorkspace: null,
      permissions: [],
      theme: 'light',
      platformAdmin: { isPlatformAdmin: false, role: null },
      demoAccessEnabled: true,
      isDemoSession: false,
    };
  }

  const [{ data: profile }, { data: prefs }, { data: membershipRows, error: memError }] =
    await Promise.all([
      supabase.from('profiles').select('*').eq('id', user.id).maybeSingle(),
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
    ]);

  if (memError) {
    throw mapSupabaseError(memError);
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

      if (!org || !role || org.status !== 'active') return null;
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

  const resolveTheme = (): ThemePreference => {
    const raw = prefs?.theme as ThemePreference | undefined;
    if (raw === 'dark' || raw === 'light') return raw;
    if (raw === 'system') {
      const settings = prefs?.notification_settings as Record<string, unknown> | null | undefined;
      return settings?.theme_explicit === true ? 'system' : 'light';
    }
    return 'light';
  };

  const userSummary = {
    id: user.id,
    email: user.email ?? profile?.email ?? '',
    fullName:
      profile?.full_name ??
      (typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : null),
    emailVerified: Boolean(user.email_confirmed_at),
  };

  if (organizations.length === 0) {
    return {
      authenticated: true,
      configured: true,
      googleOAuthEnabled: false,
      needsOnboarding: true,
      user: userSummary,
      organizations: [],
      activeOrganization: null,
      workspaces: [],
      activeWorkspace: null,
      permissions: [],
      theme: resolveTheme(),
      platformAdmin: { isPlatformAdmin: false, role: null },
      demoAccessEnabled: true,
      isDemoSession: false,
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
    fetchRolePermissionsBrowser(supabase, activeOrganization.roleId),
  ]);

  if (wsError) {
    throw mapSupabaseError(wsError);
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
    googleOAuthEnabled: false,
    needsOnboarding: false,
    user: userSummary,
    organizations,
    activeOrganization,
    workspaces,
    activeWorkspace,
    permissions,
    theme: resolveTheme(),
    platformAdmin: { isPlatformAdmin: false, role: null },
    demoAccessEnabled: true,
    isDemoSession: false,
  };
}

async function buildBrowserOrgOverview(organizationId: string): Promise<OrganizationOverviewPayload> {
  const supabase = createBrowserSupabaseClient();
  const bootstrap = await buildBrowserSessionBootstrap();
  if (!bootstrap.authenticated || !bootstrap.user) {
    throw new ClientApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }
  const orgSummary = bootstrap.organizations.find((o) => o.id === organizationId);
  if (!orgSummary) {
    throw new ClientApiError(403, 'TENANT_ACCESS_DENIED', 'Organization access denied.');
  }

  const permissions = await fetchRolePermissionsBrowser(supabase, orgSummary.roleId);
  const canViewInvitations = permissions.includes('members.invite');

  const [wsRes, membersRes, wsMembersRes, invitesRes] = await Promise.all([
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
    canViewInvitations
      ? supabase
          .from('invitations')
          .select('id, organization_id, workspace_id, email, status, expires_at, created_at, roles!inner(key, name)')
          .eq('organization_id', organizationId)
          .in('status', ['pending', 'expired'])
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (wsRes.error) throw mapSupabaseError(wsRes.error);
  if (membersRes.error) throw mapSupabaseError(membersRes.error);
  if (wsMembersRes.error) throw mapSupabaseError(wsMembersRes.error);
  if (invitesRes.error) throw mapSupabaseError(invitesRes.error);

  const profileByUserId = new Map<string, { email: string; fullName: string | null }>();
  const members: OrgMemberDetail[] = (membersRes.data ?? []).map((row) => {
    const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as { key: string; name: string };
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
    const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as { key: string; name: string };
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
    const role = (Array.isArray(row.roles) ? row.roles[0] : row.roles) as { key: string; name: string };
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
    organization: orgSummary,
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

async function loadBrowserCommandCenter(
  organizationId: string,
  requestedWorkspaceId?: string | null,
): Promise<CommandCenterPayload> {
  const supabase = createBrowserSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    throw new ClientApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  }

  let workspaceId: string | null = null;
  if (requestedWorkspaceId) {
    const { data: ws } = await supabase
      .from('workspaces')
      .select('id')
      .eq('id', requestedWorkspaceId)
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .maybeSingle();
    workspaceId = ws?.id ?? null;
  }

  if (!workspaceId) {
    const { data: defaultWs } = await supabase
      .from('workspaces')
      .select('id')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    workspaceId = defaultWs?.id ?? null;
  }

  if (!workspaceId) {
    return {
      organizationId,
      workspaceId: null,
      migrationPending: false,
      allowDevDemoSeed: false,
      hasAnyData: false,
      hasDemoData: false,
      briefing: null,
      metrics: [],
      approvals: [],
      alerts: [],
      workflows: [],
      agentActivities: [],
      businessActivities: [],
      documents: [],
      discoveries: [],
      tasks: [],
      notifications: [],
    };
  }

  const [
    briefingRes,
    metricsRes,
    approvalsRes,
    alertsRes,
    workflowsRes,
    activitiesRes,
    docsRes,
    discoveriesRes,
    tasksRes,
    notificationsRes,
  ] = await Promise.all([
    supabase
      .from('command_briefings')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('briefing_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('business_metrics')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('recorded_at', { ascending: false })
      .limit(4),
    supabase
      .from('approval_requests')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(20),
    supabase
      .from('priority_alerts')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(20),
    supabase
      .from('workspace_workflows')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('runs_today', { ascending: false })
      .limit(12),
    supabase
      .from('business_activities')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(24),
    supabase
      .from('workspace_documents')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false })
      .limit(12),
    supabase
      .from('research_discoveries')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('discovered_at', { ascending: false })
      .limit(12),
    supabase
      .from('workspace_tasks')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(20),
    supabase
      .from('user_notifications')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  const anyMissing = [
    briefingRes.error,
    metricsRes.error,
    approvalsRes.error,
    alertsRes.error,
    workflowsRes.error,
    activitiesRes.error,
    docsRes.error,
    discoveriesRes.error,
    tasksRes.error,
    notificationsRes.error,
  ].some((err) => isMissingTableError(err));

  if (anyMissing) {
    return {
      organizationId,
      workspaceId,
      migrationPending: true,
      allowDevDemoSeed: false,
      hasAnyData: false,
      hasDemoData: false,
      briefing: null,
      metrics: [],
      approvals: [],
      alerts: [],
      workflows: [],
      agentActivities: [],
      businessActivities: [],
      documents: [],
      discoveries: [],
      tasks: [],
      notifications: [],
    };
  }

  const briefing = briefingRes.data ?? null;
  const metrics = metricsRes.data ?? [];
  const approvals = approvalsRes.data ?? [];
  const alerts = alertsRes.data ?? [];
  const workflows = workflowsRes.data ?? [];
  const activities = activitiesRes.data ?? [];
  const documents = docsRes.data ?? [];
  const discoveries = discoveriesRes.data ?? [];
  const tasks = tasksRes.data ?? [];
  const notifications = notificationsRes.data ?? [];

  const agentActivities = activities.filter((a) => a.actor_type === 'agent');
  const businessActivities = activities.filter((a) => a.actor_type !== 'agent');

  const hasAnyData = Boolean(
    briefing ||
      metrics.length > 0 ||
      approvals.length > 0 ||
      alerts.length > 0 ||
      workflows.length > 0 ||
      activities.length > 0 ||
      documents.length > 0 ||
      discoveries.length > 0 ||
      tasks.length > 0,
  );

  const hasDemoData = Boolean(
    briefing?.is_demo ||
      metrics.some((m) => m.is_demo) ||
      approvals.some((a) => a.is_demo) ||
      alerts.some((a) => a.is_demo) ||
      workflows.some((w) => w.is_demo) ||
      activities.some((a) => a.is_demo) ||
      documents.some((d) => d.is_demo) ||
      discoveries.some((d) => d.is_demo) ||
      tasks.some((t) => t.is_demo),
  );

  return {
    organizationId,
    workspaceId,
    migrationPending: false,
    allowDevDemoSeed: false,
    hasAnyData,
    hasDemoData,
    briefing,
    metrics,
    approvals,
    alerts,
    workflows,
    agentActivities,
    businessActivities,
    documents,
    discoveries,
    tasks,
    notifications,
  };
}

/**
 * Handles API requests directly against Supabase Auth + PostgreSQL RLS when
 * hosted on a static frontend server where `/api/*` is not mounted.
 */
export async function handleBrowserSupabaseFallback<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const [pathname, rawQuery] = path.split('?');
  const params = new URLSearchParams(rawQuery ?? '');
  const body = parseBody(init);
  const supabase = createBrowserSupabaseClient();
  const origin =
    typeof window !== 'undefined'
      ? window.location.origin.replace(/^(https?:\/\/)www\.(one\.slateai\.dev)(:\d+)?$/i, '$1$2$3')
      : '';

  // --------------------------------------------------------------------------
  // Authentication & Session Routes
  // --------------------------------------------------------------------------
  if (pathname === '/api/auth/session' && method === 'GET') {
    return (await buildBrowserSessionBootstrap()) as T;
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const password = String(body.password ?? '');
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      const msg = error.message || '';
      if (/email not confirmed/i.test(msg)) {
        throw new ClientApiError(
          401,
          'UNAUTHENTICATED',
          'Your email address is not verified yet. Open the confirmation link in your inbox or resend the verification email below.',
        );
      }
      if (error.status === 429 || /rate limit/i.test(msg)) {
        throw new ClientApiError(
          429,
          'RATE_LIMITED',
          'Too many sign-in attempts. Please wait a minute and try again.',
        );
      }
      throw new ClientApiError(401, 'UNAUTHENTICATED', 'Invalid email address or password.');
    }
    const bootstrap = await buildBrowserSessionBootstrap();
    return {
      ...bootstrap,
      accessToken: data.session?.access_token ?? null,
    } as T;
  }

  if (pathname === '/api/auth/otp/send' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const fullName = typeof body.fullName === 'string' && body.fullName.trim().length >= 2
      ? body.fullName.trim()
      : undefined;
    const intent = body.intent === 'signup' ? 'signup' : 'login';
    const nextSafe = sanitizeInternalRedirect(
      typeof body.next === 'string' ? body.next : null,
      intent === 'signup' ? '/onboarding' : '/command-center',
    );
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: intent === 'signup',
        emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(nextSafe)}`,
        ...(fullName ? { data: { full_name: fullName } } : {}),
      },
    });
    if (error) {
      const msg = error.message || '';
      if (error.status === 429 || /rate limit|security purposes|after \d+ seconds/i.test(msg)) {
        throw new ClientApiError(
          429,
          'RATE_LIMITED',
          'Please wait a minute before requesting another verification code.',
        );
      }
      if (/signups not allowed/i.test(msg)) {
        throw new ClientApiError(
          404,
          'NOT_FOUND',
          'No Slate AI account exists for this email yet. Switch to Create account to get started.',
        );
      }
      throw new ClientApiError(400, 'OTP_SEND_FAILED', msg || 'Unable to send verification code.');
    }
    return {
      ok: true,
      email,
      message: `We sent a 6-digit verification code to ${email}.`,
    } as T;
  }

  if (pathname === '/api/auth/otp/verify' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const token = String(body.token ?? '').trim();
    const fullName = typeof body.fullName === 'string' && body.fullName.trim().length >= 2
      ? body.fullName.trim()
      : undefined;
    const intent = body.intent === 'signup' ? 'signup' : 'login';
    const tryTypes: Array<'email' | 'signup' | 'magiclink'> =
      intent === 'signup' ? ['email', 'signup', 'magiclink'] : ['email', 'magiclink', 'signup'];

    let accessToken: string | null = null;
    let userId: string | null = null;
    let lastError: { message?: string; status?: number } | null = null;

    for (const otpType of tryTypes) {
      const { data, error } = await supabase.auth.verifyOtp({
        email,
        token,
        type: otpType,
      });
      if (!error && data.session) {
        accessToken = data.session.access_token ?? null;
        userId = data.user?.id ?? null;
        lastError = null;
        break;
      }
      lastError = error;
    }

    if (lastError || !accessToken) {
      const msg = lastError?.message ?? '';
      if (lastError?.status === 429 || /rate limit/i.test(msg)) {
        throw new ClientApiError(
          429,
          'RATE_LIMITED',
          'Too many verification attempts. Please wait a minute and request a new code.',
        );
      }
      throw new ClientApiError(
        401,
        'UNAUTHENTICATED',
        'That verification code is invalid or has expired. Request a fresh code and try again.',
      );
    }

    if (fullName && userId) {
      await supabase.auth.updateUser({ data: { full_name: fullName } }).catch(() => {});
      await supabase.from('profiles').update({ full_name: fullName }).eq('id', userId);
    }

    let bootstrap = await buildBrowserSessionBootstrap();
    const nextPath = typeof body.next === 'string' ? body.next : '';
    const isJoiningViaInvite = nextPath.startsWith('/invite/');
    if (bootstrap.authenticated && bootstrap.organizations.length === 0 && !isJoiningViaInvite) {
      try {
        const cleanName = (fullName ?? bootstrap.user?.fullName ?? '').trim();
        const orgName =
          cleanName.length >= 2
            ? `${cleanName}'s Organization`.slice(0, 110)
            : `${(email.split('@')[0] || 'Slate').replace(/[^a-zA-Z0-9]+/g, ' ').trim()} Organization`.slice(0, 110);
        const { error: provisionErr } = await supabase.rpc('create_organization_with_owner', {
          p_name: orgName,
          p_slug: slugifyName(orgName),
          p_account_type: 'business',
          p_workspace_name: 'General',
        });
        if (!provisionErr) {
          bootstrap = await buildBrowserSessionBootstrap();
        }
      } catch {
        // Non-fatal fallback
      }
    }

    return {
      ...bootstrap,
      accessToken,
      demoAccessEnabled: true,
      isDemoSession: false,
    } as T;
  }

  if (pathname === '/api/auth/signup' && method === 'POST') {
    const fullName = String(body.fullName ?? '').trim();
    const email = String(body.email ?? '').trim().toLowerCase();
    const password = String(body.password ?? '');
    const nextSafe = sanitizeInternalRedirect(
      typeof body.next === 'string' ? body.next : undefined,
      '/onboarding',
    );
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(nextSafe)}`,
      },
    });
    if (error) {
      const msg = error.message || '';
      if (error.status === 422 || /already registered|already exists/i.test(msg)) {
        throw new ClientApiError(
          409,
          'CONFLICT',
          'An account with this email already exists. Please sign in or reset your password.',
        );
      }
      throw mapSupabaseError(error);
    }
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new ClientApiError(
        409,
        'CONFLICT',
        'An account with this email already exists. Please sign in or use Forgot password.',
      );
    }
    const requiresEmailVerification = !data.session;
    const bootstrap = data.session ? await buildBrowserSessionBootstrap() : null;
    return {
      requiresEmailVerification,
      email,
      session: bootstrap,
      accessToken: data.session?.access_token ?? null,
    } as T;
  }

  if (pathname === '/api/auth/session/exchange' && method === 'POST') {
    const code = typeof body.code === 'string' ? body.code : undefined;
    const tokenHash = typeof body.tokenHash === 'string' ? body.tokenHash : undefined;
    const type = typeof body.type === 'string' ? (body.type as AllowedOtpType) : undefined;
    const accessToken = typeof body.accessToken === 'string' ? body.accessToken : undefined;
    const refreshToken = typeof body.refreshToken === 'string' ? body.refreshToken : undefined;
    let sessionAccessToken: string | null = null;

    if (accessToken && refreshToken) {
      const { data, error } = await supabase.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) {
        throw new ClientApiError(
          401,
          'UNAUTHENTICATED',
          'This authentication link is invalid or has expired. Please request a fresh link.',
        );
      }
      sessionAccessToken = data.session?.access_token ?? accessToken;
    } else if (tokenHash) {
      const otpType = type ?? 'email';
      let { data, error } = await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: otpType,
      });
      if (error && otpType === 'signup') {
        const retry = await supabase.auth.verifyOtp({
          token_hash: tokenHash,
          type: 'email',
        });
        data = retry.data;
        error = retry.error;
      }
      if (error) {
        throw new ClientApiError(
          401,
          'UNAUTHENTICATED',
          'This verification link is invalid or has expired. Please request a fresh link.',
        );
      }
      sessionAccessToken = data.session?.access_token ?? null;
    } else if (code) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        const friendly = /code verifier|pkce/i.test(error.message)
          ? 'Open the confirmation link in the same browser where you requested it, or sign in directly.'
          : 'This confirmation link is invalid or has expired. Please request a fresh link.';
        throw new ClientApiError(401, 'UNAUTHENTICATED', friendly);
      }
      sessionAccessToken = data.session?.access_token ?? null;
    } else {
      throw new ClientApiError(
        400,
        'VALIDATION_ERROR',
        'This verification link is missing its security token or has already been used.',
      );
    }

    const session = await buildBrowserSessionBootstrap();
    return {
      session,
      accessToken: sessionAccessToken,
      type: type ?? null,
    } as T;
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    await supabase.auth.signOut();
    return { ok: true } as T;
  }

  if (pathname === '/api/auth/resend-verification' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent('/onboarding')}`,
      },
    });
    if (error) throw mapSupabaseError(error);
    return {
      ok: true,
      message:
        'If an unverified account exists for this email, a new verification link has been sent. Check your inbox and spam folder.',
    } as T;
  }

  if (pathname === '/api/auth/forgot-password' && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${origin}/auth/callback?type=recovery&next=${encodeURIComponent('/reset-password')}`,
    });
    if (error) {
      const msg = error.message || '';
      if (error.status === 429 || /rate limit|security purposes|after \d+ seconds/i.test(msg)) {
        throw new ClientApiError(
          429,
          'RATE_LIMITED',
          'Too many reset emails were sent recently. Please wait a minute and try again.',
        );
      }
      if (/redirect|not allowed/i.test(msg)) {
        throw new ClientApiError(
          400,
          'VALIDATION_ERROR',
          'Password reset redirect URL is not allowlisted in Supabase Auth URL Configuration.',
        );
      }
    }
    return {
      ok: true,
      message:
        'If an account matches that email address, a password reset link has been sent. Check your inbox and spam folder.',
    } as T;
  }

  if (pathname === '/api/auth/reset-password' && method === 'POST') {
    const password = String(body.password ?? '');
    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw mapSupabaseError(error);
    return { ok: true } as T;
  }

  if (pathname === '/api/auth/oauth/google' && method === 'POST') {
    const nextSafe = sanitizeInternalRedirect(
      typeof body.next === 'string' ? body.next : null,
      '/command-center',
    );
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(nextSafe)}`,
        skipBrowserRedirect: true,
      },
    });
    if (error || !data?.url) {
      throw mapSupabaseError(error ?? { message: 'Could not start Google sign-in.' });
    }
    return { url: data.url } as T;
  }

  // --------------------------------------------------------------------------
  // Onboarding, Context Switching, Theme & Organization Overview
  // --------------------------------------------------------------------------
  if (pathname === '/api/organizations/onboard' && method === 'POST') {
    const accountType = (body.accountType === 'individual' ? 'individual' : 'business') as AccountType;
    const organizationName = String(body.organizationName ?? '').trim();
    const rawSlug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
    const candidateSlug = rawSlug.length >= 3 ? rawSlug : slugifyName(organizationName);
    const rawWorkspace = typeof body.workspaceName === 'string' ? body.workspaceName.trim() : '';
    const workspaceName =
      rawWorkspace.length >= 2
        ? rawWorkspace
        : accountType === 'individual'
          ? 'Personal Workspace'
          : 'General';

    const { data, error } = await supabase.rpc('create_organization_with_owner', {
      p_name: organizationName,
      p_slug: candidateSlug,
      p_account_type: accountType,
      p_workspace_name: workspaceName,
    });
    if (error || !data?.[0]) {
      throw mapSupabaseError(error ?? { message: 'Failed to create organization.' });
    }
    const session = await buildBrowserSessionBootstrap();
    return {
      created: data[0],
      session,
    } as T;
  }

  if (pathname === '/api/organizations/switch' && method === 'POST') {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ClientApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    const organizationId = String(body.organizationId ?? '');
    const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId : null;

    const { error } = await supabase.from('user_preferences').upsert(
      {
        user_id: user.id,
        active_organization_id: organizationId,
        active_workspace_id: workspaceId,
      },
      { onConflict: 'user_id' },
    );
    if (error) throw mapSupabaseError(error);
    return (await buildBrowserSessionBootstrap()) as T;
  }

  if (pathname === '/api/preferences/theme' && method === 'PATCH') {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ClientApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    const theme = (['light', 'dark', 'system'].includes(String(body.theme))
      ? body.theme
      : 'light') as ThemePreference;

    const { data: existing } = await supabase
      .from('user_preferences')
      .select('notification_settings')
      .eq('user_id', user.id)
      .maybeSingle();
    const prevSettings =
      existing?.notification_settings && typeof existing.notification_settings === 'object'
        ? (existing.notification_settings as Record<string, unknown>)
        : {};

    const { error } = await supabase.from('user_preferences').upsert(
      {
        user_id: user.id,
        theme,
        notification_settings: { ...prevSettings, theme_explicit: true } as Json,
      },
      { onConflict: 'user_id' },
    );
    if (error) throw mapSupabaseError(error);
    return { theme } as T;
  }

  const orgOverviewMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/overview$/);
  if (orgOverviewMatch && method === 'GET') {
    return (await buildBrowserOrgOverview(decodeURIComponent(orgOverviewMatch[1]))) as T;
  }

  const createWsMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/workspaces$/);
  if (createWsMatch && method === 'POST') {
    const orgId = decodeURIComponent(createWsMatch[1]);
    const name = String(body.name ?? '').trim();
    const description = typeof body.description === 'string' ? body.description.trim() : null;
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ClientApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    const slug = `${slugifyName(name)}-${Math.random().toString(36).slice(2, 6)}`;
    const { error } = await supabase.from('workspaces').insert({
      organization_id: orgId,
      name,
      slug,
      description,
      is_default: false,
      created_by: user.id,
    });
    if (error) throw mapSupabaseError(error);
    const overview = await buildBrowserOrgOverview(orgId);
    return { overview } as T;
  }

  const renameWsMatch = pathname.match(/^\/api\/workspaces\/([^/]+)$/);
  if (renameWsMatch && method === 'PATCH') {
    const workspaceId = decodeURIComponent(renameWsMatch[1]);
    const name = String(body.name ?? '').trim();
    const description = typeof body.description === 'string' ? body.description.trim() : null;
    const { data: ws, error } = await supabase
      .from('workspaces')
      .update({ name, description })
      .eq('id', workspaceId)
      .select('organization_id')
      .single();
    if (error || !ws) throw mapSupabaseError(error);
    const overview = await buildBrowserOrgOverview(ws.organization_id);
    return { overview } as T;
  }

  // --------------------------------------------------------------------------
  // Command Center, Search, Tasks, Approvals, Alerts & Notifications
  // --------------------------------------------------------------------------
  const ccMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/command-center$/);
  if (ccMatch && method === 'GET') {
    return (await loadBrowserCommandCenter(
      decodeURIComponent(ccMatch[1]),
      params.get('workspaceId'),
    )) as T;
  }

  const searchMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/search$/);
  if (searchMatch && method === 'GET') {
    const orgId = decodeURIComponent(searchMatch[1]);
    const q = (params.get('q') ?? '').trim();
    if (!q) return { results: [] as GlobalSearchResultItem[] } as T;
    const pattern = `%${q.replace(/[%_]/g, '')}%`;
    const [docs, alerts, tasks] = await Promise.all([
      supabase
        .from('workspace_documents')
        .select('id, title, collection_name, file_type, is_demo')
        .eq('organization_id', orgId)
        .ilike('title', pattern)
        .limit(5),
      supabase
        .from('priority_alerts')
        .select('id, title, severity, is_demo')
        .eq('organization_id', orgId)
        .ilike('title', pattern)
        .limit(5),
      supabase
        .from('workspace_tasks')
        .select('id, title, status, is_demo')
        .eq('organization_id', orgId)
        .ilike('title', pattern)
        .limit(5),
    ]);
    const results: GlobalSearchResultItem[] = [
      ...(docs.data ?? []).map((d) => ({
        id: d.id,
        type: 'document' as const,
        title: d.title,
        subtitle: `Document · ${d.collection_name || d.file_type}`,
        targetPath: '/vault',
        isDemo: d.is_demo,
      })),
      ...(alerts.data ?? []).map((a) => ({
        id: a.id,
        type: 'alert' as const,
        title: a.title,
        subtitle: `Alert · ${a.severity}`,
        targetPath: '/signal',
        isDemo: a.is_demo,
      })),
      ...(tasks.data ?? []).map((t) => ({
        id: t.id,
        type: 'task' as const,
        title: t.title,
        subtitle: `Task · ${t.status}`,
        targetPath: '/command-center',
        isDemo: t.is_demo,
      })),
    ];
    return { results } as T;
  }

  const createTaskMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/tasks$/);
  if (createTaskMatch && method === 'POST') {
    const orgId = decodeURIComponent(createTaskMatch[1]);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ClientApiError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    const { data, error } = await supabase
      .from('workspace_tasks')
      .insert({
        organization_id: orgId,
        workspace_id: String(body.workspaceId ?? ''),
        title: String(body.title ?? '').trim(),
        module: (body.module as TableRow<'workspace_tasks'>['module']) ?? 'core',
        priority: (body.priority as TableRow<'workspace_tasks'>['priority']) ?? 'medium',
        due_date: typeof body.dueDate === 'string' ? body.dueDate : null,
        created_by: user.id,
        status: 'open',
        is_demo: false,
      })
      .select('*')
      .single();
    if (error || !data) throw mapSupabaseError(error);
    return { task: data } as T;
  }

  const updateTaskMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/tasks\/([^/]+)$/);
  if (updateTaskMatch && method === 'PATCH') {
    const orgId = decodeURIComponent(updateTaskMatch[1]);
    const taskId = decodeURIComponent(updateTaskMatch[2]);
    const { data, error } = await supabase
      .from('workspace_tasks')
      .update({ status: body.status as TableRow<'workspace_tasks'>['status'] })
      .eq('id', taskId)
      .eq('organization_id', orgId)
      .select('*')
      .single();
    if (error || !data) throw mapSupabaseError(error);
    return { task: data } as T;
  }

  const approvalMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/approvals\/([^/]+)\/decide$/);
  if (approvalMatch && method === 'POST') {
    const orgId = decodeURIComponent(approvalMatch[1]);
    const approvalId = decodeURIComponent(approvalMatch[2]);
    const { data, error } = await supabase
      .from('approval_requests')
      .update({
        status: body.decision === 'approved' ? 'approved' : 'rejected',
        decided_at: new Date().toISOString(),
      })
      .eq('id', approvalId)
      .eq('organization_id', orgId)
      .select('*')
      .single();
    if (error || !data) throw mapSupabaseError(error);
    return { approval: data } as T;
  }

  const alertMatch = pathname.match(/^\/api\/organizations\/([^/]+)\/alerts\/([^/]+)\/status$/);
  if (alertMatch && method === 'POST') {
    const orgId = decodeURIComponent(alertMatch[1]);
    const alertId = decodeURIComponent(alertMatch[2]);
    const { data, error } = await supabase
      .from('priority_alerts')
      .update({ status: body.status === 'resolved' ? 'resolved' : 'acknowledged' })
      .eq('id', alertId)
      .eq('organization_id', orgId)
      .select('*')
      .single();
    if (error || !data) throw mapSupabaseError(error);
    return { alert: data } as T;
  }

  const notifMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
  if (notifMatch && method === 'PATCH') {
    const notifId = decodeURIComponent(notifMatch[1]);
    const { data, error } = await supabase
      .from('user_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', notifId)
      .select('*')
      .maybeSingle();
    if (error) throw mapSupabaseError(error);
    return { notification: data ?? null } as T;
  }

  // --------------------------------------------------------------------------
  // Clean Read-Only Empty States for Server-Orchestrated Modules on Static Hosts
  // --------------------------------------------------------------------------
  if (method === 'GET') {
    const session = await buildBrowserSessionBootstrap();
    const orgId = session.activeOrganization?.id ?? '';
    const wsId = session.activeWorkspace?.id ?? '';

    if (pathname === '/api/ai/status') {
      return {
        providers: [
          {
            provider: 'gemini',
            displayName: 'Google Gemini',
            configured: false,
            supportsStreaming: true,
            supportsStructuredOutput: true,
            supportsMultimodal: true,
          },
        ],
        models: [],
        defaultModelId: 'gemini-4-hydrogen',
        migrationPending: false,
        capabilities: {
          organizationId: orgId,
          workspaceId: wsId,
          permissions: session.permissions,
          moduleAccess: {},
        },
        suggestions: [
          'Summarize open workspace tasks and priority alerts',
          'Review pending approval requests across workspaces',
        ],
        usageToday: { requestsToday: 0, tokensToday: 0, estimatedCostUsdToday: 0 },
        rateLimit: {
          userRemainingPerMinute: 0,
          orgRemainingPerMinute: 0,
          userLimitPerMinute: 20,
          orgLimitPerMinute: 120,
          orgDailyTokenLimit: 500000,
        },
        authorizedTools: [],
      } as T;
    }

    if (pathname === '/api/ai/conversations') {
      const { data } = orgId
        ? await supabase
            .from('ai_conversations')
            .select('*')
            .eq('organization_id', orgId)
            .order('updated_at', { ascending: false })
            .limit(30)
        : { data: [] };
      return { migrationPending: false, conversations: data ?? [] } as T;
    }

    if (pathname === '/api/ai/actions') {
      return { migrationPending: false, actions: [] } as T;
    }

    if (pathname === '/api/ai/executions') {
      return {
        migrationPending: false,
        executions: [],
        usageToday: { requestsToday: 0, tokensToday: 0, estimatedCostUsdToday: 0 },
      } as T;
    }

    if (pathname === '/api/vault/spaces') {
      return { migrationPending: false, spaces: [] } as T;
    }

    if (pathname === '/api/vault/documents') {
      return { migrationPending: false, documents: [] } as T;
    }

    if (pathname === '/api/verify/templates') {
      return { migrationPending: false, templates: [] } as T;
    }

    if (pathname === '/api/verify/jobs') {
      return { migrationPending: false, jobs: [] } as T;
    }

    if (pathname === '/api/verify/audit-logs') {
      return { migrationPending: false, auditLogs: [] } as T;
    }

    if (pathname === '/api/agents') {
      return {
        migrationPending: false,
        organizationId: orgId,
        workspaceId: wsId,
        agents: [],
        runs: [],
        toolCatalog: [],
        canManageAgents: session.permissions.includes('org.manage'),
        canRunAgents: true,
      } as T;
    }

    if (pathname === '/api/flow/workspace') {
      return {
        migrationPending: false,
        organizationId: orgId,
        workspaceId: wsId,
        workflows: [],
        runs: [],
        pendingApprovals: [],
        templates: [],
        canManage: session.permissions.includes('flow.manage'),
        canExecute: session.permissions.includes('flow.run'),
        canApprove: session.permissions.includes('org.manage'),
      } as T;
    }

    if (pathname === '/api/scout/workspace') {
      return {
        migrationPending: false,
        organizationId: orgId,
        workspaceId: wsId,
        missions: [],
        topics: [],
        sources: [],
        findings: [],
        reports: [],
        canManage: session.permissions.includes('scout.manage'),
      } as T;
    }

    if (pathname === '/api/signal/workspace') {
      return {
        migrationPending: false,
        organizationId: orgId,
        workspaceId: wsId,
        sources: [],
        rules: [],
        events: [],
        alerts: [],
        history: [],
        canManageRules: session.permissions.includes('signal.manage_rules'),
        canTriage: session.permissions.includes('signal.triage'),
      } as T;
    }

    if (pathname === '/api/pulse/workspace') {
      return {
        migrationPending: false,
        organizationId: orgId,
        workspaceId: wsId,
        datasets: [],
        kpis: [],
        snapshots: [],
        trends: [],
        dashboards: [],
        reports: [],
        categoryBreakdowns: [],
        canManage: session.permissions.includes('pulse.manage'),
      } as T;
    }

    if (pathname === '/api/billing/workspace') {
      return {
        migrationPending: false,
        organizationId: orgId,
        organizationName: session.activeOrganization?.name ?? '',
        plans: [],
        subscription: null,
        entitlements: {},
        usage: null,
        usageHistory: [],
        invoices: [],
        auditLogs: [],
        providerStatus: { stripeConfigured: false, razorpayConfigured: false },
        canManageBilling: session.permissions.includes('billing.manage'),
      } as T;
    }

    if (pathname === '/api/org-admin/workspace') {
      const overview = orgId ? await buildBrowserOrgOverview(orgId) : null;
      return {
        migrationPending: false,
        organization: overview?.organization ?? session.activeOrganization,
        workspaces: overview?.workspaces ?? session.workspaces,
        members: overview?.members ?? [],
        invitations: overview?.invitations ?? [],
        departments: [],
        teams: [],
        integrations: [],
        rolesCatalog: [],
        auditLogs: [],
        canManageOrg: session.permissions.includes('org.manage'),
        canInviteMembers: session.permissions.includes('members.invite'),
        canManageRoles: session.permissions.includes('members.manage_roles'),
      } as T;
    }
  }

  throw new ClientApiError(
    503,
    'SERVER_RUNTIME_REQUIRED',
    'This server-side AI/automation action requires the Slate AI Node.js server (`npm start`, entry: `server.mjs`). Your Supabase account, workspace, and dashboard data remain active.',
  );
}
