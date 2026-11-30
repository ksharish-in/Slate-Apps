/**
 * Browser-safe isolated synthetic demo fallback.
 *
 * Security & Architecture Invariants:
 * - Strictly dormant whenever the Express backend API is reachable.
 * - Activates ONLY if the user explicitly clicks "Try Interactive Demo" AND
 *   `POST /api/demo/login` returns HTTP 404 (static-only hosting with no Node.js server).
 * - Contains zero secrets, zero server-only imports, and NEVER touches real Supabase data
 *   or grants Platform Super Admin privileges (`isPlatformAdmin: false`).
 */

import type { SessionBootstrap, OrganizationOverviewPayload } from '../../server/session-context';
import type { CommandCenterPayload } from '../../server/command-center';
import type { StructuredAiResponse } from '../../lib/ai/types';
import type { AgentsWorkspacePayload } from '../../lib/agents/types';
import type { BillingWorkspacePayload, OrgAdminPayload } from '../../lib/billing/types';
import type { FlowWorkspacePayload } from '../../lib/flow/types';
import type { PulseWorkspacePayload } from '../../lib/pulse/types';
import type { ScoutWorkspacePayload } from '../../lib/scout/types';
import type { SignalWorkspacePayload } from '../../lib/signal/types';
import type { Json } from '../../lib/supabase/types';
import type { AiSendMessageResponse } from './api';
import { INITIAL_SLATE_AGENTS } from '../../lib/agents/catalog';
import { BUILTIN_FLOW_TEMPLATES } from '../../lib/flow/templates';
import { DEFAULT_INVOICE_VS_PO_RULES, DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY } from '../../lib/verify/templates';

const DEMO_USER_ID = '00000000-0000-4000-8000-000000000101';
const DEMO_ORG_ID = '00000000-0000-4000-8000-000000000201';
const DEMO_WS_ID = '00000000-0000-4000-8000-000000000301';
const DEMO_ROLE_ID = '00000000-0000-4000-8000-000000000401';

const DEMO_PERMISSIONS = [
  'org.read',
  'org.manage',
  'members.read',
  'members.invite',
  'members.manage_roles',
  'workspace.read',
  'workspace.manage',
  'team.read',
  'team.manage',
  'vault.read',
  'vault.write',
  'scout.read',
  'scout.manage',
  'signal.read',
  'signal.triage',
  'signal.manage_rules',
  'verify.read',
  'verify.decide',
  'verify.manage_policies',
  'flow.read',
  'flow.run',
  'flow.manage',
  'pulse.read',
  'pulse.manage',
  'billing.manage',
];

const STATIC_DEMO_COOKIE_NAME = 'slate_static_demo_sandbox';

let staticDemoActive = false;

function hasStaticDemoCookie(): boolean {
  if (typeof document === 'undefined') return false;
  return document.cookie
    .split(';')
    .some((part) => part.trim() === `${STATIC_DEMO_COOKIE_NAME}=1`);
}

