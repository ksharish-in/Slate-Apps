/**
 * Domain types for Commercial SaaS Subscriptions, Billing, Usage & Entitlements,
 * Organization Administration, and Separated Platform Super Administration.
 */

export type BillingInterval = 'monthly' | 'annual';

export type SubscriptionStatus =
  | 'trialing'
  | 'pending_payment'
  | 'active'
  | 'past_due'
  | 'canceled'
  | 'paused'
  | 'expired';

export type PaymentProviderKey = 'stripe' | 'manual_invoice' | 'unconfigured';

export type InvoiceStatus =
  | 'draft'
  | 'open'
  | 'pending_payment'
  | 'paid'
  | 'failed'
  | 'void'
  | 'uncollectible';

export type PlatformAdminRole = 'super_admin' | 'support_admin' | 'billing_admin';

export type ModuleKey = 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify' | 'agents';

export type ModuleEntitlements = Record<ModuleKey, boolean>;

export interface EntitlementOverrides {
  maxUsers?: number;
  maxWorkspaces?: number;
  aiTokensMonthlyLimit?: number;
  aiRequestsMonthlyLimit?: number;
  storageLimitMb?: number;
  workflowRunsMonthlyLimit?: number;
  modules?: Partial<ModuleEntitlements>;
}

export interface SubscriptionPlanRecord {
  id: string;
  planKey: string;
  name: string;
  description: string;
  isActive: boolean;
  isPublic: boolean;
  sortOrder: number;
  monthlyPriceCents: number;
  annualPriceCents: number;
  currency: string;
  trialDays: number;
  maxUsers: number;
  maxWorkspaces: number;
  aiTokensMonthlyLimit: number;
  aiRequestsMonthlyLimit: number;
  storageLimitMb: number;
  workflowRunsMonthlyLimit: number;
  moduleEntitlements: ModuleEntitlements;
  stripeMonthlyPriceId: string | null;
  stripeAnnualPriceId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrganizationSubscriptionRecord {
  id: string;
  organizationId: string;
  planId: string;
  planKey: string;
  planName: string;
  status: SubscriptionStatus;
  billingInterval: BillingInterval;
  providerKey: PaymentProviderKey;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  trialStartsAt: string | null;
  trialEndsAt: string | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  entitlementOverrides: EntitlementOverrides;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface EffectiveEntitlements {
  maxUsers: number;
  maxWorkspaces: number;
  aiTokensMonthlyLimit: number;
  aiRequestsMonthlyLimit: number;
  storageLimitMb: number;
  workflowRunsMonthlyLimit: number;
  modules: ModuleEntitlements;
  hasOverrides: boolean;
}

export interface UsageMeterItem {
  key: 'users' | 'workspaces' | 'ai_tokens' | 'ai_requests' | 'storage_mb' | 'workflow_runs';
  label: string;
  used: number;
  limit: number;
  unit: string;
  utilizationPct: number;
  status: 'ok' | 'warning' | 'exceeded';
}

export interface BillingUsageRecord {
  id: string;
  organizationId: string;
  periodStart: string;
  periodEnd: string;
  activeUsersCount: number;
  workspacesCount: number;
  aiTokensUsed: number;
  aiRequestsCount: number;
  storageUsedMb: number;
  workflowRunsCount: number;
  estimatedAiCostUsd: number;
  sourceBreakdown: Record<string, number>;
  computedAt: string;
}

export interface BillingInvoiceRecord {
  id: string;
  organizationId: string;
  subscriptionId: string | null;
  invoiceNumber: string;
  providerKey: PaymentProviderKey | string;
  providerInvoiceId: string | null;
  status: InvoiceStatus;
  billingInterval: BillingInterval;
  amountDueCents: number;
  amountPaidCents: number;
  currency: string;
  periodStart: string;
  periodEnd: string;
  hostedInvoiceUrl: string | null;
  failureReason: string | null;
  issuedAt: string;
  paidAt: string | null;
  createdAt: string;
}

export interface BillingWebhookEventRecord {
  id: string;
  providerKey: string;
  providerEventId: string;
  eventType: string;
  organizationId: string | null;
  signatureVerified: boolean;
  processingStatus: 'received' | 'processed' | 'ignored' | 'failed';
  payloadSha256: string;
  errorMessage: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface BillingAuditLogRecord {
  id: string;
  organizationId: string;
  subscriptionId: string | null;
  actorType: 'user' | 'webhook' | 'platform_admin' | 'system';
  actorId: string | null;
  actorLabel: string;
  eventType: string;
  previousState: Record<string, unknown>;
  newState: Record<string, unknown>;
  reason: string | null;
  createdAt: string;
}

export interface PaymentProviderStatus {
  activeProvider: PaymentProviderKey;
  stripeConfigured: boolean;
  webhookSecretConfigured: boolean;
  supportedEvents: string[];
}

export interface BillingCheckoutInitResult {
  mode: 'external_checkout' | 'provider_unconfigured' | 'trial_started';
  checkoutUrl: string | null;
  subscription: OrganizationSubscriptionRecord;
  pendingInvoice: BillingInvoiceRecord | null;
  message: string;
}

export interface BillingWorkspacePayload {
  migrationPending: boolean;
  providerStatus: PaymentProviderStatus;
  plans: SubscriptionPlanRecord[];
  subscription: OrganizationSubscriptionRecord | null;
  entitlements: EffectiveEntitlements | null;
  currentUsage: BillingUsageRecord | null;
  usageMeters: UsageMeterItem[];
  usageHistory: BillingUsageRecord[];
  invoices: BillingInvoiceRecord[];
  auditLogs: BillingAuditLogRecord[];
}

/* -------------------------------------------------------------------------- */
/* Organization Admin Types                                                   */
/* -------------------------------------------------------------------------- */

export interface OrgDepartmentRecord {
  id: string;
  organizationId: string;
  name: string;
  code: string;
  description: string | null;
  leadName: string | null;
  teamsCount: number;
  createdAt: string;
}

export interface OrgTeamRecord {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  name: string;
  description: string | null;
  memberCount: number;
  memberUserIds: string[];
  createdAt: string;
}

export interface RolePermissionCatalogItem {
  id: string;
  key: string;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: string[];
}

export interface OrgIntegrationRecord {
  id: string;
  organizationId: string;
  integrationKey: string;
  displayName: string;
  category: 'storage' | 'identity' | 'billing' | 'messaging' | 'analytics' | 'webhook';
  status: 'connected' | 'degraded' | 'disconnected' | 'unconfigured';
  endpointHost: string | null;
  configSummary: Record<string, unknown>;
  lastCheckedAt: string | null;
  lastError: string | null;
  updatedAt: string;
}

export interface OrgAuditLogRecord {
  id: string;
  organizationId: string;
  actorUserId: string | null;
  actorLabel: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface OrgAdminPayload {
  migrationPending: boolean;
  organization: {
    id: string;
    name: string;
    slug: string;
    accountType: string;
    planTier: string;
    status: string;
  };
  departments: OrgDepartmentRecord[];
  teams: OrgTeamRecord[];
  rolesCatalog: RolePermissionCatalogItem[];
  integrations: OrgIntegrationRecord[];
  auditLogs: OrgAuditLogRecord[];
  billing: BillingWorkspacePayload;
}

/* -------------------------------------------------------------------------- */
/* Platform Super Admin Types (Strictly Separated from Org Permissions)       */
/* -------------------------------------------------------------------------- */

export interface PlatformAdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  accountType: string;
  status: 'active' | 'suspended';
  memberCount: number;
  workspaceCount: number;
  planKey: string;
  planName: string;
  subscriptionStatus: SubscriptionStatus;
  billingInterval: BillingInterval;
  mrrCents: number;
  aiTokensUsed: number;
  aiTokensLimit: number;
  storageUsedMb: number;
  storageLimitMb: number;
  workflowRunsCount: number;
  entitlementOverrides: EntitlementOverrides;
  trialEndsAt: string | null;
  createdAt: string;
}

export interface PlatformAdminUserRow {
  id: string;
  email: string;
  fullName: string | null;
  organizationsCount: number;
  organizationNames: string[];
  platformAdminRole: PlatformAdminRole | null;
  lastActiveAt: string | null;
  createdAt: string;
}

export interface PlatformHealthComponent {
  key: string;
  name: string;
  status: 'healthy' | 'degraded' | 'unconfigured';
  latencyMs: number | null;
  detail: string;
  checkedAt: string;
}

export interface PlatformSupportNoteRecord {
  id: string;
  organizationId: string;
  organizationName: string;
  authorEmail: string;
  category: 'support' | 'billing' | 'security' | 'escalation';
  note: string;
  resolved: boolean;
  createdAt: string;
}

export interface PlatformAdminAuditRecord {
  id: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  createdAt: string;
}

export interface PlatformAdminWorkspacePayload {
  migrationPending: boolean;
  currentAdmin: {
    userId: string;
    email: string;
    role: PlatformAdminRole;
    authorizedBy: 'database' | 'env_allowlist' | 'review_operator';
  };
  analytics: {
    totalOrganizations: number;
    activeOrganizations: number;
    suspendedOrganizations: number;
    totalUsers: number;
    activePaidSubscriptions: number;
    trialingSubscriptions: number;
    pastDueSubscriptions: number;
    mrrCents: number;
    arrCents: number;
    totalAiTokens30d: number;
    totalStorageMb: number;
    totalWorkflowRuns30d: number;
  };
  organizations: PlatformAdminOrganizationRow[];
  users: PlatformAdminUserRow[];
  plans: SubscriptionPlanRecord[];
  systemHealth: PlatformHealthComponent[];
  integrationMonitors: Array<{
    organizationId: string;
    organizationName: string;
    integrationKey: string;
    displayName: string;
    category: string;
    status: string;
    lastCheckedAt: string | null;
    lastError: string | null;
  }>;
  webhookEvents: BillingWebhookEventRecord[];
  supportNotes: PlatformSupportNoteRecord[];
  auditLogs: PlatformAdminAuditRecord[];
}
