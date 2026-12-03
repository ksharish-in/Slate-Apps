/**
 * Tenant-aware Supabase-backed section views for all Slate AI primary & secondary routes:
 * - Ask Slate (live workspace record query interface)
 * - AI Agents (agent execution log)
 * - Slate Vault (documents repository table)
 * - Slate Scout (research discoveries table)
 * - Slate Signal (priority alerts triage queue)
 * - Slate Pulse (KPI metrics & daily briefing)
 * - Slate Flow (active workflows table)
 * - Slate Verify & Approvals (approval governance queue)
 * - Tasks (full CRUD: create + toggle open/in_progress/completed persisted to Supabase)
 * - Reports (executive briefing + metrics summary)
 * - Integrations (RBAC-gated org.manage surface)
 * - Settings (preserves WorkspacesPanel & MembersPanel)
 */

import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  Lock,
  Plus,
  X,
} from 'lucide-react';
import type { NavRouteItem } from '../../../lib/supabase/navigation';
import type { TableRow } from '../../../lib/supabase/types';
import type { CommandCenterPayload } from '../../../server/command-center';
import type { OrganizationOverviewPayload } from '../../../server/session-context';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import {
  BusinessMetricsStrip,
  DailyBriefingWidget,
  formatRelativeTime,
  PendingApprovalsWidget,
} from '../widgets/CommandCenterWidgets';
import { DashboardWidget, DevDemoTag } from '../widgets/DashboardWidget';
import { OrganizationAdminWorkspace, type OrgAdminTab } from '../admin/OrganizationAdminWorkspace';
import { PlatformSuperAdminWorkspace } from '../admin/PlatformSuperAdminWorkspace';
import { AiAgentsWorkspace } from '../agents/AiAgentsWorkspace';
import { AskSlateWorkspace } from '../ask-slate/AskSlateWorkspace';
import { SlateFlowWorkspace } from '../flow/SlateFlowWorkspace';
import { SlatePulseWorkspace } from '../pulse/SlatePulseWorkspace';
import { SlateScoutWorkspace } from '../scout/SlateScoutWorkspace';
import { SlateSignalWorkspace } from '../signal/SlateSignalWorkspace';
import { SlateVaultWorkspace } from '../vault/SlateVaultWorkspace';
import { SlateVerifyWorkspace } from '../verify/SlateVerifyWorkspace';

/* -------------------------------------------------------------------------- */
/* Access Restricted Screen (Server-Verified RBAC Guard)                      */
/* -------------------------------------------------------------------------- */

