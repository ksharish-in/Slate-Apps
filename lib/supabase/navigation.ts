/**
 * Canonical Slate AI Navigation & Route Permission Registry.
 * Shared across server route enforcement, frontend navigation guards, and automated tests.
 */

export type NavGroup = 'primary' | 'secondary' | 'commercial' | 'platform';

export type AppSectionId =
  | 'overview'
  | 'ask-slate'
  | 'ai-agents'
  | 'vault'
  | 'scout'
  | 'signal'
  | 'pulse'
  | 'flow'
  | 'verify'
  | 'tasks'
  | 'approvals'
  | 'reports'
  | 'integrations'
  | 'settings'
  | 'billing'
  | 'platform-admin';

export interface NavRouteItem {
  id: AppSectionId;
  label: string;
  path: string;
  group: NavGroup;
  requiredPermission: string;
  description: string;
  platformAdminOnly?: boolean;
}

export const APP_NAVIGATION: ReadonlyArray<NavRouteItem> = [
  // Primary Sidebar Navigation (9 items)
  {
    id: 'overview',
    label: 'Overview',
    path: '/command-center',
    group: 'primary',
    requiredPermission: 'org.read',
    description: 'Executive briefing, priority alerts, pending approvals, and live workspace metrics.',
  },
  {
    id: 'ask-slate',
    label: 'Ask Slate',
    path: '/command-center/ask',
    group: 'primary',
    requiredPermission: 'vault.read',
    description: 'Grounded intelligence query workspace backed by tenant-scoped Vault sources.',
  },
  {
    id: 'ai-agents',
    label: 'AI Agents',
    path: '/command-center/agents',
    group: 'primary',
    requiredPermission: 'flow.read',
    description: 'Autonomous intelligence agents executing monitored research, indexing, and audit runs.',
  },
  {
    id: 'vault',
    label: 'Slate Vault',
    path: '/command-center/vault',
    group: 'primary',
    requiredPermission: 'vault.read',
    description: 'Multi-tenant document repository, collections, and semantic retrieval index.',
  },
  {
    id: 'scout',
    label: 'Slate Scout',
    path: '/command-center/scout',
    group: 'primary',
    requiredPermission: 'scout.read',
    description: 'External intelligence discovery, monitors, and structured research findings.',
  },
  {
    id: 'signal',
    label: 'Slate Signal',
    path: '/command-center/signal',
    group: 'primary',
    requiredPermission: 'signal.read',
    description: 'Real-time anomaly detection, severity triage, and cross-source alert correlation.',
  },
  {
    id: 'pulse',
    label: 'Slate Pulse',
    path: '/command-center/pulse',
    group: 'primary',
    requiredPermission: 'pulse.read',
    description: 'Executive telemetry dashboards, KPI snapshots, and scheduled briefings.',
  },
  {
    id: 'flow',
    label: 'Slate Flow',
    path: '/command-center/flow',
    group: 'primary',
    requiredPermission: 'flow.read',
    description: 'Multi-step automated workflows connecting Vault, Scout, Signal, and Verify.',
  },
  {
    id: 'verify',
    label: 'Slate Verify',
    path: '/command-center/verify',
    group: 'primary',
    requiredPermission: 'verify.read',
    description: 'Claim extraction, primary citation verification, and governance policies.',
  },

  // Secondary Navigation (5 items)
  {
    id: 'tasks',
    label: 'Tasks',
    path: '/command-center/tasks',
    group: 'secondary',
    requiredPermission: 'org.read',
    description: 'Workspace action items linked to alerts, briefs, and verification reviews.',
  },
  {
    id: 'approvals',
    label: 'Approvals',
    path: '/command-center/approvals',
    group: 'secondary',
    requiredPermission: 'verify.read',
    description: 'Human-in-the-loop sign-off queue for high-stakes outputs and workflow gates.',
  },
  {
    id: 'reports',
    label: 'Reports',
    path: '/command-center/reports',
    group: 'secondary',
    requiredPermission: 'pulse.read',
    description: 'Daily business briefings, executive metric summaries, and exportable digests.',
  },
  {
    id: 'integrations',
    label: 'Integrations',
    path: '/command-center/integrations',
    group: 'secondary',
    requiredPermission: 'org.manage',
    description: 'Tenant data connectors, outbound webhooks, and security policies (Admin/Owner).',
  },
  {
    id: 'settings',
    label: 'Settings',
    path: '/command-center/settings',
    group: 'secondary',
    requiredPermission: 'org.read',
    description: 'Organization administration: members, teams, departments, roles, workspaces, usage, and audit history.',
  },
];

export const BILLING_NAV_ITEM: NavRouteItem = {
  id: 'billing',
  label: 'Billing & Plans',
  path: '/command-center/billing',
  group: 'commercial',
  requiredPermission: 'org.read',
  description: 'Commercial subscriptions, monthly/annual billing, entitlements, metered usage, and invoice history.',
};

export const PLATFORM_ADMIN_NAV_ITEM: NavRouteItem = {
  id: 'platform-admin',
  label: 'Platform Admin',
  path: '/command-center/platform-admin',
  group: 'platform',
  requiredPermission: 'platform.super_admin',
  platformAdminOnly: true,
  description: 'Protected platform-wide customer, plan pricing, entitlement, telemetry, health, and support console.',
};

export const ALL_COMMAND_CENTER_ROUTES: ReadonlyArray<NavRouteItem> = [
  ...APP_NAVIGATION,
  BILLING_NAV_ITEM,
  PLATFORM_ADMIN_NAV_ITEM,
];

export const PRIMARY_NAV_ITEMS = APP_NAVIGATION.filter((item) => item.group === 'primary');
export const SECONDARY_NAV_ITEMS = APP_NAVIGATION.filter((item) => item.group === 'secondary');

export function resolveNavItemByPath(pathname: string): NavRouteItem {
  const normalized = pathname.replace(/\/+$/, '') || '/command-center';
  const match = ALL_COMMAND_CENTER_ROUTES.find((item) => item.path === normalized);
  return match ?? APP_NAVIGATION[0];
}

export function canAccessNavItem(
  item: NavRouteItem,
  permissions: ReadonlyArray<string>,
  options?: { isPlatformAdmin?: boolean },
): boolean {
  if (item.platformAdminOnly) {
    // Strictly separated from organization-level permissions
    return Boolean(options?.isPlatformAdmin);
  }
  return permissions.includes(item.requiredPermission);
}
