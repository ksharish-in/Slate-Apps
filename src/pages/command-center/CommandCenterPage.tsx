/**
 * Primary Slate AI Unified SaaS Application Shell & Command Center.
 * Preserves 100% of existing Supabase Auth, organization/workspace switching,
 * workspace management, member management, and invitation flows.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  canAccessNavItem,
  resolveNavItemByPath,
  type AppSectionId,
} from '../../../lib/supabase/navigation';
import type { CommandCenterPayload } from '../../../server/command-center';
import type { OrganizationOverviewPayload } from '../../../server/session-context';
import { useAuth } from '../../contexts/AuthContext';
import { ClientApiError, slateApi } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { AppHeader } from '../../components/shell/AppHeader';
import { AppSidebar } from '../../components/shell/AppSidebar';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import {
  ActiveWorkflowsWidget,
  AgentActivityWidget,
  BusinessActivityWidget,
  BusinessMetricsStrip,
  DailyBriefingWidget,
  EmptyOrganizationState,
  PendingApprovalsWidget,
  PriorityAlertsWidget,
  RecentDocumentsWidget,
  ResearchDiscoveriesWidget,
  WelcomeSection,
} from '../../components/widgets/CommandCenterWidgets';
import { AccessRestrictedView, SectionView } from '../../components/command-center/SectionViews';

export function CommandCenterPage() {
  const { session, applySession, logout, hasPermission } = useAuth();
  const { pathname, searchParams, hash, navigationId, navigate } = useRouter();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [overview, setOverview] = useState<OrganizationOverviewPayload | null>(null);
  const [commandData, setCommandData] = useState<CommandCenterPayload | null>(null);
  const [loadingData, setLoadingData] = useState(true);
  const [switchingContext, setSwitchingContext] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [clearingDemo, setClearingDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeOrg = session?.activeOrganization ?? null;
  const activeWorkspace = session?.activeWorkspace ?? null;
  const activeRoute = useMemo(() => resolveNavItemByPath(pathname), [pathname]);

  const canManageOrg = hasPermission('org.manage');
  const canManageWorkspaces = hasPermission('workspace.manage');
  const canInvite = hasPermission('members.invite');
  const canManageRoles = hasPermission('members.manage_roles');
  const canDecideApprovals = hasPermission('verify.decide');
  const canTriageAlerts = hasPermission('signal.triage');
  const canCreateTask = Boolean(
    activeOrg && ['owner', 'admin', 'analyst', 'member'].includes(activeOrg.roleKey),
  );

  const loadWorkspaceBundle = useCallback(
    async (orgId: string, workspaceId: string | null) => {
      setLoadingData(true);
      setError(null);
      try {
        const [ov, cc] = await Promise.all([
          slateApi.getOrganizationOverview(orgId),
          slateApi.getCommandCenter(orgId, workspaceId),
        ]);
        setOverview(ov);
        setCommandData(cc);
      } catch (err) {
        setError(
          err instanceof ClientApiError
            ? err.message
            : 'Unable to load workspace intelligence data.',
        );
      } finally {
        setLoadingData(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (activeOrg?.id) {
      void loadWorkspaceBundle(activeOrg.id, activeWorkspace?.id ?? null);
    }
  }, [activeOrg?.id, activeWorkspace?.id, loadWorkspaceBundle]);

  // Smoothly scroll to the requested section anchor or top of page on route/section transitions
  // (Ask Slate handles its own default smooth navigation straight to the prompt input entry point)
  useEffect(() => {
    if (activeRoute.id === 'ask-slate') {
      return;
    }
    if (hash) {
      const targetId = decodeURIComponent(hash.slice(1));
      const timer = window.setTimeout(() => {
        const el = document.getElementById(targetId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }, 110);
      return () => window.clearTimeout(timer);
    }
    const rafId = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeRoute.id, hash, navigationId]);

  const handleSwitchOrganization = async (orgId: string) => {
    setSwitchingContext(true);
    setError(null);
    try {
      const nextSession = await slateApi.switchContext({ organizationId: orgId });
      applySession(nextSession);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to switch organization.');
    } finally {
      setSwitchingContext(false);
    }
  };

  const handleSwitchWorkspace = async (workspaceId: string) => {
    if (!activeOrg) return;
    setSwitchingContext(true);
    setError(null);
    try {
      const nextSession = await slateApi.switchContext({
        organizationId: activeOrg.id,
        workspaceId,
      });
      applySession(nextSession);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to switch workspace.');
    } finally {
      setSwitchingContext(false);
    }
  };

  const handleDecideApproval = async (approvalId: string, decision: 'approved' | 'rejected') => {
    if (!activeOrg) return;
    setBusyApprovalId(approvalId);
    setError(null);
    try {
      await slateApi.decideApproval(activeOrg.id, approvalId, decision);
      const cc = await slateApi.getCommandCenter(activeOrg.id, activeWorkspace?.id ?? null);
      setCommandData(cc);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to record approval decision.');
    } finally {
      setBusyApprovalId(null);
    }
  };

  const handleUpdateAlertStatus = async (alertId: string, status: 'acknowledged' | 'resolved') => {
    if (!activeOrg) return;
    setBusyAlertId(alertId);
    setError(null);
    try {
      await slateApi.updateAlertStatus(activeOrg.id, alertId, status);
      const cc = await slateApi.getCommandCenter(activeOrg.id, activeWorkspace?.id ?? null);
      setCommandData(cc);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update alert status.');
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleMarkNotificationRead = async (notificationId: string) => {
    try {
      await slateApi.markNotificationRead(notificationId);
      setCommandData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          notifications: prev.notifications.map((n) =>
            n.id === notificationId ? { ...n, read_at: new Date().toISOString() } : n,
          ),
        };
      });
    } catch {
      // Non-fatal
    }
  };

  const handleSeedDemo = async () => {
    if (!activeOrg || !activeWorkspace) return;
    setSeedingDemo(true);
    setError(null);
    try {
      const cc = await slateApi.seedDevelopmentDemoData(activeOrg.id, activeWorkspace.id);
      setCommandData(cc);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to load development demo data.',
      );
    } finally {
      setSeedingDemo(false);
    }
  };

  const handleClearDemo = async () => {
    if (!activeOrg) return;
    setClearingDemo(true);
    setError(null);
    try {
      const cc = await slateApi.clearDevelopmentDemoData(activeOrg.id, activeWorkspace?.id ?? null);
      setCommandData(cc);
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to clear development demo data.',
      );
    } finally {
      setClearingDemo(false);
    }
  };

  const handleTaskChanged = async () => {
    if (!activeOrg) return;
    const cc = await slateApi.getCommandCenter(activeOrg.id, activeWorkspace?.id ?? null);
    setCommandData(cc);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const sidebarCounts = useMemo<Partial<Record<AppSectionId, number>>>(() => {
    if (!commandData) return {};
    return {
      approvals: commandData.approvals.filter((a) => a.status === 'pending').length,
      signal: commandData.alerts.filter((a) => a.status !== 'resolved').length,
      tasks: commandData.tasks.filter((t) => t.status !== 'completed').length,
    };
  }, [commandData]);

  if (!session?.authenticated || !activeOrg || !session.user) {
    return null;
  }

  const isPlatformAdmin = Boolean(session.platformAdmin?.isPlatformAdmin);
  const routeAllowed = canAccessNavItem(activeRoute, session.permissions, {
    isPlatformAdmin,
  });

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#F6F7F8] text-zinc-900 dark:bg-[#0B0D10] dark:text-zinc-100">
      <AppSidebar
        activeSectionId={activeRoute.id}
        permissions={session.permissions}
        isPlatformAdmin={isPlatformAdmin}
        counts={sidebarCounts}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onNavigate={(path) => navigate(path)}
      />

      <div className="flex min-h-screen min-w-0 flex-col lg:pl-64">
        <AppHeader
          user={session.user}
          organizations={session.organizations}
          activeOrganization={activeOrg}
          workspaces={session.workspaces}
          activeWorkspace={activeWorkspace}
          permissions={session.permissions}
          notifications={commandData?.notifications ?? []}
          switchingContext={switchingContext}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onSwitchOrganization={handleSwitchOrganization}
          onSwitchWorkspace={handleSwitchWorkspace}
          onMarkNotificationRead={handleMarkNotificationRead}
          onNavigate={(path) => navigate(path)}
          onLogout={handleLogout}
        />

        <main className="mx-auto w-full min-w-0 max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="min-w-0 space-y-6">
            {session.isDemoSession && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#86BC25]/35 bg-[#86BC25]/10 px-4 py-2.5 text-xs text-zinc-800 dark:border-[#86BC25]/30 dark:bg-[#86BC25]/10 dark:text-zinc-200"
              >
                <p className="leading-relaxed">
                  <strong className="font-semibold text-[#3F5D0D] dark:text-[#A4D844]">
                    Interactive Demo Session (Sample Data Only):
                  </strong>{' '}
                  You are exploring Slate AI with isolated sample enterprise data. No live
                  organization records are loaded or modified.
                </p>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="inline-flex h-7 shrink-0 items-center rounded-md border border-zinc-300 bg-white px-2.5 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 whitespace-nowrap dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                >
                  Exit demo &amp; Sign in
                </button>
              </div>
            )}

            {error && <FeedbackBanner variant="error" message={error} />}

            {commandData?.migrationPending && (
              <FeedbackBanner
                variant="warning"
                title="Command Center database migration required"
                message="Apply migration 20261129000600_command_center_tables.sql to your Supabase project (`supabase db push`) to enable live Command Center briefings, approvals, alerts, workflows, documents, discoveries, tasks, and metrics."
              />
            )}

            {!routeAllowed ? (
              <AccessRestrictedView
                route={activeRoute}
                roleName={activeOrg.roleName}
                onReturnOverview={() => navigate('/command-center')}
              />
            ) : activeRoute.id === 'overview' ? (
              <div className="space-y-6">
                <WelcomeSection
                  userName={session.user.fullName || session.user.email}
                  organization={activeOrg}
                  workspace={activeWorkspace}
                  data={commandData}
                  canManageOrg={canManageOrg}
                  seedingDemo={seedingDemo}
                  clearingDemo={clearingDemo}
                  onSeedDemo={handleSeedDemo}
                  onClearDemo={handleClearDemo}
                  onNavigate={(path) => navigate(path)}
                />

                {!loadingData && commandData && !commandData.hasAnyData && !commandData.migrationPending ? (
                  <EmptyOrganizationState
                    organization={activeOrg}
                    workspace={activeWorkspace}
                    allowDevDemoSeed={commandData.allowDevDemoSeed}
                    canManageOrg={canManageOrg}
                    canInvite={canInvite}
                    canCreateTask={canCreateTask}
                    seedingDemo={seedingDemo}
                    onSeedDemo={handleSeedDemo}
                    onNavigate={(path) => navigate(path)}
                  />
                ) : (
                  <>
                    {/* Business Metrics Strip */}
                    <BusinessMetricsStrip
                      metrics={commandData?.metrics ?? []}
                      loading={loadingData}
                    />

                    {/* Primary Executive Row: Daily Briefing (8 cols) + Priority Alerts (4 cols) */}
                    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                      <div className="xl:col-span-7">
                        <DailyBriefingWidget
                          briefing={commandData?.briefing ?? null}
                          loading={loadingData}
                          onOpenReports={() => navigate('/command-center/reports')}
                        />
                      </div>
                      <div className="xl:col-span-5">
                        <PriorityAlertsWidget
                          alerts={commandData?.alerts ?? []}
                          loading={loadingData}
                          canTriage={canTriageAlerts}
                          busyId={busyAlertId}
                          onUpdateStatus={handleUpdateAlertStatus}
                          onViewAll={() => navigate('/command-center/signal')}
                        />
                      </div>
                    </div>

                    {/* Operations Row: Pending Approvals + Active Workflows */}
                    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                      <div className="xl:col-span-7">
                        <PendingApprovalsWidget
                          approvals={commandData?.approvals ?? []}
                          loading={loadingData}
                          canDecide={canDecideApprovals}
                          busyId={busyApprovalId}
                          onDecide={handleDecideApproval}
                          onViewAll={() => navigate('/command-center/approvals')}
                        />
                      </div>
                      <div className="xl:col-span-5">
                        <ActiveWorkflowsWidget
                          workflows={commandData?.workflows ?? []}
                          loading={loadingData}
                          onViewAll={() => navigate('/command-center/flow')}
                        />
                      </div>
                    </div>

                    {/* Intelligence Knowledge Row: Recent Documents + Research Discoveries */}
                    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                      <div className="xl:col-span-6">
                        <RecentDocumentsWidget
                          documents={commandData?.documents ?? []}
                          loading={loadingData}
                          onViewAll={() => navigate('/command-center/vault')}
                        />
                      </div>
                      <div className="xl:col-span-6">
                        <ResearchDiscoveriesWidget
                          discoveries={commandData?.discoveries ?? []}
                          loading={loadingData}
                          onViewAll={() => navigate('/command-center/scout')}
                        />
                      </div>
                    </div>

                    {/* Telemetry & Audit Row: Agent Activity + Business Activity */}
                    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
                      <div className="xl:col-span-6">
                        <AgentActivityWidget
                          activities={commandData?.agentActivities ?? []}
                          loading={loadingData}
                          onViewAll={() => navigate('/command-center/agents')}
                        />
                      </div>
                      <div className="xl:col-span-6">
                        <BusinessActivityWidget
                          activities={commandData?.businessActivities ?? []}
                          loading={loadingData}
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <SectionView
                route={activeRoute}
                requestedTab={searchParams.get('tab')}
                navigationId={navigationId}
                organizationId={activeOrg.id}
                organizationName={activeOrg.name}
                workspaceId={activeWorkspace?.id ?? null}
                workspaceName={activeWorkspace?.name ?? 'Default Workspace'}
                currentUserId={session.user.id}
                permissions={session.permissions}
                isPlatformAdmin={isPlatformAdmin}
                data={commandData}
                overview={overview}
                loading={loadingData}
                canDecideApprovals={canDecideApprovals}
                canTriageAlerts={canTriageAlerts}
                canCreateTask={canCreateTask}
                canManageWorkspaces={canManageWorkspaces}
                canInvite={canInvite}
                canManageRoles={canManageRoles}
                busyApprovalId={busyApprovalId}
                busyAlertId={busyAlertId}
                onDecideApproval={handleDecideApproval}
                onUpdateAlertStatus={handleUpdateAlertStatus}
                onTaskChanged={handleTaskChanged}
                onOverviewUpdated={(next) => setOverview(next)}
                onSelectWorkspace={handleSwitchWorkspace}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
