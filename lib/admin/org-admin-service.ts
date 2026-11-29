/**
 * Server-Only Organization Administration Service.
 * Covers: Departments, Teams & Membership, Roles & Permissions Catalog,
 * Organization Integrations, Audit History, and unified Org Admin bootstrap.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { isMigrationPendingError } from '../bi/usage';
import { loadBillingWorkspace } from '../billing/service';
import type {
  OrgAdminPayload,
  OrgAuditLogRecord,
  OrgDepartmentRecord,
  OrgIntegrationRecord,
  OrgTeamRecord,
  RolePermissionCatalogItem,
} from '../billing/types';
import type { Database } from '../supabase/types';

export async function recordOrgAuditLog(params: {
  supabase: SupabaseClient;
  organizationId: string;
  actorUserId: string | null;
  actorLabel: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await params.supabase.from('organization_audit_logs').insert({
      organization_id: params.organizationId,
      actor_user_id: params.actorUserId,
      actor_label: params.actorLabel,
      action: params.action,
      resource_type: params.resourceType,
      resource_id: params.resourceId ?? null,
      summary: params.summary,
      metadata_json: params.metadata ?? {},
    });
  } catch {
    // Non-fatal if migration pending
  }
}

export async function loadOrgAdminPayload(
  supabase: SupabaseClient<Database>,
  organizationId: string,
): Promise<OrgAdminPayload> {
  const db = supabase as unknown as SupabaseClient;

  const [orgRes, deptRes, teamsRes, teamMemRes, rolesRes, rolePermRes, intRes, auditRes, billing] =
    await Promise.all([
      db
        .from('organizations')
        .select('id, name, slug, account_type, plan_tier, status')
        .eq('id', organizationId)
        .single(),
      db
        .from('departments')
        .select('*')
        .eq('organization_id', organizationId)
        .order('name', { ascending: true }),
      db
        .from('teams')
        .select('*')
        .eq('organization_id', organizationId)
        .order('name', { ascending: true }),
      db.from('team_members').select('team_id, user_id').eq('organization_id', organizationId),
      db.from('roles').select('id, key, name, description, is_system').order('key', { ascending: true }),
      db.from('role_permissions').select('role_id, permissions!inner(key)'),
      db
        .from('organization_integrations')
        .select('*')
        .eq('organization_id', organizationId)
        .order('display_name', { ascending: true }),
      db
        .from('organization_audit_logs')
        .select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false })
        .limit(40),
      loadBillingWorkspace(supabase, organizationId),
    ]);

  const migrationPending =
    billing.migrationPending ||
    Boolean(deptRes.error && isMigrationPendingError(deptRes.error)) ||
    Boolean(intRes.error && isMigrationPendingError(intRes.error));

  const orgRow = (orgRes.data ?? {}) as Record<string, unknown>;

  // Map teams & member counts
  const teamMembersMap = new Map<string, string[]>();
  if (!teamMemRes.error && Array.isArray(teamMemRes.data)) {
    for (const tm of teamMemRes.data as Array<Record<string, unknown>>) {
      const tid = String(tm.team_id);
      const list = teamMembersMap.get(tid) ?? [];
      list.push(String(tm.user_id));
      teamMembersMap.set(tid, list);
    }
  }

  const rawDepts = (!deptRes.error && Array.isArray(deptRes.data)
    ? deptRes.data
    : []) as Array<Record<string, unknown>>;
  const deptNameById = new Map<string, string>(
    rawDepts.map((d) => [String(d.id), String(d.name)]),
  );

  const rawTeams = (!teamsRes.error && Array.isArray(teamsRes.data)
    ? teamsRes.data
    : []) as Array<Record<string, unknown>>;

  const teamsCountByDept = new Map<string, number>();
  const teams: OrgTeamRecord[] = rawTeams.map((t) => {
    const id = String(t.id);
    const deptId = (t.department_id as string | null) ?? null;
    if (deptId) {
      teamsCountByDept.set(deptId, (teamsCountByDept.get(deptId) ?? 0) + 1);
    }
    const members = teamMembersMap.get(id) ?? [];
    return {
      id,
      organizationId: String(t.organization_id),
      workspaceId: (t.workspace_id as string | null) ?? null,
      departmentId: deptId,
      departmentName: deptId ? (deptNameById.get(deptId) ?? null) : null,
      name: String(t.name),
      description: (t.description as string | null) ?? null,
      memberCount: members.length,
      memberUserIds: members,
      createdAt: String(t.created_at),
    };
  });

  const departments: OrgDepartmentRecord[] = rawDepts.map((d) => {
    const id = String(d.id);
    return {
      id,
      organizationId: String(d.organization_id),
      name: String(d.name),
      code: String(d.code),
      description: (d.description as string | null) ?? null,
      leadName: (d.lead_name as string | null) ?? null,
      teamsCount: teamsCountByDept.get(id) ?? 0,
      createdAt: String(d.created_at),
    };
  });

  const permsByRole = new Map<string, string[]>();
  if (!rolePermRes.error && Array.isArray(rolePermRes.data)) {
    for (const rp of rolePermRes.data as Array<Record<string, unknown>>) {
      const roleId = String(rp.role_id);
      const joined = rp.permissions as { key?: string } | Array<{ key?: string }> | null;
      const key = Array.isArray(joined) ? joined[0]?.key : joined?.key;
      if (key) {
        const list = permsByRole.get(roleId) ?? [];
        list.push(key);
        permsByRole.set(roleId, list);
      }
    }
  }

  const rolesCatalog: RolePermissionCatalogItem[] = (
    (!rolesRes.error && Array.isArray(rolesRes.data) ? rolesRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((r) => {
    const id = String(r.id);
    return {
      id,
      key: String(r.key),
      name: String(r.name),
      description: String(r.description ?? ''),
      isSystem: Boolean(r.is_system),
      permissions: (permsByRole.get(id) ?? []).sort(),
    };
  });

  const integrations: OrgIntegrationRecord[] = (
    (!intRes.error && Array.isArray(intRes.data) ? intRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((i) => ({
    id: String(i.id),
    organizationId: String(i.organization_id),
    integrationKey: String(i.integration_key),
    displayName: String(i.display_name),
    category: (i.category as OrgIntegrationRecord['category']) ?? 'webhook',
    status: (i.status as OrgIntegrationRecord['status']) ?? 'unconfigured',
    endpointHost: (i.endpoint_host as string | null) ?? null,
    configSummary: (i.config_summary_json as Record<string, unknown> | null) ?? {},
    lastCheckedAt: (i.last_checked_at as string | null) ?? null,
    lastError: (i.last_error as string | null) ?? null,
    updatedAt: String(i.updated_at),
  }));

  const auditLogs: OrgAuditLogRecord[] = (
    (!auditRes.error && Array.isArray(auditRes.data) ? auditRes.data : []) as Array<
      Record<string, unknown>
    >
  ).map((a) => ({
    id: String(a.id),
    organizationId: String(a.organization_id),
    actorUserId: (a.actor_user_id as string | null) ?? null,
    actorLabel: String(a.actor_label ?? 'System'),
    action: String(a.action),
    resourceType: String(a.resource_type),
    resourceId: (a.resource_id as string | null) ?? null,
    summary: String(a.summary),
    metadata: (a.metadata_json as Record<string, unknown> | null) ?? {},
    createdAt: String(a.created_at),
  }));

  return {
    migrationPending,
    organization: {
      id: String(orgRow.id ?? organizationId),
      name: String(orgRow.name ?? 'Organization'),
      slug: String(orgRow.slug ?? ''),
      accountType: String(orgRow.account_type ?? 'business'),
      planTier: String(orgRow.plan_tier ?? 'starter'),
      status: String(orgRow.status ?? 'active'),
    },
    departments,
    teams,
    rolesCatalog,
    integrations,
    auditLogs,
    billing,
  };
}

export async function createOrgDepartment(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  userId: string;
  actorLabel: string;
  name: string;
  code: string;
  description?: string | null;
  leadName?: string | null;
}): Promise<OrgDepartmentRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('departments')
    .insert({
      organization_id: params.organizationId,
      name: params.name,
      code: params.code.toUpperCase(),
      description: params.description ?? null,
      lead_name: params.leadName ?? null,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to create department.');
  }

  await recordOrgAuditLog({
    supabase: db,
    organizationId: params.organizationId,
    actorUserId: params.userId,
    actorLabel: params.actorLabel,
    action: 'department.created',
    resourceType: 'department',
    resourceId: String(data.id),
    summary: `Created department "${params.name}" (${params.code.toUpperCase()}).`,
  });

  return {
    id: String(data.id),
    organizationId: String(data.organization_id),
    name: String(data.name),
    code: String(data.code),
    description: (data.description as string | null) ?? null,
    leadName: (data.lead_name as string | null) ?? null,
    teamsCount: 0,
    createdAt: String(data.created_at),
  };
}

export async function createOrgTeam(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId?: string | null;
  departmentId?: string | null;
  userId: string;
  actorLabel: string;
  name: string;
  description?: string | null;
}): Promise<OrgTeamRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('teams')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId ?? null,
      department_id: params.departmentId ?? null,
      name: params.name,
      description: params.description ?? null,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to create team.');
  }

  await recordOrgAuditLog({
    supabase: db,
    organizationId: params.organizationId,
    actorUserId: params.userId,
    actorLabel: params.actorLabel,
    action: 'team.created',
    resourceType: 'team',
    resourceId: String(data.id),
    summary: `Created team "${params.name}".`,
  });

  return {
    id: String(data.id),
    organizationId: String(data.organization_id),
    workspaceId: (data.workspace_id as string | null) ?? null,
    departmentId: (data.department_id as string | null) ?? null,
    departmentName: null,
    name: String(data.name),
    description: (data.description as string | null) ?? null,
    memberCount: 0,
    memberUserIds: [],
    createdAt: String(data.created_at),
  };
}

export async function upsertOrgIntegration(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  userId: string;
  actorLabel: string;
  integrationKey: string;
  displayName: string;
  category: OrgIntegrationRecord['category'];
  status: OrgIntegrationRecord['status'];
  endpointHost?: string | null;
  configSummary?: Record<string, unknown>;
}): Promise<OrgIntegrationRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const now = new Date().toISOString();
  const { data, error } = await db
    .from('organization_integrations')
    .upsert(
      {
        organization_id: params.organizationId,
        integration_key: params.integrationKey.toLowerCase(),
        display_name: params.displayName,
        category: params.category,
        status: params.status,
        endpoint_host: params.endpointHost ?? null,
        config_summary_json: params.configSummary ?? {},
        last_checked_at: now,
        updated_by: params.userId,
        updated_at: now,
      },
      { onConflict: 'organization_id,integration_key' },
    )
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to save integration.');
  }

  await recordOrgAuditLog({
    supabase: db,
    organizationId: params.organizationId,
    actorUserId: params.userId,
    actorLabel: params.actorLabel,
    action: 'integration.updated',
    resourceType: 'integration',
    resourceId: String(data.id),
    summary: `Updated integration "${params.displayName}" status to ${params.status}.`,
  });

  return {
    id: String(data.id),
    organizationId: String(data.organization_id),
    integrationKey: String(data.integration_key),
    displayName: String(data.display_name),
    category: data.category as OrgIntegrationRecord['category'],
    status: data.status as OrgIntegrationRecord['status'],
    endpointHost: (data.endpoint_host as string | null) ?? null,
    configSummary: (data.config_summary_json as Record<string, unknown> | null) ?? {},
    lastCheckedAt: (data.last_checked_at as string | null) ?? null,
    lastError: (data.last_error as string | null) ?? null,
    updatedAt: String(data.updated_at),
  };
}