export function AccessRestrictedView({
  route,
  roleName,
  onReturnOverview,
}: {
  route: NavRouteItem;
  roleName: string;
  onReturnOverview: () => void;
}) {
  return (
    <div className="mx-auto max-w-xl py-12">
      <div className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex items-start gap-3.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
            <Lock className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="space-y-2">
            <h1 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
              Access restricted — {route.label}
            </h1>
            <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
              {route.platformAdminOnly ? (
                <>
                  Platform Super Administration is strictly separated from organization-level roles (
                  <span className="font-medium">{roleName}</span>). Access is authorized exclusively
                  on the server via the platform administrators registry.
                </>
              ) : (
                <>
                  Your current organization role (<span className="font-medium">{roleName}</span>)
                  does not include the{' '}
                  <code className="font-mono text-xs">{route.requiredPermission}</code> permission
                  required to access {route.label}. Contact an organization Owner or Admin to
                  request elevated access.
                </>
              )}
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={onReturnOverview}
                className="inline-flex h-9 items-center rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E]"
              >
                Return to Overview
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Section Page Header                                                        */
/* -------------------------------------------------------------------------- */

function SectionHeader({
  route,
  hasDemoData,
  rightSlot,
}: {
  route: NavRouteItem;
  hasDemoData?: boolean;
  rightSlot?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            {route.label}
          </h1>
          {hasDemoData && <DevDemoTag label="Includes dev demo data" />}
        </div>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{route.description}</p>
      </div>
      {rightSlot}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Tasks Management View (Full Create + Status Persistence)                   */
/* -------------------------------------------------------------------------- */

function TasksView({
  route,
  organizationId,
  workspaceId,
  tasks,
  canCreateTask,
  onTaskChanged,
}: {
  route: NavRouteItem;
  organizationId: string;
  workspaceId: string | null;
  tasks: TableRow<'workspace_tasks'>[];
  canCreateTask: boolean;
  onTaskChanged: () => Promise<void>;
}) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<'high' | 'medium' | 'low'>('medium');
  const [moduleKey, setModuleKey] = useState<'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify'>('core');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || title.trim().length < 2) return;
    setError(null);
    setCreating(true);
    try {
      await slateApi.createTask(organizationId, {
        workspaceId,
        title: title.trim(),
        priority,
        module: moduleKey,
      });
      setTitle('');
      await onTaskChanged();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create task.');
    } finally {
      setCreating(false);
    }
  };

  const handleCycleStatus = async (task: TableRow<'workspace_tasks'>) => {
    const nextStatus: 'open' | 'in_progress' | 'completed' =
      task.status === 'open'
        ? 'in_progress'
        : task.status === 'in_progress'
          ? 'completed'
          : 'open';
    setError(null);
    setBusyId(task.id);
    try {
      await slateApi.updateTaskStatus(organizationId, task.id, nextStatus);
      await onTaskChanged();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update task status.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader route={route} hasDemoData={tasks.some((t) => t.is_demo)} />

      {error && <FeedbackBanner variant="error" message={error} />}

      {canCreateTask && workspaceId ? (
        <form
          id="create-task-form"
          onSubmit={handleCreate}
          className="scroll-mt-20 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
        >
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1 space-y-1">
              <label htmlFor="new-task-title" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                New workspace task
              </label>
              <input
                id="new-task-title"
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Review vendor SOC 2 report in Slate Vault"
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-base sm:text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div className="w-32 space-y-1">
              <label htmlFor="new-task-module" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Module
              </label>
              <select
                id="new-task-module"
                value={moduleKey}
                onChange={(e) =>
                  setModuleKey(
                    e.target.value as 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify',
                  )
                }
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="core">Core</option>
                <option value="vault">Vault</option>
                <option value="scout">Scout</option>
                <option value="signal">Signal</option>
                <option value="pulse">Pulse</option>
                <option value="flow">Flow</option>
                <option value="verify">Verify</option>
              </select>
            </div>

            <div className="w-28 space-y-1">
              <label htmlFor="new-task-priority" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Priority
              </label>
              <select
                id="new-task-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'high' | 'medium' | 'low')}
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={creating}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {creating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Add task</span>
            </button>
          </div>
        </form>
      ) : (
        <FeedbackBanner
          variant="info"
          message="Your current role has read-only access to workspace tasks. Contact an organization Owner or Admin if you need permission to create or update tasks."
        />
      )}

      <DashboardWidget
        title="Workspace tasks"
        count={tasks.length}
        isDemo={tasks.some((t) => t.is_demo)}
        isEmpty={tasks.length === 0}
        emptyTitle="No tasks yet"
        emptyMessage="Create a workspace task above to track reviews, onboarding items, and follow-ups."
        noPadding={tasks.length > 0}
      >
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {tasks.map((task) => {
            const isBusy = busyId === task.id;
            const StatusIcon =
              task.status === 'completed'
                ? CheckCircle2
                : task.status === 'in_progress'
                  ? Clock
                  : Circle;
            return (
              <li key={task.id} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="flex min-w-0 items-start gap-3">
                  <button
                    type="button"
                    disabled={!canCreateTask || isBusy}
                    onClick={() => void handleCycleStatus(task)}
                    title="Cycle task status (Open -> In Progress -> Completed)"
                    className="mt-0.5 text-zinc-500 hover:text-[#4B6E10] disabled:opacity-50 dark:text-zinc-400 dark:hover:text-[#86BC25]"
                  >
                    {isBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <StatusIcon
                        className={`h-4 w-4 ${
                          task.status === 'completed'
                            ? 'text-[#4B6E10] dark:text-[#86BC25]'
                            : task.status === 'in_progress'
                              ? 'text-amber-600 dark:text-amber-400'
                              : ''
                        }`}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p
                        className={`text-sm font-medium ${
                          task.status === 'completed'
                            ? 'line-through text-zinc-400 dark:text-zinc-500'
                            : 'text-zinc-900 dark:text-zinc-100'
                        }`}
                      >
                        {task.title}
                      </p>
                      {task.is_demo && <DevDemoTag label="Demo" />}
                    </div>
                    <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono uppercase">{task.module}</span> · {task.priority} priority ·{' '}
                      {task.status.replace('_', ' ')}
                      {task.due_date ? ` · Due ${task.due_date}` : ''}
                    </p>
                  </div>
                </div>
                <span className="font-mono text-[11px] text-zinc-400 tabular-nums shrink-0">
                  {formatRelativeTime(task.created_at)}
                </span>
              </li>
            );
          })}
        </ul>
      </DashboardWidget>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main Section Dispatcher                                                    */
/* -------------------------------------------------------------------------- */

const VALID_ORG_ADMIN_TABS: ReadonlySet<OrgAdminTab> = new Set([
  'subscription',
  'usage',
  'members',
  'teams',
  'roles',
  'workspaces',
  'integrations',
  'audit',
]);

function resolveOrgAdminTab(requested: string | null | undefined, fallback: OrgAdminTab): OrgAdminTab {
  if (requested && VALID_ORG_ADMIN_TABS.has(requested as OrgAdminTab)) {
    return requested as OrgAdminTab;
  }
  return fallback;
}

export function SectionView({
  route,
  requestedTab,
  navigationId,
  organizationId,
  organizationName,
  workspaceId,
  workspaceName,
  currentUserId,
  permissions,
  isPlatformAdmin = false,
  data,
  overview,
  loading,
  canDecideApprovals,
  canTriageAlerts,
  canCreateTask,
  canManageWorkspaces,
  canInvite,
  canManageRoles,
  busyApprovalId,
  busyAlertId,
  onDecideApproval,
  onUpdateAlertStatus,
  onTaskChanged,
  onOverviewUpdated,
  onSelectWorkspace,
}: {
  route: NavRouteItem;
  requestedTab?: string | null;
  navigationId?: number;
  organizationId: string;
  organizationName: string;
  workspaceId: string | null;
  workspaceName: string;
  currentUserId: string;
  permissions: ReadonlyArray<string>;
  isPlatformAdmin?: boolean;
  data: CommandCenterPayload | null;
  overview: OrganizationOverviewPayload | null;
  loading: boolean;
  canDecideApprovals: boolean;
  canTriageAlerts: boolean;
  canCreateTask: boolean;
  canManageWorkspaces: boolean;
  canInvite: boolean;
  canManageRoles: boolean;
  busyApprovalId: string | null;
  busyAlertId: string | null;
  onDecideApproval: (id: string, decision: 'approved' | 'rejected') => Promise<void>;
  onUpdateAlertStatus: (id: string, status: 'acknowledged' | 'resolved') => Promise<void>;
  onTaskChanged: () => Promise<void>;
  onOverviewUpdated: (next: OrganizationOverviewPayload) => void;
  onSelectWorkspace: (workspaceId: string) => Promise<void>;
}) {
  switch (route.id) {
    case 'ask-slate':
      return (
        <AskSlateWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          currentUserId={currentUserId}
          permissions={permissions}
          navigationId={navigationId}
          onWorkspaceMutated={onTaskChanged}
        />
      );

    case 'ai-agents':
      return (
        <AiAgentsWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
          onWorkspaceMutated={onTaskChanged}
        />
      );

    case 'vault':
      return (
        <SlateVaultWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
        />
      );

    case 'scout':
      return (
        <SlateScoutWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
          onWorkspaceMutated={onTaskChanged}
        />
      );

    case 'signal':
      return (
        <SlateSignalWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
          onWorkspaceMutated={onTaskChanged}
        />
      );

    case 'pulse':
      return (
        <SlatePulseWorkspace
          key="pulse"
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
          onWorkspaceMutated={onTaskChanged}
        />
      );

    case 'reports':
      return (
        <div className="space-y-6">
          <SectionHeader route={route} hasDemoData={data?.hasDemoData} />
          <BusinessMetricsStrip metrics={data?.metrics ?? []} loading={loading} />
          <DailyBriefingWidget briefing={data?.briefing ?? null} loading={loading} />
          <SlatePulseWorkspace
            key="reports"
            organizationName={organizationName}
            workspaceName={workspaceName}
            permissions={permissions}
            initialTab="reports"
            onWorkspaceMutated={onTaskChanged}
          />
        </div>
      );

    case 'flow':
      return (
        <SlateFlowWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
          onWorkspaceMutated={onTaskChanged}
        />
      );

    case 'verify':
      return (
        <SlateVerifyWorkspace
          organizationName={organizationName}
          workspaceName={workspaceName}
          permissions={permissions}
        />
      );

    case 'approvals': {
      const allApprovals = data?.approvals ?? [];
      const history = allApprovals.filter((a) => a.status !== 'pending');
      return (
        <div className="space-y-6">
          <SectionHeader route={route} hasDemoData={allApprovals.some((a) => a.is_demo)} />
          <PendingApprovalsWidget
            approvals={allApprovals}
            loading={loading}
            canDecide={canDecideApprovals}
            busyId={busyApprovalId}
            onDecide={onDecideApproval}
          />
          {history.length > 0 && (
            <DashboardWidget
              title="Decision history"
              count={history.length}
              noPadding
            >
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {history.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-4 px-5 py-3 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                        {item.title}
                      </p>
                      <p className="text-zinc-500 dark:text-zinc-400">
                        {item.module} · Requested by {item.requested_by_name}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 font-mono uppercase shrink-0 ${
                        item.status === 'approved'
                          ? 'text-[#4B6E10] dark:text-[#86BC25]'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {item.status === 'approved' ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {item.status}
                    </span>
                  </li>
                ))}
              </ul>
            </DashboardWidget>
          )}
        </div>
      );
    }

    case 'tasks':
      return (
        <TasksView
          route={route}
          organizationId={organizationId}
          workspaceId={workspaceId}
          tasks={data?.tasks ?? []}
          canCreateTask={canCreateTask}
          onTaskChanged={onTaskChanged}
        />
      );

    case 'integrations':
      return (
        <OrganizationAdminWorkspace
          key="integrations"
          initialTab={resolveOrgAdminTab(requestedTab, 'integrations')}
          overview={overview}
          currentUserId={currentUserId}
          activeWorkspaceId={workspaceId}
          permissions={permissions}
          canManageWorkspaces={canManageWorkspaces}
          canInvite={canInvite}
          canManageRoles={canManageRoles}
          onOverviewUpdated={onOverviewUpdated}
          onSelectWorkspace={onSelectWorkspace}
        />
      );

    case 'billing':
      return (
        <OrganizationAdminWorkspace
          key="billing"
          initialTab={resolveOrgAdminTab(requestedTab, 'subscription')}
          overview={overview}
          currentUserId={currentUserId}
          activeWorkspaceId={workspaceId}
          permissions={permissions}
          canManageWorkspaces={canManageWorkspaces}
          canInvite={canInvite}
          canManageRoles={canManageRoles}
          onOverviewUpdated={onOverviewUpdated}
          onSelectWorkspace={onSelectWorkspace}
        />
      );

    case 'settings':
      return (
        <OrganizationAdminWorkspace
          key="settings"
          initialTab={resolveOrgAdminTab(requestedTab, 'members')}
          overview={overview}
          currentUserId={currentUserId}
          activeWorkspaceId={workspaceId}
          permissions={permissions}
          canManageWorkspaces={canManageWorkspaces}
          canInvite={canInvite}
          canManageRoles={canManageRoles}
          onOverviewUpdated={onOverviewUpdated}
          onSelectWorkspace={onSelectWorkspace}
        />
      );

    case 'platform-admin':
      if (!isPlatformAdmin) {
        return null;
      }
      return <PlatformSuperAdminWorkspace />;

    default:
      return null;
  }
}
