/**
 * Modular, reusable Command Center dashboard widgets sourced directly from Supabase.
 * Covers all 10 required Command Center sections:
 * 1. Welcome section
 * 2. Daily business briefing
 * 3. Business activity
 * 4. Pending approvals
 * 5. Active workflows
 * 6. Agent activity
 * 7. Priority alerts
 * 8. Recent documents
 * 9. Research discoveries
 * 10. Business metrics
 * Plus a practical onboarding empty state for new organizations.
 */

import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Check,
  CheckCircle2,
  Compass,
  Database,
  FileText,
  FlaskConical,
  GitBranch,
  Info,
  Loader2,
  Minus,
  PauseCircle,
  PlayCircle,
  Sparkles,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import type { TableRow } from '../../../lib/supabase/types';
import type { CommandCenterPayload } from '../../../server/command-center';
import type {
  SessionOrganizationSummary,
  SessionWorkspaceSummary,
} from '../../../server/session-context';
import { DashboardWidget, DevDemoTag } from './DashboardWidget';

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const minutes = Math.max(0, Math.floor(diffMs / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/* -------------------------------------------------------------------------- */
/* 1. Welcome Section                                                         */
/* -------------------------------------------------------------------------- */

export function WelcomeSection({
  userName,
  organization,
  workspace,
  data,
  canManageOrg,
  seedingDemo,
  clearingDemo,
  onSeedDemo,
  onClearDemo,
  onNavigate,
}: {
  userName: string;
  organization: SessionOrganizationSummary;
  workspace: SessionWorkspaceSummary | null;
  data: CommandCenterPayload | null;
  canManageOrg: boolean;
  seedingDemo: boolean;
  clearingDemo: boolean;
  onSeedDemo: () => Promise<void>;
  onClearDemo: () => Promise<void>;
  onNavigate: (path: string) => void;
}) {
  const firstName = userName.trim().split(/\s+/)[0] || 'there';
  const todayLabel = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  const pendingApprovalsCount =
    data?.approvals.filter((a) => a.status === 'pending').length ?? 0;
  const openAlertsCount =
    data?.alerts.filter((a) => a.status === 'open').length ?? 0;

  return (
    <section className="flex flex-col gap-4 border-b border-zinc-200 pb-6 dark:border-zinc-800 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span className="font-mono uppercase tracking-wider">{todayLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{organization.name}</span>
          {workspace && (
            <>
              <span aria-hidden="true">/</span>
              <span className="font-medium text-zinc-800 dark:text-zinc-200">
                {workspace.name}
              </span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{organization.roleName}</span>
          {data?.hasDemoData && <DevDemoTag label="Development demo data active" />}
        </div>

        <h1 className="text-2xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          {getGreeting()}, {firstName}
        </h1>

        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {data?.hasAnyData ? (
            <>
              <button
                type="button"
                onClick={() => onNavigate('/command-center/approvals')}
                className="font-medium text-zinc-900 underline decoration-zinc-300 underline-offset-4 transition-colors hover:text-[#4B6E10] hover:decoration-[#86BC25] dark:text-zinc-100 dark:decoration-zinc-700 dark:hover:text-[#86BC25]"
              >
                <span className="font-mono tabular-nums">{pendingApprovalsCount}</span>{' '}
                pending {pendingApprovalsCount === 1 ? 'approval' : 'approvals'}
              </button>{' '}
              and{' '}
              <button
                type="button"
                onClick={() => onNavigate('/command-center/signal')}
                className="font-medium text-zinc-900 underline decoration-zinc-300 underline-offset-4 transition-colors hover:text-[#4B6E10] hover:decoration-[#86BC25] dark:text-zinc-100 dark:decoration-zinc-700 dark:hover:text-[#86BC25]"
              >
                <span className="font-mono tabular-nums">{openAlertsCount}</span>{' '}
                open {openAlertsCount === 1 ? 'priority alert' : 'priority alerts'}
              </button>{' '}
              in this workspace.
            </>
          ) : (
            'Your tenant workspace is live and isolated via Supabase Row Level Security.'
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        {data?.hasDemoData && canManageOrg && (
          <button
            type="button"
            disabled={clearingDemo}
            onClick={() => void onClearDemo()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            {clearingDemo ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Clear demo data</span>
          </button>
        )}

        {data?.allowDevDemoSeed && !data.hasDemoData && !data.migrationPending && canManageOrg && (
          <button
            type="button"
            disabled={seedingDemo}
            onClick={() => void onSeedDemo()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap shrink-0 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {seedingDemo ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <FlaskConical className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
            )}
            <span>Load dev demo data</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => onNavigate('/command-center/ask')}
          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-3.5 text-xs font-semibold text-[#0A0C0F] transition-colors hover:bg-[#75A61E] whitespace-nowrap shrink-0"
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Ask Slate</span>
        </button>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* New Organization Useful Empty State                                        */
/* -------------------------------------------------------------------------- */

export function EmptyOrganizationState({
  organization,
  workspace,
  allowDevDemoSeed,
  canManageOrg,
  canInvite = canManageOrg,
  canCreateTask = true,
  seedingDemo,
  onSeedDemo,
  onNavigate,
}: {
  organization: SessionOrganizationSummary;
  workspace: SessionWorkspaceSummary | null;
  allowDevDemoSeed: boolean;
  canManageOrg: boolean;
  canInvite?: boolean;
  canCreateTask?: boolean;
  seedingDemo: boolean;
  onSeedDemo: () => Promise<void>;
  onNavigate: (path: string) => void;
}) {
  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-[#13161B]">
      <div className="max-w-2xl space-y-2">
        <p className="font-mono text-[11px] font-medium uppercase tracking-wider text-[#4B6E10] dark:text-[#86BC25]">
          New workspace setup
        </p>
        <h2 className="text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          {organization.name}
          {workspace ? ` / ${workspace.name}` : ''} has no intelligence records yet
        </h2>
        <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
          All Command Center briefings, alerts, approvals, documents, and metrics are scoped to
          this tenant in Supabase. Complete the initial steps below to populate your environment.
        </p>
      </div>

      <div className="mt-6 grid gap-4 md:grid-cols-3">
        <div className="flex flex-col justify-between rounded-md border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              <Users className="h-4 w-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
              <span>{canInvite ? '1. Invite your team' : '1. View team & roles'}</span>
            </div>
            <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              {canInvite
                ? 'Add analysts, reviewers, or workspace administrators with scoped RBAC roles.'
                : 'View active organization members and your assigned role permissions.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onNavigate(
                canInvite
                  ? '/command-center/settings?tab=members#invite-member'
                  : '/command-center/settings?tab=members',
              )
            }
            className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[#4B6E10] hover:underline dark:text-[#86BC25]"
          >
            <span>{canInvite ? 'Open Settings & Invite Members' : 'View Members & Roles'}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-md border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              <CheckCircle2 className="h-4 w-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
              <span>{canCreateTask ? '2. Create your first task' : '2. Review workspace tasks'}</span>
            </div>
            <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              {canCreateTask
                ? 'Track onboarding milestones, source ingestion reviews, or governance checks directly in Supabase.'
                : 'Inspect active workspace milestones and governance tasks assigned across your team.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              onNavigate(
                canCreateTask ? '/command-center/tasks#create-task-form' : '/command-center/tasks',
              )
            }
            className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[#4B6E10] hover:underline dark:text-[#86BC25]"
          >
            <span>{canCreateTask ? 'Go to Tasks' : 'View Tasks'}</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-col justify-between rounded-md border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              <FlaskConical className="h-4 w-4 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
              <span>3. Preview with dev demo data</span>
            </div>
            <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              Seed clearly labeled <code className="font-mono">is_demo = true</code> records into
              Supabase for development testing. Removable in one click.
            </p>
          </div>
          {allowDevDemoSeed && canManageOrg ? (
            <button
              type="button"
              disabled={seedingDemo}
              onClick={() => void onSeedDemo()}
              className="mt-4 inline-flex h-8 w-fit items-center gap-1.5 rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
            >
              {seedingDemo ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Load development demo data</span>
            </button>
          ) : (
            <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
              {allowDevDemoSeed
                ? 'Ask an organization owner or admin to seed development demo data.'
                : 'Demo seeding is disabled in production environments.'}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Business Metrics Strip                                                  */
/* -------------------------------------------------------------------------- */

export function BusinessMetricsStrip({
  metrics,
  loading,
}: {
  metrics: TableRow<'business_metrics'>[];
  loading?: boolean;
}) {
  if (loading) {
    return (
      <div className="grid grid-cols-1 divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-[#13161B] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="space-y-2 p-5">
            <div className="h-3 w-24 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-7 w-20 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-3 w-32 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
          </div>
        ))}
      </div>
    );
  }

  if (metrics.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Business metrics"
      className="grid grid-cols-1 divide-y divide-zinc-200 overflow-hidden rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-[#13161B] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x"
    >
      {metrics.map((metric) => {
        const TrendIcon =
          metric.delta_direction === 'up'
            ? ArrowUpRight
            : metric.delta_direction === 'down'
              ? ArrowDownRight
              : Minus;
        const trendColor =
          metric.delta_direction === 'up'
            ? 'text-[#4B6E10] dark:text-[#86BC25]'
            : metric.delta_direction === 'down'
              ? 'text-amber-700 dark:text-amber-400'
              : 'text-zinc-500 dark:text-zinc-400';

        return (
          <div key={metric.id} className="flex flex-col justify-between p-5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-zinc-500 dark:text-zinc-400">
                {metric.label}
              </span>
              {metric.is_demo && <DevDemoTag label="Demo" />}
            </div>
            <div className="mt-2 font-[var(--font-display)] text-2xl font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
              {metric.value_display}
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-xs">
              {metric.delta_label && (
                <span className={`inline-flex items-center gap-0.5 font-mono font-medium tabular-nums ${trendColor}`}>
                  <TrendIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  {metric.delta_label}
                </span>
              )}
              <span className="truncate text-zinc-500 dark:text-zinc-400">
                {metric.period_label}
              </span>
            </div>
          </div>
        );
      })}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Daily Business Briefing                                                 */
/* -------------------------------------------------------------------------- */

export function DailyBriefingWidget({
  briefing,
  loading,
  onOpenReports,
}: {
  briefing: TableRow<'command_briefings'> | null;
  loading?: boolean;
  onOpenReports?: () => void;
}) {
  const highlights = Array.isArray(briefing?.highlights)
    ? (briefing.highlights as unknown[]).filter((h): h is string => typeof h === 'string')
    : [];

  return (
    <DashboardWidget
      title="Daily business briefing"
      subtitle={
        briefing
          ? `Briefing date ${briefing.briefing_date}`
          : 'Executive summary synthesized across workspace modules'
      }
      isDemo={Boolean(briefing?.is_demo)}
      loading={loading}
      isEmpty={!briefing}
      emptyTitle="No briefing published yet"
      emptyMessage="Scheduled Slate Pulse briefings will appear here once generated for this workspace."
      action={
        onOpenReports ? (
          <button
            type="button"
            onClick={onOpenReports}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            View reports
          </button>
        ) : undefined
      }
    >
      {briefing && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <h3 className="text-base font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              {briefing.headline}
            </h3>
            <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
              {briefing.summary}
            </p>
          </div>

          {highlights.length > 0 && (
            <ul className="space-y-2 border-t border-zinc-100 pt-3.5 dark:border-zinc-800/80">
              {highlights.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 text-sm text-zinc-700 dark:text-zinc-300">
                  <span className="mt-0.5 font-mono text-xs font-semibold text-[#4B6E10] tabular-nums dark:text-[#86BC25]">
                    0{idx + 1}
                  </span>
                  <span className="leading-relaxed">{item}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Pending Approvals                                                       */
/* -------------------------------------------------------------------------- */

export function PendingApprovalsWidget({
  approvals,
  loading,
  canDecide,
  busyId,
  onDecide,
  onViewAll,
}: {
  approvals: TableRow<'approval_requests'>[];
  loading?: boolean;
  canDecide: boolean;
  busyId: string | null;
  onDecide: (id: string, decision: 'approved' | 'rejected') => Promise<void>;
  onViewAll?: () => void;
}) {
  const pending = approvals.filter((a) => a.status === 'pending');

  return (
    <DashboardWidget
      title="Pending approvals"
      subtitle="Human-in-the-loop governance gates"
      count={pending.length}
      isDemo={pending.some((a) => a.is_demo)}
      loading={loading}
      isEmpty={pending.length === 0}
      emptyTitle="All approval gates clear"
      emptyMessage="There are no pending high-stakes workflow or verification decisions awaiting sign-off."
      noPadding={pending.length > 0}
      action={
        onViewAll ? (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            All approvals
          </button>
        ) : undefined
      }
    >
      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {pending.slice(0, 5).map((item) => {
          const isBusy = busyId === item.id;
          return (
            <li key={item.id} className="flex flex-col gap-3 px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {item.title}
                  </p>
                  {item.is_demo && <DevDemoTag label="Demo" />}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {item.summary}
                </p>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span className="font-mono uppercase">{item.module}</span>
                  <span aria-hidden="true">·</span>
                  <span>Requested by {item.requested_by_name}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatRelativeTime(item.created_at)}
                  </span>
                </div>
              </div>

              {canDecide && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onDecide(item.id, 'approved')}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-[#86BC25] px-2.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
                  >
                    {isBusy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Approve</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onDecide(item.id, 'rejected')}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reject</span>
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 5. Priority Alerts                                                         */
/* -------------------------------------------------------------------------- */

function SeverityLabel({ severity }: { severity: TableRow<'priority_alerts'>['severity'] }) {
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase text-red-700 dark:text-red-400">
        <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
        Critical
      </span>
    );
  }
  if (severity === 'high') {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase text-amber-700 dark:text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
        High
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium uppercase text-zinc-600 dark:text-zinc-400">
      <Info className="h-3.5 w-3.5" aria-hidden="true" />
      {severity}
    </span>
  );
}

export function PriorityAlertsWidget({
  alerts,
  loading,
  canTriage,
  busyId,
  onUpdateStatus,
  onViewAll,
}: {
  alerts: TableRow<'priority_alerts'>[];
  loading?: boolean;
  canTriage: boolean;
  busyId: string | null;
  onUpdateStatus: (id: string, status: 'acknowledged' | 'resolved') => Promise<void>;
  onViewAll?: () => void;
}) {
  const activeAlerts = alerts.filter((a) => a.status !== 'resolved');

  return (
    <DashboardWidget
      title="Priority alerts"
      subtitle="Slate Signal anomalies requiring triage"
      count={activeAlerts.length}
      isDemo={activeAlerts.some((a) => a.is_demo)}
      loading={loading}
      isEmpty={activeAlerts.length === 0}
      emptyTitle="No open priority alerts"
      emptyMessage="Signal monitors have no unresolved anomalies in this workspace."
      noPadding={activeAlerts.length > 0}
      action={
        onViewAll ? (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            Open Signal
          </button>
        ) : undefined
      }
    >
      <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {activeAlerts.slice(0, 5).map((alert) => {
          const isBusy = busyId === alert.id;
          return (
            <li key={alert.id} className="space-y-2 px-5 py-3.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityLabel severity={alert.severity} />
                    <span className="text-[11px] text-zinc-400">·</span>
                    <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {alert.source_module}
                    </span>
                    <span className="text-[11px] text-zinc-400">·</span>
                    <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                      {formatRelativeTime(alert.created_at)}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {alert.title}
                  </p>
                  <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {alert.summary}
                  </p>
                </div>
              </div>

              {canTriage && (
                <div className="flex items-center gap-3 pt-0.5 text-xs font-medium">
                  {alert.status === 'open' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void onUpdateStatus(alert.id, 'acknowledged')}
                      className="text-zinc-700 hover:text-zinc-950 disabled:opacity-50 dark:text-zinc-300 dark:hover:text-white"
                    >
                      Acknowledge
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void onUpdateStatus(alert.id, 'resolved')}
                    className="text-[#4B6E10] hover:underline disabled:opacity-50 dark:text-[#86BC25]"
                  >
                    Mark resolved
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 6. Active Workflows                                                        */
/* -------------------------------------------------------------------------- */

export function ActiveWorkflowsWidget({
  workflows,
  loading,
  onViewAll,
}: {
  workflows: TableRow<'workspace_workflows'>[];
  loading?: boolean;
  onViewAll?: () => void;
}) {
  return (
    <DashboardWidget
      title="Active workflows"
      subtitle="Slate Flow automated pipelines"
      count={workflows.length}
      isDemo={workflows.some((w) => w.is_demo)}
      loading={loading}
      isEmpty={workflows.length === 0}
      emptyTitle="No active workflows"
      emptyMessage="Create automated pipelines in Slate Flow to connect Vault, Scout, Signal, and Verify."
      noPadding={workflows.length > 0}
      action={
        onViewAll ? (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            Open Flow
          </button>
        ) : undefined
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-zinc-200/80 bg-zinc-50/70 text-[11px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
              <th className="px-5 py-2.5">Workflow</th>
              <th className="px-4 py-2.5 text-right">Runs</th>
              <th className="px-5 py-2.5 text-right">Success</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
            {workflows.slice(0, 6).map((wf) => (
              <tr key={wf.id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                <td className="px-5 py-3">
                  <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                    {wf.status === 'active' ? (
                      <PlayCircle className="h-3.5 w-3.5 shrink-0 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                    ) : wf.status === 'paused' ? (
                      <PauseCircle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                    ) : (
                      <PauseCircle className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                    )}
                    <span className="truncate">{wf.name}</span>
                  </div>
                  <p className="mt-0.5 pl-5.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    {wf.trigger_label}
                  </p>
                </td>
                <td className="px-4 py-3 text-right font-mono text-zinc-700 tabular-nums dark:text-zinc-300">
                  {wf.runs_today}
                </td>
                <td className="px-5 py-3 text-right font-mono text-zinc-700 tabular-nums dark:text-zinc-300">
                  {Number(wf.success_rate).toFixed(1)}%
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 7. Agent Activity                                                          */
/* -------------------------------------------------------------------------- */

export function AgentActivityWidget({
  activities,
  loading,
  onViewAll,
}: {
  activities: TableRow<'business_activities'>[];
  loading?: boolean;
  onViewAll?: () => void;
}) {
  return (
    <DashboardWidget
      title="Agent activity"
      subtitle="Autonomous agent executions across modules"
      count={activities.length}
      isDemo={activities.some((a) => a.is_demo)}
      loading={loading}
      isEmpty={activities.length === 0}
      emptyTitle="No agent runs recorded"
      emptyMessage="Monitored AI agent executions for indexing, discovery, and auditing will appear here."
      noPadding={activities.length > 0}
      action={
        onViewAll ? (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            AI Agents
          </button>
        ) : undefined
      }
    >
      <ul className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
        {activities.slice(0, 5).map((item) => (
          <li key={item.id} className="flex items-start gap-3 px-5 py-3">
            <Bot className="mt-0.5 h-4 w-4 shrink-0 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {item.actor_name}
                </span>
                <span className="font-mono text-[11px] text-zinc-500 tabular-nums shrink-0 dark:text-zinc-400">
                  {formatRelativeTime(item.created_at)}
                </span>
              </div>
              <p className="text-xs font-medium leading-relaxed text-zinc-800 dark:text-zinc-200">
                {item.action_title}
              </p>
              {item.detail && (
                <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {item.detail}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 8. Business Activity                                                       */
/* -------------------------------------------------------------------------- */

export function BusinessActivityWidget({
  activities,
  loading,
}: {
  activities: TableRow<'business_activities'>[];
  loading?: boolean;
}) {
  return (
    <DashboardWidget
      title="Business activity"
      subtitle="Unified tenant audit feed"
      count={activities.length}
      isDemo={activities.some((a) => a.is_demo)}
      loading={loading}
      isEmpty={activities.length === 0}
      emptyTitle="No recent activity"
      emptyMessage="Workspace actions, approval decisions, and ingestion updates are logged here."
      noPadding={activities.length > 0}
    >
      <ul className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
        {activities.slice(0, 6).map((item) => {
          const ActorIcon =
            item.actor_type === 'agent'
              ? Bot
              : item.actor_type === 'workflow'
                ? GitBranch
                : User;
          return (
            <li key={item.id} className="flex items-start gap-3 px-5 py-3">
              <ActorIcon
                className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400"
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                      {item.actor_name}
                    </span>
                    <span className="font-mono text-[10px] uppercase text-zinc-400">
                      {item.module}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-500 tabular-nums shrink-0 dark:text-zinc-400">
                    {formatRelativeTime(item.created_at)}
                  </span>
                </div>
                <p className="text-xs font-medium leading-relaxed text-zinc-800 dark:text-zinc-200">
                  {item.action_title}
                </p>
                {item.detail && (
                  <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {item.detail}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 9. Recent Documents (Slate Vault)                                          */
/* -------------------------------------------------------------------------- */

export function RecentDocumentsWidget({
  documents,
  loading,
  onViewAll,
}: {
  documents: TableRow<'workspace_documents'>[];
  loading?: boolean;
  onViewAll?: () => void;
}) {
  return (
    <DashboardWidget
      title="Recent documents"
      subtitle="Slate Vault indexed knowledge"
      count={documents.length}
      isDemo={documents.some((d) => d.is_demo)}
      loading={loading}
      isEmpty={documents.length === 0}
      emptyTitle="Vault is empty"
      emptyMessage="Ingested reports, policies, and transcripts for this workspace will appear here."
      noPadding={documents.length > 0}
      action={
        onViewAll ? (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            Open Vault
          </button>
        ) : undefined
      }
    >
      <ul className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
        {documents.slice(0, 5).map((doc) => (
          <li key={doc.id} className="flex items-start justify-between gap-3 px-5 py-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <FileText
                className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400 dark:text-zinc-500"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {doc.title}
                </p>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  {doc.collection_name} · <span className="font-mono">{doc.file_type}</span> ·{' '}
                  Updated by {doc.updated_by_name}
                </p>
              </div>
            </div>
            <span
              className={`font-mono text-[11px] uppercase shrink-0 ${
                doc.status === 'indexed'
                  ? 'text-[#4B6E10] dark:text-[#86BC25]'
                  : doc.status === 'processing'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              {doc.status}
            </span>
          </li>
        ))}
      </ul>
    </DashboardWidget>
  );
}

/* -------------------------------------------------------------------------- */
/* 10. Research Discoveries (Slate Scout)                                     */
/* -------------------------------------------------------------------------- */

export function ResearchDiscoveriesWidget({
  discoveries,
  loading,
  onViewAll,
}: {
  discoveries: TableRow<'research_discoveries'>[];
  loading?: boolean;
  onViewAll?: () => void;
}) {
  return (
    <DashboardWidget
      title="Research discoveries"
      subtitle="Slate Scout external findings"
      count={discoveries.length}
      isDemo={discoveries.some((d) => d.is_demo)}
      loading={loading}
      isEmpty={discoveries.length === 0}
      emptyTitle="No discoveries captured yet"
      emptyMessage="Configured Slate Scout monitors will surface external filings, announcements, and market shifts here."
      noPadding={discoveries.length > 0}
      action={
        onViewAll ? (
          <button
            type="button"
            onClick={onViewAll}
            className="text-xs font-medium text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100 whitespace-nowrap"
          >
            Open Scout
          </button>
        ) : undefined
      }
    >
      <ul className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
        {discoveries.slice(0, 5).map((item) => (
          <li key={item.id} className="space-y-1 px-5 py-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <Compass className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {item.title}
                </p>
              </div>
              <span className="font-mono text-[11px] text-[#4B6E10] tabular-nums shrink-0 dark:text-[#86BC25]">
                {Math.round(Number(item.confidence) * 100)}%
              </span>
            </div>
            <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {item.summary}
            </p>
            <div className="flex items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>{item.category}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{item.source_domain}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {formatRelativeTime(item.discovered_at)}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </DashboardWidget>
  );
}