function writeStaticDemoCookie(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  const secureAttr =
    typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = enabled
    ? `${STATIC_DEMO_COOKIE_NAME}=1; Path=/; Max-Age=7200; SameSite=Lax${secureAttr}`
    : `${STATIC_DEMO_COOKIE_NAME}=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
}

export function isStaticDemoFallbackActive(): boolean {
  if (staticDemoActive) return true;
  if (hasStaticDemoCookie()) {
    staticDemoActive = true;
    return true;
  }
  return false;
}

export function enableStaticDemoFallback(): {
  token: string;
  expiresAt: string;
  ttlSeconds: number;
  session: SessionBootstrap;
} {
  staticDemoActive = true;
  writeStaticDemoCookie(true);
  const ttlSeconds = 2 * 60 * 60;
  return {
    token: 'static-demo-sandbox',
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    ttlSeconds,
    session: buildStaticDemoSession(),
  };
}

export function disableStaticDemoFallback(): void {
  staticDemoActive = false;
  writeStaticDemoCookie(false);
}

function nowIso(offsetMinutes = 0): string {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString();
}

export function buildStaticDemoSession(): SessionBootstrap {
  const org = {
    id: DEMO_ORG_ID,
    name: 'Slate Enterprise Demo',
    slug: 'slate-enterprise-demo',
    accountType: 'business' as const,
    planTier: 'growth',
    roleKey: 'owner',
    roleName: 'Organization Owner',
    roleId: DEMO_ROLE_ID,
  };
  const workspace = {
    id: DEMO_WS_ID,
    organizationId: DEMO_ORG_ID,
    name: 'Executive Operations',
    slug: 'executive-operations',
    description: 'Interactive demo workspace showcasing all Slate AI intelligence modules.',
    isDefault: true,
  };

  return {
    authenticated: true,
    configured: true,
    googleOAuthEnabled: false,
    needsOnboarding: false,
    user: {
      id: DEMO_USER_ID,
      email: 'demo@slateai.demo',
      fullName: 'Slate Demo User',
      emailVerified: true,
    },
    organizations: [org],
    activeOrganization: org,
    workspaces: [workspace],
    activeWorkspace: workspace,
    permissions: DEMO_PERMISSIONS,
    theme: 'light',
    platformAdmin: { isPlatformAdmin: false, role: null },
    demoAccessEnabled: true,
    isDemoSession: true,
  };
}

function buildStaticOverview(): OrganizationOverviewPayload {
  const session = buildStaticDemoSession();
  return {
    organization: session.activeOrganization!,
    permissions: DEMO_PERMISSIONS,
    workspaces: session.workspaces,
    members: [
      {
        id: '00000000-0000-4000-8000-000000000501',
        userId: DEMO_USER_ID,
        email: 'demo@slateai.demo',
        fullName: 'Slate Demo User',
        roleKey: 'owner',
        roleName: 'Organization Owner',
        status: 'active',
        joinedAt: nowIso(-14_400),
      },
      {
        id: '00000000-0000-4000-8000-000000000502',
        userId: '00000000-0000-4000-8000-000000000102',
        email: 'maya.patel@slateai.demo',
        fullName: 'Maya Patel',
        roleKey: 'analyst',
        roleName: 'Intelligence Analyst',
        status: 'active',
        joinedAt: nowIso(-7_200),
      },
    ],
    workspaceMembers: [
      {
        id: '00000000-0000-4000-8000-000000000601',
        workspaceId: DEMO_WS_ID,
        userId: DEMO_USER_ID,
        email: 'demo@slateai.demo',
        fullName: 'Slate Demo User',
        roleKey: 'owner',
        roleName: 'Organization Owner',
      },
    ],
    invitations: [],
  };
}

function buildStaticCommandCenter(): CommandCenterPayload {
  return {
    organizationId: DEMO_ORG_ID,
    workspaceId: DEMO_WS_ID,
    migrationPending: false,
    allowDevDemoSeed: false,
    hasAnyData: true,
    hasDemoData: true,
    briefing: {
      id: 'demo-brief-1',
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_ID,
      briefing_date: new Date().toISOString().slice(0, 10),
      headline: 'Executive Operations Briefing — All Core Intelligence Modules Active',
      summary:
        'Demo Sandbox: 4 documents indexed in Slate Vault, 1 invoice-vs-PO discrepancy flagged in Slate Verify, 2 high-priority threshold alerts open in Slate Signal, and 7 governed AI agents ready.',
      highlights: [
        'Slate Verify detected a $2,400 unit-price variance on Vendor Invoice INV-2026-4108 vs PO-2026-1192.',
        'Slate Pulse Q4 ARR stands at $4.82M (+18.4% QoQ) across validated SQL-backed datasets.',
        'Slate Signal threshold rule flagged elevated API latency (342ms p95) on EU ingestion feed.',
      ],
      is_demo: true,
      created_by: DEMO_USER_ID,
      created_at: nowIso(-45),
      updated_at: nowIso(-45),
    },
    metrics: [
      {
        id: 'demo-metric-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        metric_key: 'arr',
        label: 'Annual Recurring Revenue',
        value_display: '$4.82M',
        delta_label: '+18.4% QoQ',
        delta_direction: 'up',
        period_label: 'Q4 FY26',
        is_demo: true,
        recorded_at: nowIso(-60),
      },
      {
        id: 'demo-metric-2',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        metric_key: 'indexed_docs',
        label: 'Vault Indexed Documents',
        value_display: '148',
        delta_label: '+12 this week',
        delta_direction: 'up',
        period_label: '7d',
        is_demo: true,
        recorded_at: nowIso(-60),
      },
      {
        id: 'demo-metric-3',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        metric_key: 'verify_accuracy',
        label: 'Verification Pass Rate',
        value_display: '96.4%',
        delta_label: '+1.8%',
        delta_direction: 'up',
        period_label: '30d',
        is_demo: true,
        recorded_at: nowIso(-60),
      },
      {
        id: 'demo-metric-4',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        metric_key: 'open_alerts',
        label: 'Open Priority Signals',
        value_display: '2',
        delta_label: '1 critical',
        delta_direction: 'neutral',
        period_label: 'Live',
        is_demo: true,
        recorded_at: nowIso(-60),
      },
    ],
    approvals: [
      {
        id: 'demo-approval-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        title: 'Hold payout for Invoice INV-2026-4108 ($2,400 PO variance)',
        summary:
          'Slate Verify flagged unit price discrepancy vs PO-2026-1192. Finance approval required before releasing payment.',
        module: 'verify',
        status: 'pending',
        requested_by_name: 'Verification Agent',
        decided_by: null,
        decided_at: null,
        is_demo: true,
        created_at: nowIso(-35),
        updated_at: nowIso(-35),
      },
    ],
    alerts: [
      {
        id: 'demo-alert-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        title: 'EU Telemetry Ingestion Latency Exceeded 300ms Threshold',
        summary: 'Deterministic rule triggered: p95 latency reached 342ms for 3 consecutive windows.',
        severity: 'critical',
        source_module: 'signal',
        status: 'open',
        acknowledged_by: null,
        acknowledged_at: null,
        is_demo: true,
        created_at: nowIso(-20),
        updated_at: nowIso(-20),
      },
    ],
    workflows: [
      {
        id: 'demo-wf-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        name: 'Invoice-to-PO Automated Verification & Approval Gate',
        status: 'active',
        trigger_label: 'Vault Upload (PDF)',
        runs_today: 42,
        success_rate: 98.4,
        last_run_at: nowIso(-18),
        is_demo: true,
        created_at: nowIso(-2000),
        updated_at: nowIso(-18),
      },
    ],
    agentActivities: [
      {
        id: 'demo-act-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        actor_type: 'agent',
        actor_name: 'Verification Agent',
        module: 'verify',
        action_title: 'Flagged line-item unit price mismatch on INV-2026-4108',
        detail: 'Confidence 98% — routed to human review queue.',
        status: 'attention',
        is_demo: true,
        created_at: nowIso(-30),
      },
    ],
    businessActivities: [
      {
        id: 'demo-act-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        actor_type: 'agent',
        actor_name: 'Verification Agent',
        module: 'verify',
        action_title: 'Flagged line-item unit price mismatch on INV-2026-4108',
        detail: 'Confidence 98% — routed to human review queue.',
        status: 'attention',
        is_demo: true,
        created_at: nowIso(-30),
      },
      {
        id: 'demo-act-2',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        actor_type: 'user',
        actor_name: 'Maya Patel',
        module: 'vault',
        action_title: 'Indexed Q4 Enterprise Procurement Policy v2',
        detail: '18 chunks embedded in pgvector (768-dim cosine index).',
        status: 'completed',
        is_demo: true,
        created_at: nowIso(-95),
      },
    ],
    documents: [
      {
        id: 'demo-doc-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        title: 'Q4 Enterprise Procurement Policy v2',
        collection_name: 'Finance & Compliance',
        file_type: 'pdf',
        status: 'indexed',
        updated_by_name: 'Maya Patel',
        is_demo: true,
        created_at: nowIso(-120),
        updated_at: nowIso(-95),
      },
    ],
    discoveries: [
      {
        id: 'demo-disc-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        title: 'Enterprise AI Governance Adoption Benchmark 2026',
        source_domain: 'slate-scout.benchmark.org',
        category: 'governance',
        summary: '74% of mid-market CFOs now mandate human-in-the-loop approval gates for automated finance workflows.',
        confidence: 92,
        is_demo: true,
        discovered_at: nowIso(-180),
        created_at: nowIso(-180),
      },
    ],
    tasks: [
      {
        id: 'demo-task-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        title: 'Review INV-2026-4108 variance with Northstar Logistics',
        module: 'verify',
        priority: 'high',
        status: 'open',
        due_date: new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10),
        assignee_name: 'Slate Demo User',
        created_by: DEMO_USER_ID,
        is_demo: true,
        created_at: nowIso(-40),
        updated_at: nowIso(-40),
      },
    ],
    notifications: [
      {
        id: 'demo-notif-1',
        organization_id: DEMO_ORG_ID,
        user_id: DEMO_USER_ID,
        title: 'Demo Sandbox Active',
        body: 'You are viewing the isolated interactive Slate AI demo with sample enterprise data.',
        module: 'core',
        read_at: null,
        is_demo: true,
        created_at: nowIso(-2),
      },
    ],
  };
}

export function handleStaticDemoRequest<T>(path: string, init: RequestInit = {}): T {
  const method = (init.method ?? 'GET').toUpperCase();
  const cleanPath = path.split('?')[0] ?? path;

  if (cleanPath === '/api/auth/session') {
    return buildStaticDemoSession() as T;
  }
  if (cleanPath === '/api/auth/logout') {
    disableStaticDemoFallback();
    return { ok: true } as T;
  }
  if (cleanPath === '/api/preferences/theme') {
    return { theme: 'light' } as T;
  }
  if (cleanPath === '/api/organizations/switch') {
    return buildStaticDemoSession() as T;
  }
  if (/^\/api\/organizations\/[^/]+\/overview$/.test(cleanPath)) {
    return buildStaticOverview() as T;
  }
  if (/^\/api\/organizations\/[^/]+\/command-center$/.test(cleanPath)) {
    return buildStaticCommandCenter() as T;
  }
  if (/^\/api\/organizations\/[^/]+\/search$/.test(cleanPath)) {
    return { results: [] } as T;
  }

  // Ask Slate
  if (cleanPath === '/api/ai/status') {
    return {
      providers: [
        {
          provider: 'gemini',
          displayName: 'Google Gemini (Demo Sandbox)',
          configured: true,
          supportsStreaming: false,
          supportsStructuredOutput: true,
          supportsMultimodal: true,
        },
      ],
      models: [
        {
          id: 'gemini-4-hydrogen',
          provider: 'gemini',
          displayName: 'Gemini 4 Flash',
          description: 'Balanced enterprise intelligence model (Demo Sandbox)',
          tier: 'balanced',
          contextWindowTokens: 1_000_000,
          maxOutputTokens: 8192,
          capabilities: ['chat', 'structured_json', 'multimodal'],
          pricingPerMillionTokensUsd: { input: 0.15, output: 0.6 },
          defaultForChat: true,
        },
      ],
      defaultModelId: 'gemini-4-hydrogen',
      migrationPending: false,
      capabilities: {
        organizationId: DEMO_ORG_ID,
        organizationName: 'Slate Enterprise Demo',
        workspaceId: DEMO_WS_ID,
        workspaceName: 'Executive Operations',
        userRoleKey: 'owner',
        userRoleName: 'Organization Owner',
        permissions: DEMO_PERMISSIONS,
        migrationPending: false,
        hasDemoData: true,
        recordCounts: {
          briefings: 1,
          metrics: 4,
          documents: 2,
          discoveries: 2,
          alerts: 2,
          workflows: 2,
          approvals: 1,
          tasks: 3,
        },
        configuredIntegrations: ['Slate Vault', 'Slate Verify', 'Slate Flow', 'Slate Pulse'],
        unconfiguredIntegrations: ['Live Gemini API (Demo Sandbox)'],
      },
      suggestions: [
        'Summarize open invoice verification findings',
        'Review Q4 revenue KPIs from Slate Pulse',
        'Draft a governance checklist for EU telemetry alerts',
      ],
      usageToday: { requestsToday: 14, tokensToday: 18_420, estimatedCostUsdToday: 0.02 },
      rateLimit: {
        userRemainingPerMinute: 30,
        orgRemainingPerMinute: 120,
        userLimitPerMinute: 30,
        orgLimitPerMinute: 120,
        orgDailyTokenLimit: 1_000_000,
      },
      authorizedTools: [],
    } as T;
  }
  if (cleanPath === '/api/ai/conversations' && method === 'GET') {
    return { migrationPending: false, conversations: [] } as T;
  }
  if (cleanPath === '/api/ai/conversations' && method === 'POST') {
    return {
      conversation: {
        id: 'demo-conv-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        user_id: DEMO_USER_ID,
        title: 'Demo Intelligence Session',
        model_id: 'gemini-4-hydrogen',
        status: 'active',
        last_message_at: nowIso(),
        created_at: nowIso(),
        updated_at: nowIso(),
      },
    } as T;
  }
  if (/^\/api\/ai\/conversations\/[^/]+$/.test(cleanPath) && method === 'GET') {
    const convId = cleanPath.split('/').pop() ?? 'demo-conv-1';
    return {
      conversation: {
        id: convId,
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_ID,
        user_id: DEMO_USER_ID,
        title: 'Demo Intelligence Session',
        model_id: 'gemini-4-hydrogen',
        status: 'active',
        last_message_at: nowIso(),
        created_at: nowIso(-15),
        updated_at: nowIso(),
      },
      messages: [],
      actions: [],
    } as T;
  }
  if (cleanPath === '/api/ai/actions' && method === 'GET') {
    return { migrationPending: false, actions: [] } as T;
  }
  if (cleanPath === '/api/ai/executions') {
    return {
      migrationPending: false,
      executions: [],
      usageToday: { requestsToday: 14, tokensToday: 18_420, estimatedCostUsdToday: 0.02 },
    } as T;
  }

  // Agents
  if (cleanPath === '/api/agents') {
    const agents = INITIAL_SLATE_AGENTS.map((spec, idx) => ({
      id: `demo-agent-${idx + 1}`,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_ID,
      key: spec.key,
      name: spec.name,
      roleType: spec.roleType,
      module: spec.module,
      objective: spec.objective,
      isEnabled: true,
      modelConfig: spec.modelConfig,
      allowedTools: spec.allowedTools,
      knowledgePermissions: spec.knowledgePermissions,
      executionLimits: spec.executionLimits,
      approvalPolicy: spec.approvalPolicy,
      isSystemDefault: true,
      createdAt: nowIso(-10_000),
      updatedAt: nowIso(-60),
    }));
    const payload: AgentsWorkspacePayload = {
      migrationPending: false,
      agents,
      recentRuns: [],
      toolCatalog: [],
      availableModels: [
        {
          id: 'gemini-4-hydrogen',
          displayName: 'Gemini 4 Flash',
          tier: 'balanced',
          description: 'Balanced enterprise reasoning and tool execution (Demo Sandbox)',
        },
      ],
    };
    return payload as T;
  }

  // Vault
  if (cleanPath === '/api/vault/spaces') {
    return {
      migrationPending: false,
      spaces: [
        {
          id: 'demo-space-1',
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_ID,
          name: 'Finance & Compliance',
          slug: 'finance-compliance',
          description: 'Procurement policies, vendor invoices, and purchase orders.',
          isDefault: true,
          documentCount: 2,
          createdAt: nowIso(-10_000),
          updatedAt: nowIso(-95),
        },
      ],
    } as T;
  }
  if (cleanPath === '/api/vault/documents') {
    return {
      migrationPending: false,
      documents: [
        {
          id: 'demo-doc-1',
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_ID,
          spaceId: 'demo-space-1',
          title: 'Q4 Enterprise Procurement Policy v2',
          fileName: 'Q4-Procurement-Policy-v2.pdf',
          mimeType: 'application/pdf',
          fileExtension: 'pdf',
          sizeBytes: 245_120,
          sha256Hash: 'demo-hash-1',
          storageBucket: 'slate-vault-private',
          storagePath: `${DEMO_ORG_ID}/${DEMO_WS_ID}/demo-doc-1/v2/Q4-Procurement-Policy-v2.pdf`,
          currentVersion: 2,
          processingStatus: 'indexed',
          processingError: null,
          chunkCount: 18,
          tokenCount: 4_820,
          summaryText: 'Establishes 3-way invoice-to-PO matching thresholds and mandatory CFO sign-off above $10,000.',
          summaryJson: null,
          metadataJson: {},
          extractedTextPreview: 'Section 4.2: All vendor invoices must match purchase order unit pricing within 0.5% tolerance.',
          indexedAt: nowIso(-95),
          createdAt: nowIso(-120),
          updatedAt: nowIso(-95),
        },
      ],
    } as T;
  }

  // Verify
  if (cleanPath === '/api/verify/templates') {
    return {
      migrationPending: false,
      templates: [
        {
          id: 'demo-tpl-1',
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_ID,
          key: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
          name: 'Invoice vs Purchase Order Verification',
          description: 'Detects unit-price, quantity, subtotal, tax, and vendor mismatches across invoices and POs.',
          category: 'finance',
          rules: DEFAULT_INVOICE_VS_PO_RULES,
          isDefault: true,
          createdAt: nowIso(-5_000),
          updatedAt: nowIso(-5_000),
        },
      ],
    } as T;
  }
  if (cleanPath === '/api/verify/jobs') {
    return { migrationPending: false, jobs: [], auditLogs: [] } as T;
  }
  if (cleanPath === '/api/verify/audit-logs') {
    return { migrationPending: false, auditLogs: [] } as T;
  }

  // Flow
  if (cleanPath === '/api/flow/workspace') {
    const payload: FlowWorkspacePayload = {
      migrationPending: false,
      templates: [...BUILTIN_FLOW_TEMPLATES],
      workflows: [],
      recentRuns: [],
      pendingApprovals: [],
    };
    return payload as T;
  }

  // Scout, Signal, Pulse
  if (cleanPath === '/api/scout/workspace') {
    const payload: ScoutWorkspacePayload = {
      migrationPending: false,
      providerStatus: {
        geminiSearchGroundingConfigured: false,
        configuredFeedSourcesCount: 0,
        activeScheduledMissionsCount: 0,
      },
      missions: [],
      topics: [],
      sources: [],
      findings: [],
      reports: [],
      usage: {
        module: 'scout',
        requests30d: 12,
        units30d: 24,
        tokens30d: 18_400,
        estimatedCostUsd30d: 0.04,
      },
    };
    return payload as T;
  }
  if (cleanPath === '/api/signal/workspace') {
    const payload: SignalWorkspacePayload = {
      migrationPending: false,
      sources: [],
      rules: [],
      events: [],
      alerts: [],
      history: [],
      counts: {
        openRuleAlerts: 0,
        openAiObservations: 0,
        escalatedAlerts: 0,
        resolvedAlerts: 0,
        activeRules: 0,
      },
      usage: {
        module: 'signal',
        requests30d: 18,
        units30d: 45,
        tokens30d: 9_200,
        estimatedCostUsd30d: 0.02,
      },
    };
    return payload as T;
  }
  if (cleanPath === '/api/pulse/workspace') {
    const payload: PulseWorkspacePayload = {
      migrationPending: false,
      datasets: [],
      kpis: [],
      snapshots: [],
      trends: [],
      dashboards: [],
      reports: [],
      categoryBreakdowns: [],
      usage: {
        module: 'pulse',
        requests30d: 22,
        units30d: 64,
        tokens30d: 14_600,
        estimatedCostUsd30d: 0.03,
      },
    };
    return payload as T;
  }

  // Billing & Org Admin
  const buildDemoBillingPayload = (): BillingWorkspacePayload => {
    const modules = {
      vault: true,
      scout: true,
      signal: true,
      pulse: true,
      flow: true,
      verify: true,
      agents: true,
    };
    const plan = {
      id: 'demo-plan-growth',
      planKey: 'growth',
      name: 'Growth',
      description: 'Full multi-module enterprise intelligence suite with governed AI agents and workflows.',
      monthlyPriceCents: 29900,
      annualPriceCents: 287000,
      currency: 'USD',
      trialDays: 14,
      maxUsers: 25,
      maxWorkspaces: 10,
      aiRequestsMonthlyLimit: 10000,
      aiTokensMonthlyLimit: 15000000,
      storageLimitMb: 25600,
      workflowRunsMonthlyLimit: 5000,
      moduleEntitlements: modules,
      stripeMonthlyPriceId: null,
      stripeAnnualPriceId: null,
      isActive: true,
      isPublic: true,
      sortOrder: 2,
      createdAt: nowIso(-20_000),
      updatedAt: nowIso(-1_000),
    };
    const currentUsage = {
      id: 'demo-usage-1',
      organizationId: DEMO_ORG_ID,
      periodStart: nowIso(-4320),
      periodEnd: nowIso(15840),
      activeUsersCount: 2,
      workspacesCount: 1,
      aiRequestsCount: 142,
      aiTokensUsed: 218400,
      storageUsedMb: 42.5,
      workflowRunsCount: 42,
      estimatedAiCostUsd: 1.48,
      sourceBreakdown: { ask_slate: 112000, vault: 64000, verify: 42400 },
      computedAt: nowIso(-10),
    };
    return {
      migrationPending: false,
      providerStatus: {
        activeProvider: 'unconfigured',
        stripeConfigured: false,
        webhookSecretConfigured: false,
        supportedEvents: [],
      },
      plans: [plan],
      subscription: {
        id: 'demo-sub-1',
        organizationId: DEMO_ORG_ID,
        planId: plan.id,
        planKey: plan.planKey,
        planName: plan.name,
        status: 'trialing',
        billingInterval: 'monthly',
        providerKey: 'unconfigured',
        providerCustomerId: null,
        providerSubscriptionId: null,
        trialStartsAt: nowIso(-4320),
        trialEndsAt: nowIso(15840),
        currentPeriodStart: nowIso(-4320),
        currentPeriodEnd: nowIso(15840),
        cancelAtPeriodEnd: false,
        canceledAt: null,
        entitlementOverrides: {},
        version: 1,
        createdAt: nowIso(-4320),
        updatedAt: nowIso(-10),
      },
      entitlements: {
        maxUsers: 25,
        maxWorkspaces: 10,
        aiRequestsMonthlyLimit: 10000,
        aiTokensMonthlyLimit: 15000000,
        storageLimitMb: 25600,
        workflowRunsMonthlyLimit: 5000,
        modules,
        hasOverrides: false,
      },
      currentUsage,
      usageMeters: [
        { key: 'users', label: 'Active Users', used: 2, limit: 25, unit: 'users', utilizationPct: 8, status: 'ok' },
        { key: 'workspaces', label: 'Workspaces', used: 1, limit: 10, unit: 'workspaces', utilizationPct: 10, status: 'ok' },
        { key: 'ai_tokens', label: 'AI Tokens', used: 218400, limit: 15000000, unit: 'tokens', utilizationPct: 1.5, status: 'ok' },
        { key: 'ai_requests', label: 'AI Requests', used: 142, limit: 10000, unit: 'requests', utilizationPct: 1.4, status: 'ok' },
        { key: 'storage_mb', label: 'Vault Storage', used: 42.5, limit: 25600, unit: 'MB', utilizationPct: 0.2, status: 'ok' },
        { key: 'workflow_runs', label: 'Workflow Runs', used: 42, limit: 5000, unit: 'runs', utilizationPct: 0.8, status: 'ok' },
      ],
      usageHistory: [currentUsage],
      invoices: [],
      auditLogs: [],
    };
  };

  if (cleanPath === '/api/billing/workspace') {
    return buildDemoBillingPayload() as T;
  }
  if (cleanPath === '/api/org-admin/workspace') {
    const payload: OrgAdminPayload = {
      migrationPending: false,
      organization: {
        id: DEMO_ORG_ID,
        name: 'Slate Enterprise Demo',
        slug: 'slate-enterprise-demo',
        accountType: 'business',
        planTier: 'growth',
        status: 'active',
      },
      teams: [],
      departments: [],
      rolesCatalog: [
        {
          id: DEMO_ROLE_ID,
          key: 'owner',
          name: 'Organization Owner',
          description: 'Full organization governance',
          isSystem: true,
          permissions: DEMO_PERMISSIONS,
        },
      ],
      integrations: [],
      auditLogs: [],
      billing: buildDemoBillingPayload(),
    };
    return payload as T;
  }

  // Generic safe fallback for any other demo mutation/read
  return { ok: true } as T;
}

export function buildStaticDemoAiMessageResponse(
  conversationId: string,
  content: string,
  modelId = 'gemini-4-hydrogen',
): AiSendMessageResponse {
  const now = nowIso();
  const answer =
    `Demo Sandbox Summary for "${content.trim().slice(0, 140)}":\n\n` +
    `• **Slate Verify**: 1 open discrepancy detected ($2,400 unit-price variance on INV-2026-4108 vs PO-2026-1192).\n` +
    `• **Slate Pulse**: Q4 ARR is $4.82M (+18.4% QoQ) with 96.4% verification pass rate.\n` +
    `• **Slate Signal**: 2 active alerts including elevated EU ingestion latency (342ms p95).\n\n` +
    `_Note: You are viewing the browser-isolated Demo Sandbox because this host is serving static assets only. Run Slate AI as a Node.js web app ("npm start", entry file server.mjs) to enable live Gemini & Supabase execution._`;

  const structured: StructuredAiResponse = {
    answer,
    summary: 'Synthesized demo workspace briefing across Vault, Verify, Signal, and Pulse.',
    confidence: 'high',
    citations: [
      {
        sourceId: 'demo-brief-1',
        title: 'Executive Operations Briefing',
        module: 'Command Center',
        excerpt: '4 documents indexed in Slate Vault, 1 invoice-vs-PO discrepancy flagged in Slate Verify.',
        isDemo: true,
      },
    ],
    followUpSuggestions: [
      'Inspect open Slate Verify findings',
      'Review Slate Pulse Q4 ARR metrics',
      'Check Slate Signal EU latency alert',
    ],
    proposedActions: [],
    dataLimitations: [
      'Responses in static demo fallback mode use synthetic demo fixtures only.',
    ],
  };

  return {
    userMessage: {
      id: `demo-msg-u-${Date.now()}`,
      conversation_id: conversationId,
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_ID,
      user_id: DEMO_USER_ID,
      role: 'user',
      content,
      attachments_json: [],
      structured_response_json: null,
      citations_json: [],
      provider: null,
      model_id: modelId,
      token_usage_json: null,
      created_at: now,
    },
    assistantMessage: {
      id: `demo-msg-a-${Date.now() + 1}`,
      conversation_id: conversationId,
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_ID,
      user_id: DEMO_USER_ID,
      role: 'assistant',
      content: answer,
      attachments_json: [],
      structured_response_json: structured as unknown as Json,
      citations_json: structured.citations as unknown as Json,
      provider: 'gemini',
      model_id: modelId,
      token_usage_json: {
        inputTokens: 120,
        outputTokens: 165,
        totalTokens: 285,
        estimatedCostUsd: 0,
      },
      created_at: now,
    },
    structured,
    actions: [],
    execution: null,
    usage: {
      inputTokens: 120,
      outputTokens: 165,
      totalTokens: 285,
      estimatedCostUsd: 0,
    },
  };
}

