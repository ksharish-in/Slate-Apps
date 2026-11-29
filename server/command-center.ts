/**
 * Server-side Command Center data loader & global tenant search backed by Supabase.
 * Every query is executed via the authenticated user's RLS-scoped Supabase client
 * AND explicitly filtered by organization_id and workspace_id.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { requireOrganizationAccess } from '../lib/supabase/auth';
import { normalizeSupabaseError } from '../lib/supabase/errors';
import type { Database, TableRow } from '../lib/supabase/types';

export interface CommandCenterPayload {
  organizationId: string;
  workspaceId: string | null;
  migrationPending: boolean;
  allowDevDemoSeed: boolean;
  hasAnyData: boolean;
  hasDemoData: boolean;
  briefing: TableRow<'command_briefings'> | null;
  metrics: TableRow<'business_metrics'>[];
  approvals: TableRow<'approval_requests'>[];
  alerts: TableRow<'priority_alerts'>[];
  workflows: TableRow<'workspace_workflows'>[];
  agentActivities: TableRow<'business_activities'>[];
  businessActivities: TableRow<'business_activities'>[];
  documents: TableRow<'workspace_documents'>[];
  discoveries: TableRow<'research_discoveries'>[];
  tasks: TableRow<'workspace_tasks'>[];
  notifications: TableRow<'user_notifications'>[];
}

export interface GlobalSearchResultItem {
  id: string;
  type: 'document' | 'discovery' | 'alert' | 'workflow' | 'task' | 'approval';
  title: string;
  subtitle: string;
  targetPath: string;
  isDemo: boolean;
}

function isMissingTableError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    /relation .* does not exist|Could not find the table/i.test(err.message ?? '')
  );
}

export async function loadCommandCenterData(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  requestedWorkspaceId?: string | null,
): Promise<CommandCenterPayload> {
  const access = await requireOrganizationAccess(supabase, { organizationId });
  const allowDevDemoSeed = process.env.NODE_ENV !== 'production';

  // Resolve authoritative workspace belonging to this organization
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
      allowDevDemoSeed,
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
      .limit(25),
    supabase
      .from('user_notifications')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('user_id', access.user.id)
      .order('created_at', { ascending: false })
      .limit(15),
  ]);

  const errors = [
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
  ].filter(Boolean);

  if (errors.some((e) => isMissingTableError(e))) {
    return {
      organizationId,
      workspaceId,
      migrationPending: true,
      allowDevDemoSeed,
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

  if (errors[0]) {
    throw normalizeSupabaseError(errors[0]);
  }

  const allActivities = activitiesRes.data ?? [];
  const agentActivities = allActivities.filter((a) => a.actor_type === 'agent');
  const businessActivities = allActivities;

  const briefing = briefingRes.data ?? null;
  const metrics = metricsRes.data ?? [];
  const approvals = approvalsRes.data ?? [];
  const alerts = alertsRes.data ?? [];
  const workflows = workflowsRes.data ?? [];
  const documents = docsRes.data ?? [];
  const discoveries = discoveriesRes.data ?? [];
  const tasks = tasksRes.data ?? [];
  const notifications = notificationsRes.data ?? [];

  const hasAnyData = Boolean(
    briefing ||
      metrics.length ||
      approvals.length ||
      alerts.length ||
      workflows.length ||
      allActivities.length ||
      documents.length ||
      discoveries.length ||
      tasks.length,
  );

  const hasDemoData = Boolean(
    briefing?.is_demo ||
      metrics.some((r) => r.is_demo) ||
      approvals.some((r) => r.is_demo) ||
      alerts.some((r) => r.is_demo) ||
      workflows.some((r) => r.is_demo) ||
      allActivities.some((r) => r.is_demo) ||
      documents.some((r) => r.is_demo) ||
      discoveries.some((r) => r.is_demo) ||
      tasks.some((r) => r.is_demo),
  );

  return {
    organizationId,
    workspaceId,
    migrationPending: false,
    allowDevDemoSeed,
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
 * Executes parameterized tenant-scoped search across Command Center records.
 */
export async function searchWorkspaceRecords(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  query: string,
  workspaceId?: string | null,
): Promise<GlobalSearchResultItem[]> {
  await requireOrganizationAccess(supabase, { organizationId });
  const trimmed = query.trim();
  if (trimmed.length < 2) {
    return [];
  }

  // Escape wildcard characters for safe ILIKE pattern
  const escaped = trimmed.replace(/[%_\\]/g, (ch) => `\\${ch}`);
  const pattern = `%${escaped}%`;

  const applyScope = <T extends { eq: (col: string, val: string) => T }>(builder: T): T => {
    const scoped = builder.eq('organization_id', organizationId);
    return workspaceId ? scoped.eq('workspace_id', workspaceId) : scoped;
  };

  const [docs, discoveries, alerts, workflows, tasks, approvals] = await Promise.all([
    applyScope(
      supabase
        .from('workspace_documents')
        .select('id, title, collection_name, file_type, is_demo')
        .ilike('title', pattern)
        .limit(5),
    ),
    applyScope(
      supabase
        .from('research_discoveries')
        .select('id, title, source_domain, category, is_demo')
        .ilike('title', pattern)
        .limit(5),
    ),
    applyScope(
      supabase
        .from('priority_alerts')
        .select('id, title, severity, source_module, is_demo')
        .ilike('title', pattern)
        .limit(5),
    ),
    applyScope(
      supabase
        .from('workspace_workflows')
        .select('id, name, trigger_label, is_demo')
        .ilike('name', pattern)
        .limit(5),
    ),
    applyScope(
      supabase
        .from('workspace_tasks')
        .select('id, title, status, priority, is_demo')
        .ilike('title', pattern)
        .limit(5),
    ),
    applyScope(
      supabase
        .from('approval_requests')
        .select('id, title, module, status, is_demo')
        .ilike('title', pattern)
        .limit(5),
    ),
  ]);

  const results: GlobalSearchResultItem[] = [];

  for (const d of docs.data ?? []) {
    results.push({
      id: d.id,
      type: 'document',
      title: d.title,
      subtitle: `${d.collection_name} · ${d.file_type}`,
      targetPath: '/command-center/vault',
      isDemo: d.is_demo,
    });
  }
  for (const r of discoveries.data ?? []) {
    results.push({
      id: r.id,
      type: 'discovery',
      title: r.title,
      subtitle: `${r.category} · ${r.source_domain}`,
      targetPath: '/command-center/scout',
      isDemo: r.is_demo,
    });
  }
  for (const a of alerts.data ?? []) {
    results.push({
      id: a.id,
      type: 'alert',
      title: a.title,
      subtitle: `${a.severity} alert · ${a.source_module}`,
      targetPath: '/command-center/signal',
      isDemo: a.is_demo,
    });
  }
  for (const w of workflows.data ?? []) {
    results.push({
      id: w.id,
      type: 'workflow',
      title: w.name,
      subtitle: w.trigger_label,
      targetPath: '/command-center/flow',
      isDemo: w.is_demo,
    });
  }
  for (const t of tasks.data ?? []) {
    results.push({
      id: t.id,
      type: 'task',
      title: t.title,
      subtitle: `${t.priority} priority · ${t.status}`,
      targetPath: '/command-center/tasks',
      isDemo: t.is_demo,
    });
  }
  for (const ap of approvals.data ?? []) {
    results.push({
      id: ap.id,
      type: 'approval',
      title: ap.title,
      subtitle: `${ap.module} · ${ap.status}`,
      targetPath: '/command-center/approvals',
      isDemo: ap.is_demo,
    });
  }

  return results;
}
