/**
 * Browser-safe isolated synthetic demo fallback.
 *
 * Security & Architecture Invariants:
 * - Strictly dormant whenever the Express backend API is reachable.
 * - Activates ONLY if the user explicitly clicks "Try Interactive Demo" AND
 *   `POST /api/demo/login` returns HTTP 404 (static-only hosting with no Node.js server).
 * - Contains zero secrets, zero server-only imports, zero localStorage/sessionStorage usage,
 *   and NEVER touches real Supabase data or grants Platform Super Admin privileges (`isPlatformAdmin: false`).
 * - Populates all 15 Slate AI screens with rich, realistic, interconnected enterprise demo data
 *   and stateful in-memory mutations so users can explore the full platform.
 */

import type { SessionBootstrap, OrganizationOverviewPayload } from '../../server/session-context';
import type { CommandCenterPayload, GlobalSearchResultItem } from '../../server/command-center';
import type { ActionProposalRecord, AiExecutionRecord, StructuredAiResponse } from '../../lib/ai/types';
import type {
  AgentRecord,
  AgentRunRecord,
  AgentToolCallRecord,
  AgentToolCatalogItem,
  AgentsWorkspacePayload,
} from '../../lib/agents/types';
import type {
  BillingAuditLogRecord,
  BillingInvoiceRecord,
  BillingUsageRecord,
  BillingWorkspacePayload,
  OrgAdminPayload,
  OrgAuditLogRecord,
  OrgDepartmentRecord,
  OrgIntegrationRecord,
  OrgTeamRecord,
  OrganizationSubscriptionRecord,
  RolePermissionCatalogItem,
  SubscriptionPlanRecord,
} from '../../lib/billing/types';
import type {
  FlowApprovalRecord,
  FlowRunDetailPayload,
  FlowRunRecord,
  FlowRunStepRecord,
  FlowWorkflowDetailPayload,
  FlowWorkflowRecord,
  FlowWorkflowVersionRecord,
  FlowWorkspacePayload,
} from '../../lib/flow/types';
import type {
  PulseCategoryBreakdownItem,
  PulseDashboardRecord,
  PulseDatasetRecord,
  PulseKpiDefinitionRecord,
  PulseKpiSnapshotRecord,
  PulseNlAnalyticsResponse,
  PulseReportRecord,
  PulseTrendAnalysis,
  PulseWorkspacePayload,
} from '../../lib/pulse/types';
import type {
  ScoutFindingRecord,
  ScoutMissionRecord,
  ScoutReportRecord,
  ScoutSourceRecord,
  ScoutTopicRecord,
  ScoutWorkspacePayload,
} from '../../lib/scout/types';
import type {
  SignalAlertRecord,
  SignalEventRecord,
  SignalHistoryRecord,
  SignalRuleRecord,
  SignalSourceRecord,
  SignalWorkspacePayload,
} from '../../lib/signal/types';
import type { Json, TableRow, ThemePreference } from '../../lib/supabase/types';
import type {
  VaultComparisonResponse,
  VaultDocumentRecord,
  VaultDocumentVersionRecord,
  VaultKnowledgeSpace,
  VaultQaResponse,
  VaultSearchMatch,
} from '../../lib/vault/types';
import type {
  VerificationFindingRecord,
  VerificationJobRecord,
  VerifyAuditLogRecord,
  VerifyTemplateRecord,
} from '../../lib/verify/types';
import type { AiSendMessageResponse } from './api';
import { INITIAL_SLATE_AGENTS } from '../../lib/agents/catalog';
import { BUILTIN_FLOW_TEMPLATES } from '../../lib/flow/templates';
import { DEFAULT_INVOICE_VS_PO_RULES, DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY } from '../../lib/verify/templates';

const DEMO_USER_ID = '00000000-0000-4000-8000-000000000101';
const DEMO_ORG_ID = '00000000-0000-4000-8000-000000000201';
const DEMO_WS_OPS_ID = '00000000-0000-4000-8000-000000000301';
const DEMO_WS_FIN_ID = '00000000-0000-4000-8000-000000000302';
const DEMO_ROLE_OWNER_ID = '00000000-0000-4000-8000-000000000401';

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
let staticDemoVisitor: { fullName: string; email: string } = {
  fullName: 'Slate Demo User',
  email: 'demo@slateai.demo',
};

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

function nowIso(offsetMinutes = 0): string {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString();
}

function daysIso(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
  if (!init?.body || typeof init.body !== 'string') return {};
  try {
    const parsed = JSON.parse(init.body) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/* -------------------------------------------------------------------------- */
/* Stateful In-Memory Static Demo Store                                       */
/* -------------------------------------------------------------------------- */

interface StaticDemoStore {
  theme: ThemePreference;
  activeWorkspaceId: string;
  overview: OrganizationOverviewPayload;
  commandCenter: CommandCenterPayload;

  // Ask Slate
  conversations: TableRow<'ai_conversations'>[];
  messagesByConversation: Map<string, TableRow<'ai_messages'>[]>;
  aiActions: ActionProposalRecord[];
  aiExecutions: AiExecutionRecord[];

  // Agents
  agents: AgentRecord[];
  agentRuns: AgentRunRecord[];
  agentToolCalls: Map<string, AgentToolCallRecord[]>;
  toolCatalog: AgentToolCatalogItem[];

  // Vault
  vaultSpaces: VaultKnowledgeSpace[];
  vaultDocuments: VaultDocumentRecord[];
  vaultVersions: Map<string, VaultDocumentVersionRecord[]>;
  vaultChunks: Map<
    string,
    Array<{
      id: string;
      chunkIndex: number;
      pageOrSection: string;
      content: string;
      tokenEstimate: number;
    }>
  >;

  // Verify
  verifyTemplates: VerifyTemplateRecord[];
  verifyJobs: VerificationJobRecord[];
  verifyFindings: Map<string, VerificationFindingRecord[]>;
  verifyAuditLogs: VerifyAuditLogRecord[];

  // Flow
  flowWorkflows: FlowWorkflowRecord[];
  flowVersions: Map<string, FlowWorkflowVersionRecord[]>;
  flowRuns: FlowRunRecord[];
  flowSteps: Map<string, FlowRunStepRecord[]>;
  flowApprovals: FlowApprovalRecord[];

  // Scout, Signal, Pulse
  scoutMissions: ScoutMissionRecord[];
  scoutTopics: ScoutTopicRecord[];
  scoutSources: ScoutSourceRecord[];
  scoutFindings: ScoutFindingRecord[];
  scoutReports: ScoutReportRecord[];

  signalSources: SignalSourceRecord[];
  signalRules: SignalRuleRecord[];
  signalEvents: SignalEventRecord[];
  signalAlerts: SignalAlertRecord[];
  signalHistory: SignalHistoryRecord[];

  pulseDatasets: PulseDatasetRecord[];
  pulseKpis: PulseKpiDefinitionRecord[];
  pulseSnapshots: PulseKpiSnapshotRecord[];
  pulseTrends: PulseTrendAnalysis[];
  pulseDashboards: PulseDashboardRecord[];
  pulseReports: PulseReportRecord[];
  pulseCategoryBreakdowns: PulseCategoryBreakdownItem[];

  // Commercial Billing & Org Admin
  plans: SubscriptionPlanRecord[];
  subscription: OrganizationSubscriptionRecord;
  usageHistory: BillingUsageRecord[];
  invoices: BillingInvoiceRecord[];
  billingAuditLogs: BillingAuditLogRecord[];
  departments: OrgDepartmentRecord[];
  teams: OrgTeamRecord[];
  rolesCatalog: RolePermissionCatalogItem[];
  integrations: OrgIntegrationRecord[];
  orgAuditLogs: OrgAuditLogRecord[];
}

let storeInstance: StaticDemoStore | null = null;

function createInitialStaticDemoStore(): StaticDemoStore {
  const org = {
    id: DEMO_ORG_ID,
    name: 'Slate Enterprise Operations',
    slug: 'slate-enterprise-ops',
    accountType: 'business' as const,
    planTier: 'enterprise',
    roleKey: 'owner',
    roleName: 'Organization Owner',
    roleId: DEMO_ROLE_OWNER_ID,
  };

  const workspaces = [
    {
      id: DEMO_WS_OPS_ID,
      organizationId: DEMO_ORG_ID,
      name: 'Executive Operations',
      slug: 'executive-operations',
      description: 'Primary cross-functional workspace for Vault, Verify, Flow, Scout, Signal, Pulse, and AI Agents.',
      isDefault: true,
    },
    {
      id: DEMO_WS_FIN_ID,
      organizationId: DEMO_ORG_ID,
      name: 'Finance & Procurement',
      slug: 'finance-procurement',
      description: 'Invoice-to-PO reconciliation, vendor controls, and >$10k approval gates.',
      isDefault: false,
    },
  ];

  const members: OrganizationOverviewPayload['members'] = [
    {
      id: 'demo-mem-1',
      userId: DEMO_USER_ID,
      email: 'demo@slateai.demo',
      fullName: 'Slate Demo User',
      roleKey: 'owner',
      roleName: 'Organization Owner',
      status: 'active',
      joinedAt: daysIso(-45),
    },
    {
      id: 'demo-mem-2',
      userId: '00000000-0000-4000-8000-000000000102',
      email: 'elena.vance@slateai.demo',
      fullName: 'Elena Vance',
      roleKey: 'admin',
      roleName: 'Finance Controller',
      status: 'active',
      joinedAt: daysIso(-38),
    },
    {
      id: 'demo-mem-3',
      userId: '00000000-0000-4000-8000-000000000103',
      email: 'marcus.chen@slateai.demo',
      fullName: 'Marcus Chen',
      roleKey: 'analyst',
      roleName: 'Intelligence Analyst',
      status: 'active',
      joinedAt: daysIso(-22),
    },
    {
      id: 'demo-mem-4',
      userId: '00000000-0000-4000-8000-000000000104',
      email: 'priya.nair@slateai.demo',
      fullName: 'Priya Nair',
      roleKey: 'member',
      roleName: 'Operations Specialist',
      status: 'active',
      joinedAt: daysIso(-14),
    },
  ];

  const overview: OrganizationOverviewPayload = {
    organization: org,
    permissions: DEMO_PERMISSIONS,
    workspaces,
    members,
    workspaceMembers: members.map((m, i) => ({
      id: `demo-wsmem-${i + 1}`,
      workspaceId: DEMO_WS_OPS_ID,
      userId: m.userId,
      email: m.email,
      fullName: m.fullName,
      roleKey: m.roleKey,
      roleName: m.roleName,
    })),
    invitations: [
      {
        id: 'demo-inv-1',
        organizationId: DEMO_ORG_ID,
        workspaceId: DEMO_WS_FIN_ID,
        email: 'ap.auditor@slateai.demo',
        roleKey: 'analyst',
        roleName: 'Intelligence Analyst',
        status: 'pending',
        expiresAt: daysIso(7),
        createdAt: daysIso(-1),
      },
    ],
  };

  /* ---- Slate Vault ---- */
  const spaceFinId = 'demo-space-finance';
  const spaceSecId = 'demo-space-security';
  const spaceStratId = 'demo-space-strategy';

  const vaultSpaces: VaultKnowledgeSpace[] = [
    {
      id: spaceFinId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Finance & Procurement',
      slug: 'finance-procurement',
      description: 'Vendor invoices, purchase orders, and AP reconciliation packets.',
      isDefault: true,
      documentCount: 4,
      createdAt: daysIso(-30),
      updatedAt: nowIso(-45),
    },
    {
      id: spaceSecId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Security & Governance',
      slug: 'security-governance',
      description: 'SOC 2 Type II policies, RBAC standards, and AI approval guardrails.',
      isDefault: false,
      documentCount: 1,
      createdAt: daysIso(-28),
      updatedAt: nowIso(-240),
    },
    {
      id: spaceStratId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Executive Strategy',
      slug: 'executive-strategy',
      description: 'Board memos, quarterly operating plans, and market intelligence digests.',
      isDefault: false,
      documentCount: 1,
      createdAt: daysIso(-20),
      updatedAt: nowIso(-360),
    },
  ];

  const docInv1Id = 'demo-doc-inv-4108';
  const docPo1Id = 'demo-doc-po-882';
  const docSoc2Id = 'demo-doc-soc2-2026';
  const docBoardId = 'demo-doc-q4-memo';
  const docInv2Id = 'demo-doc-inv-4119';
  const docPo2Id = 'demo-doc-po-904';

  const vaultDocuments: VaultDocumentRecord[] = [
    {
      id: docInv1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      spaceId: spaceFinId,
      title: 'Vendor Invoice INV-2026-4108 — Apex Industrial Supply',
      fileName: 'INV-2026-4108-apex-industrial.pdf',
      mimeType: 'application/pdf',
      fileExtension: 'pdf',
      sizeBytes: 184_220,
      sha256Hash: 'demo-sha-4108',
      storageBucket: 'slate-vault-private',
      storagePath: `${DEMO_ORG_ID}/${DEMO_WS_OPS_ID}/${docInv1Id}/v1/INV-2026-4108-apex-industrial.pdf`,
      currentVersion: 1,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: 4,
      tokenCount: 1120,
      summaryText:
        'Vendor invoice INV-2026-4108 from Apex Industrial Supply LLC totaling $15,390.00 against PO-2026-882 (includes 12 optical sensor arrays and a $650 expedited freight surcharge).',
      summaryJson: {
        overview:
          'Invoice INV-2026-4108 totaling $15,390.00 against PO-2026-882. Flagged in Slate Verify for +2 unit quantity variance and unapproved freight surcharge.',
        keyPoints: [
          'Billed 12x Precision Optical Sensor Arrays ($10,200.00)',
          'Billed 8x Industrial Calibration Harnesses ($3,400.00)',
          'Includes $650.00 Expedited Freight Surcharge (not on PO)',
        ],
        entities: ['Apex Industrial Supply LLC', 'INV-2026-4108', 'PO-2026-882'],
        documentType: 'Vendor Invoice',
      },
      metadata: { vendor: 'Apex Industrial Supply LLC', totalUsd: 15390 },
      extractedTextPreview:
        'INVOICE INV-2026-4108 | Vendor: Apex Industrial Supply LLC | PO: PO-2026-882 | 1. Precision Optical Sensor Array Qty 12 @ $850 = $10,200 | 2. Calibration Harness Qty 8 @ $425 = $3,400 | 3. Expedited Freight $650 | Total: $15,390.00',
      uploadedBy: DEMO_USER_ID,
      indexedAt: nowIso(-180),
      createdAt: nowIso(-182),
      updatedAt: nowIso(-180),
    },
    {
      id: docPo1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      spaceId: spaceFinId,
      title: 'Purchase Order PO-2026-882 — Apex Industrial Supply',
      fileName: 'PO-2026-882-apex-industrial.pdf',
      mimeType: 'application/pdf',
      fileExtension: 'pdf',
      sizeBytes: 142_800,
      sha256Hash: 'demo-sha-882',
      storageBucket: 'slate-vault-private',
      storagePath: `${DEMO_ORG_ID}/${DEMO_WS_OPS_ID}/${docPo1Id}/v1/PO-2026-882-apex-industrial.pdf`,
      currentVersion: 1,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: 3,
      tokenCount: 880,
      summaryText:
        'Approved Purchase Order PO-2026-882 for Apex Industrial Supply, Inc. totaling $12,852.00 for 10 optical sensor arrays and 8 calibration harnesses.',
      summaryJson: {
        overview: 'Authorized PO-2026-882 totaling $12,852.00 with zero freight surcharge approved.',
        keyPoints: [
          'Authorized 10x Precision Optical Sensor Arrays ($8,500.00)',
          'Authorized 8x Industrial Calibration Harnesses ($3,400.00)',
          'Tax: $952.00 | Approved Total: $12,852.00',
        ],
        entities: ['Apex Industrial Supply, Inc.', 'PO-2026-882'],
        documentType: 'Purchase Order',
      },
      metadata: { vendor: 'Apex Industrial Supply, Inc.', totalUsd: 12852 },
      extractedTextPreview:
        'PURCHASE ORDER PO-2026-882 | Vendor: Apex Industrial Supply, Inc. | 1. Precision Optical Sensor Array Qty 10 @ $850 = $8,500 | 2. Calibration Harness Qty 8 @ $425 = $3,400 | Subtotal $11,900 | Tax $952 | Total: $12,852.00',
      uploadedBy: DEMO_USER_ID,
      indexedAt: nowIso(-320),
      createdAt: nowIso(-322),
      updatedAt: nowIso(-320),
    },
    {
      id: docSoc2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      spaceId: spaceSecId,
      title: 'SOC 2 Type II Controls Matrix & AI Governance Policy (FY2026)',
      fileName: 'soc2-controls-matrix-fy2026.pdf',
      mimeType: 'application/pdf',
      fileExtension: 'pdf',
      sizeBytes: 312_450,
      sha256Hash: 'demo-sha-soc2',
      storageBucket: 'slate-vault-private',
      storagePath: `${DEMO_ORG_ID}/${DEMO_WS_OPS_ID}/${docSoc2Id}/v2/soc2-controls-matrix-fy2026.pdf`,
      currentVersion: 2,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: 14,
      tokenCount: 4120,
      summaryText:
        'Establishes CC6.1 multi-tenant RLS isolation, CC7.2 least-privilege AI agent tool allowlists, and CC8.1 mandatory human approval gates for disbursements exceeding $10,000.',
      summaryJson: {
        overview: 'Enterprise SOC 2 Type II governance matrix covering RBAC, AI tool allowlists, and AP approval thresholds.',
        keyPoints: [
          'Control CC6.1 enforces server-verified authentication and PostgreSQL RLS isolation',
          'Control CC7.2 restricts AI agents to auditable least-privilege tool allowlists',
          'Control CC8.1 mandates human Controller sign-off for disbursements > $10,000',
        ],
        entities: ['SOC 2 Type II', 'CC6.1', 'CC7.2', 'CC8.1'],
        documentType: 'Compliance Policy',
      },
      metadata: { version: '2.0', owner: 'Security & Governance' },
      extractedTextPreview:
        'Control CC8.1: Financial disbursements exceeding $10,000 require deterministic invoice-vs-PO verification and explicit human approval gates in Slate Flow.',
      uploadedBy: '00000000-0000-4000-8000-000000000102',
      indexedAt: nowIso(-960),
      createdAt: daysIso(-12),
      updatedAt: nowIso(-960),
    },
    {
      id: docBoardId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      spaceId: spaceStratId,
      title: 'Q4 Executive Operating Memo & Margin Expansion Plan',
      fileName: 'q4-executive-operating-memo.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      fileExtension: 'docx',
      sizeBytes: 198_400,
      sha256Hash: 'demo-sha-memo',
      storageBucket: 'slate-vault-private',
      storagePath: `${DEMO_ORG_ID}/${DEMO_WS_OPS_ID}/${docBoardId}/v1/q4-executive-operating-memo.docx`,
      currentVersion: 1,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: 9,
      tokenCount: 2890,
      summaryText:
        'Highlights 64% reduction in AP reconciliation cycle time, invoice exception rate dropping from 9.4% to 2.1%, and Q4 MRR climbing to $456,000.',
      summaryJson: {
        overview: 'Quarterly executive operating brief synthesizing financial KPIs and workflow governance ROI.',
        keyPoints: [
          'Automated document verification cut AP reconciliation cycle time by 64%',
          'Invoice exception rate declined from 9.4% to 2.1%',
          'Expanding Slate Flow human approval gates to vendor onboarding in Q1',
        ],
        entities: ['North America Operations', 'Slate Flow', 'Slate Pulse'],
        documentType: 'Executive Memo',
      },
      metadata: { quarter: 'Q4 FY26' },
      extractedTextPreview:
        'Q4 EXECUTIVE OPERATING MEMO: Automated verification reduced accounts payable reconciliation cycle time by 64% across North America operations while lifting blended gross margin to 79.3%.',
      uploadedBy: DEMO_USER_ID,
      indexedAt: nowIso(-1440),
      createdAt: daysIso(-3),
      updatedAt: nowIso(-1440),
    },
    {
      id: docInv2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      spaceId: spaceFinId,
      title: 'Vendor Invoice INV-2026-4119 — Meridian Cloud Hardware',
      fileName: 'INV-2026-4119-meridian-hardware.pdf',
      mimeType: 'application/pdf',
      fileExtension: 'pdf',
      sizeBytes: 129_600,
      sha256Hash: 'demo-sha-4119',
      storageBucket: 'slate-vault-private',
      storagePath: `${DEMO_ORG_ID}/${DEMO_WS_OPS_ID}/${docInv2Id}/v1/INV-2026-4119-meridian-hardware.pdf`,
      currentVersion: 1,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: 3,
      tokenCount: 740,
      summaryText:
        'Clean-matched invoice INV-2026-4119 from Meridian Cloud Hardware Inc. totaling $6,696.00 against PO-2026-904.',
      summaryJson: {
        overview: 'Verified clean match to PO-2026-904 ($6,696.00) with zero discrepancies.',
        keyPoints: [
          '4x Rackmount Telemetry Gateways ($4,800.00)',
          '1x Annual Redundant Support SLA ($1,400.00)',
          'Tax $496.00 | Total $6,696.00 (Approved)',
        ],
        entities: ['Meridian Cloud Hardware Inc.', 'INV-2026-4119', 'PO-2026-904'],
        documentType: 'Vendor Invoice',
      },
      metadata: { vendor: 'Meridian Cloud Hardware Inc.', totalUsd: 6696 },
      extractedTextPreview:
        'INVOICE INV-2026-4119 | Vendor: Meridian Cloud Hardware Inc. | PO: PO-2026-904 | 4x Rackmount Telemetry Gateway ($4,800) + 1x Support SLA ($1,400) | Tax $496 | Total: $6,696.00',
      uploadedBy: '00000000-0000-4000-8000-000000000102',
      indexedAt: nowIso(-540),
      createdAt: nowIso(-545),
      updatedAt: nowIso(-540),
    },
    {
      id: docPo2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      spaceId: spaceFinId,
      title: 'Purchase Order PO-2026-904 — Meridian Cloud Hardware',
      fileName: 'PO-2026-904-meridian-hardware.pdf',
      mimeType: 'application/pdf',
      fileExtension: 'pdf',
      sizeBytes: 118_300,
      sha256Hash: 'demo-sha-904',
      storageBucket: 'slate-vault-private',
      storagePath: `${DEMO_ORG_ID}/${DEMO_WS_OPS_ID}/${docPo2Id}/v1/PO-2026-904-meridian-hardware.pdf`,
      currentVersion: 1,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: 3,
      tokenCount: 710,
      summaryText:
        'Approved Purchase Order PO-2026-904 for Meridian Cloud Hardware Inc. totaling $6,696.00.',
      summaryJson: {
        overview: 'Exact PO match for INV-2026-4119.',
        keyPoints: [
          'Authorized 4x Rackmount Telemetry Gateways ($4,800.00)',
          'Authorized 1x Annual Redundant Support SLA ($1,400.00)',
          'Total $6,696.00',
        ],
        entities: ['Meridian Cloud Hardware Inc.', 'PO-2026-904'],
        documentType: 'Purchase Order',
      },
      metadata: { vendor: 'Meridian Cloud Hardware Inc.', totalUsd: 6696 },
      extractedTextPreview:
        'PURCHASE ORDER PO-2026-904 | Vendor: Meridian Cloud Hardware Inc. | 4x Rackmount Telemetry Gateway ($4,800) + 1x Support SLA ($1,400) | Tax $496 | Total: $6,696.00',
      uploadedBy: '00000000-0000-4000-8000-000000000102',
      indexedAt: nowIso(-720),
      createdAt: nowIso(-725),
      updatedAt: nowIso(-720),
    },
  ];

  const vaultVersions = new Map<string, VaultDocumentVersionRecord[]>();
  const vaultChunks = new Map<
    string,
    Array<{ id: string; chunkIndex: number; pageOrSection: string; content: string; tokenEstimate: number }>
  >();

  for (const doc of vaultDocuments) {
    vaultVersions.set(doc.id, [
      {
        id: `ver-${doc.id}-v${doc.currentVersion}`,
        documentId: doc.id,
        versionNumber: doc.currentVersion,
        fileName: doc.fileName,
        mimeType: doc.mimeType,
        sizeBytes: doc.sizeBytes,
        sha256Hash: doc.sha256Hash,
        processingStatus: 'indexed',
        processingError: null,
        chunkCount: doc.chunkCount,
        summaryText: doc.summaryText,
        indexedAt: doc.indexedAt,
        createdAt: doc.createdAt,
      },
    ]);
    vaultChunks.set(doc.id, [
      {
        id: `chunk-${doc.id}-1`,
        chunkIndex: 0,
        pageOrSection: 'Page 1 — Executive Header & Terms',
        content: doc.extractedTextPreview ?? doc.summaryText ?? doc.title,
        tokenEstimate: 145,
      },
      {
        id: `chunk-${doc.id}-2`,
        chunkIndex: 1,
        pageOrSection: 'Page 2 — Line Items & Policy Clauses',
        content: (doc.summaryJson?.keyPoints ?? []).join(' • ') || doc.summaryText || doc.title,
        tokenEstimate: 112,
      },
    ]);
  }

  /* ---- Slate Verify ---- */
  const tplInvoicePoId = 'demo-verify-tpl-1';
  const verifyTemplates: VerifyTemplateRecord[] = [
    {
      id: tplInvoicePoId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      key: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
      name: 'Invoice vs. Purchase Order Verification',
      description:
        'Deterministic cross-document reconciliation comparing vendor identity, line-item quantities, unit pricing, tax arithmetic, and totals.',
      sourceDocLabel: 'Vendor Invoice',
      targetDocLabel: 'Purchase Order',
      rules: [...DEFAULT_INVOICE_VS_PO_RULES],
      isSystemDefault: true,
      createdAt: daysIso(-30),
      updatedAt: daysIso(-30),
    },
  ];

  const verifyJob1Id = 'demo-verify-job-1';
  const verifyJob2Id = 'demo-verify-job-2';

  const verifyJobs: VerificationJobRecord[] = [
    {
      id: verifyJob1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      templateId: tplInvoicePoId,
      templateKey: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
      title: 'INV-2026-4108 vs. PO-2026-882 (Apex Industrial Supply)',
      status: 'needs_human_review',
      sourceDocumentId: docInv1Id,
      targetDocumentId: docPo1Id,
      sourceDocumentTitle: vaultDocuments[0].title,
      targetDocumentTitle: vaultDocuments[1].title,
      sourceExtracted: {
        documentRole: 'invoice',
        documentId: docInv1Id,
        documentTitle: vaultDocuments[0].title,
        extractionMode: 'hybrid_ai_and_rules',
        vendorName: { value: 'Apex Industrial Supply LLC', rawText: 'Apex Industrial Supply LLC', confidence: 0.99, sourceReference: { documentId: docInv1Id, documentTitle: vaultDocuments[0].title, sectionOrLine: 'Header', excerpt: 'Vendor: Apex Industrial Supply LLC' } },
        invoiceNumber: { value: 'INV-2026-4108', rawText: 'INV-2026-4108', confidence: 0.99, sourceReference: null },
        purchaseOrderNumber: { value: 'PO-2026-882', rawText: 'PO-2026-882', confidence: 0.99, sourceReference: null },
        documentDate: { value: '2026-11-24', rawText: '2026-11-24', confidence: 0.98, sourceReference: null },
        currency: { value: 'USD', rawText: 'USD', confidence: 0.99, sourceReference: null },
        subtotalAmount: { value: 14250, rawText: '$14,250.00', confidence: 0.99, sourceReference: null },
        taxAmount: { value: 1140, rawText: '$1,140.00', confidence: 0.99, sourceReference: null },
        totalAmount: { value: 15390, rawText: '$15,390.00', confidence: 0.99, sourceReference: null },
        lineItems: [
          { lineNumber: 1, description: 'Precision Optical Sensor Array', quantity: 12, unitPrice: 850, lineTotal: 10200, confidence: 0.99, sourceReference: null },
          { lineNumber: 2, description: 'Industrial Calibration Harness', quantity: 8, unitPrice: 425, lineTotal: 3400, confidence: 0.99, sourceReference: null },
          { lineNumber: 3, description: 'Expedited Freight Surcharge', quantity: 1, unitPrice: 650, lineTotal: 650, confidence: 0.98, sourceReference: null },
        ],
        extractionNotes: ['Deterministic financial parser matched all totals and 3 line items.'],
      },
      targetExtracted: {
        documentRole: 'purchase_order',
        documentId: docPo1Id,
        documentTitle: vaultDocuments[1].title,
        extractionMode: 'hybrid_ai_and_rules',
        vendorName: { value: 'Apex Industrial Supply, Inc.', rawText: 'Apex Industrial Supply, Inc.', confidence: 0.99, sourceReference: null },
        invoiceNumber: { value: null, rawText: null, confidence: 1, sourceReference: null },
        purchaseOrderNumber: { value: 'PO-2026-882', rawText: 'PO-2026-882', confidence: 0.99, sourceReference: null },
        documentDate: { value: '2026-11-18', rawText: '2026-11-18', confidence: 0.98, sourceReference: null },
        currency: { value: 'USD', rawText: 'USD', confidence: 0.99, sourceReference: null },
        subtotalAmount: { value: 11900, rawText: '$11,900.00', confidence: 0.99, sourceReference: null },
        taxAmount: { value: 952, rawText: '$952.00', confidence: 0.99, sourceReference: null },
        totalAmount: { value: 12852, rawText: '$12,852.00', confidence: 0.99, sourceReference: null },
        lineItems: [
          { lineNumber: 1, description: 'Precision Optical Sensor Array', quantity: 10, unitPrice: 850, lineTotal: 8500, confidence: 0.99, sourceReference: null },
          { lineNumber: 2, description: 'Industrial Calibration Harness', quantity: 8, unitPrice: 425, lineTotal: 3400, confidence: 0.99, sourceReference: null },
        ],
        extractionNotes: ['Deterministic parser extracted 2 authorized PO line items.'],
      },
      overallResult: 'discrepancies_found',
      requiresHumanReview: true,
      reviewReason: 'Critical total amount variance (+$2,538.00 / +19.7%), quantity mismatch on Line 1, and unapproved freight surcharge.',
      aiModelId: 'gemini-4-hydrogen',
      aiConfidenceSummary: 0.98,
      findingCounts: { critical: 1, high: 2, medium: 0, low: 0, matches: 3, openForReview: 3 },
      reviewedBy: null,
      reviewedAt: null,
      reviewNotes: null,
      errorMessage: null,
      createdBy: DEMO_USER_ID,
      createdAt: nowIso(-95),
      updatedAt: nowIso(-94),
    },
    {
      id: verifyJob2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      templateId: tplInvoicePoId,
      templateKey: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
      title: 'INV-2026-4119 vs. PO-2026-904 (Meridian Cloud Hardware)',
      status: 'approved',
      sourceDocumentId: docInv2Id,
      targetDocumentId: docPo2Id,
      sourceDocumentTitle: vaultDocuments[4].title,
      targetDocumentTitle: vaultDocuments[5].title,
      sourceExtracted: null,
      targetExtracted: null,
      overallResult: 'passed',
      requiresHumanReview: false,
      reviewReason: null,
      aiModelId: 'gemini-4-hydrogen',
      aiConfidenceSummary: 0.99,
      findingCounts: { critical: 0, high: 0, medium: 0, low: 0, matches: 5, openForReview: 0 },
      reviewedBy: '00000000-0000-4000-8000-000000000102',
      reviewedAt: nowIso(-420),
      reviewNotes: 'All line items, tax ($496.00), and grand total ($6,696.00) matched exactly.',
      errorMessage: null,
      createdBy: DEMO_USER_ID,
      createdAt: nowIso(-460),
      updatedAt: nowIso(-420),
    },
  ];

  const verifyFindings = new Map<string, VerificationFindingRecord[]>([
    [
      verifyJob1Id,
      [
        {
          id: 'demo-vf-1',
          jobId: verifyJob1Id,
          ruleKey: 'total_amount_match',
          fieldName: 'totalAmount',
          category: 'mismatch',
          severity: 'critical',
          requiresHumanReview: true,
          title: 'Invoice Total exceeds Purchase Order by $2,538.00 (+19.7%)',
          description: 'Invoice total ($15,390.00) exceeds PO-2026-882 authorized total ($12,852.00), breaching 0.5% tolerance and SOC 2 CC8.1 $10k threshold.',
          sourceValue: '$15,390.00',
          targetValue: '$12,852.00',
          expectedRule: 'Within +/- 0.5% tolerance',
          aiConfidence: 0.99,
          sourceReference: { documentId: docInv1Id, documentTitle: vaultDocuments[0].title, sectionOrLine: 'Summary Totals', excerpt: 'Total: $15,390.00' },
          targetReference: { documentId: docPo1Id, documentTitle: vaultDocuments[1].title, sectionOrLine: 'Summary Totals', excerpt: 'Total: $12,852.00' },
          status: 'open',
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: nowIso(-94),
          updatedAt: nowIso(-94),
        },
        {
          id: 'demo-vf-2',
          jobId: verifyJob1Id,
          ruleKey: 'line_items_match',
          fieldName: 'lineItems[0].quantity',
          category: 'mismatch',
          severity: 'high',
          requiresHumanReview: true,
          title: 'Line 1 Quantity Mismatch: Precision Optical Sensor Array (12 vs 10)',
          description: 'Invoice bills 12 units ($10,200.00) whereas PO-2026-882 authorized 10 units ($8,500.00) — variance of +$1,700.00.',
          sourceValue: '12 units ($10,200.00)',
          targetValue: '10 units ($8,500.00)',
          expectedRule: 'Billed quantity must not exceed PO quantity',
          aiConfidence: 0.99,
          sourceReference: { documentId: docInv1Id, documentTitle: vaultDocuments[0].title, sectionOrLine: 'Line 1', excerpt: 'Precision Optical Sensor Array | Qty: 12 | Total: 10200.00' },
          targetReference: { documentId: docPo1Id, documentTitle: vaultDocuments[1].title, sectionOrLine: 'Line 1', excerpt: 'Precision Optical Sensor Array | Qty: 10 | Total: 8500.00' },
          status: 'open',
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: nowIso(-94),
          updatedAt: nowIso(-94),
        },
        {
          id: 'demo-vf-3',
          jobId: verifyJob1Id,
          ruleKey: 'line_items_match',
          fieldName: 'lineItems[2]',
          category: 'inconsistency',
          severity: 'high',
          requiresHumanReview: true,
          title: 'Unapproved Line Item: Expedited Freight Surcharge ($650.00)',
          description: 'Line item "Expedited Freight Surcharge" ($650.00) is present on INV-2026-4108 but absent from PO-2026-882.',
          sourceValue: '$650.00',
          targetValue: 'Not listed on PO',
          expectedRule: 'All invoiced line items must map to an approved PO line',
          aiConfidence: 0.98,
          sourceReference: { documentId: docInv1Id, documentTitle: vaultDocuments[0].title, sectionOrLine: 'Line 3', excerpt: '3. Expedited Freight Surcharge | Qty: 1 | Total: 650.00' },
          targetReference: null,
          status: 'open',
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: nowIso(-94),
          updatedAt: nowIso(-94),
        },
        {
          id: 'demo-vf-4',
          jobId: verifyJob1Id,
          ruleKey: 'po_number_match',
          fieldName: 'purchaseOrderNumber',
          category: 'match',
          severity: 'info',
          requiresHumanReview: false,
          title: 'PO Reference Number Verified (PO-2026-882)',
          description: 'Invoice purchase order reference matches target PO-2026-882 exactly.',
          sourceValue: 'PO-2026-882',
          targetValue: 'PO-2026-882',
          expectedRule: 'Exact cross-reference match',
          aiConfidence: 1.0,
          sourceReference: null,
          targetReference: null,
          status: 'accepted',
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: nowIso(-94),
          updatedAt: nowIso(-94),
        },
      ],
    ],
    [
      verifyJob2Id,
      [
        {
          id: 'demo-vf-5',
          jobId: verifyJob2Id,
          ruleKey: 'total_amount_match',
          fieldName: 'totalAmount',
          category: 'match',
          severity: 'info',
          requiresHumanReview: false,
          title: 'Invoice & PO Totals Reconciled Exactly ($6,696.00)',
          description: 'All line items, tax ($496.00), and grand total matched PO-2026-904 with zero variance.',
          sourceValue: '$6,696.00',
          targetValue: '$6,696.00',
          expectedRule: 'Within +/- 0.5% tolerance',
          aiConfidence: 0.99,
          sourceReference: null,
          targetReference: null,
          status: 'accepted',
          decidedBy: '00000000-0000-4000-8000-000000000102',
          decidedAt: nowIso(-420),
          decisionNote: 'Verified clean match',
          createdAt: nowIso(-459),
          updatedAt: nowIso(-420),
        },
      ],
    ],
  ]);

  const verifyAuditLogs: VerifyAuditLogRecord[] = [
    {
      id: 'demo-vaudit-1',
      jobId: verifyJob1Id,
      findingId: null,
      actorUserId: DEMO_USER_ID,
      actorName: 'Slate Demo User',
      eventType: 'job_created',
      summary: 'Created Invoice vs. Purchase Order verification job for INV-2026-4108.',
      details: { sourceDocumentId: docInv1Id, targetDocumentId: docPo1Id },
      createdAt: nowIso(-95),
    },
    {
      id: 'demo-vaudit-2',
      jobId: verifyJob1Id,
      findingId: null,
      actorUserId: null,
      actorName: 'Slate Verify Rule Engine',
      eventType: 'comparison_completed',
      summary: 'Deterministic comparison completed: discrepancies_found (3 findings awaiting human review).',
      details: { critical: 1, high: 2 },
      createdAt: nowIso(-94),
    },
    {
      id: 'demo-vaudit-3',
      jobId: verifyJob2Id,
      findingId: null,
      actorUserId: '00000000-0000-4000-8000-000000000102',
      actorName: 'Elena Vance',
      eventType: 'job_approved',
      summary: 'Approved clean-matched verification job INV-2026-4119 vs. PO-2026-904 ($6,696.00).',
      details: { overallResult: 'passed' },
      createdAt: nowIso(-420),
    },
  ];

  /* ---- AI Agents ---- */
  const agents: AgentRecord[] = INITIAL_SLATE_AGENTS.map((spec, idx) => ({
    id: `demo-agent-${idx + 1}`,
    organizationId: DEMO_ORG_ID,
    workspaceId: DEMO_WS_OPS_ID,
    key: spec.key,
    name: spec.name,
    roleType: spec.roleType,
    module: spec.module,
    objective: spec.objective,
    isEnabled: true,
    modelConfig: { ...spec.modelConfig },
    allowedTools: [...spec.allowedTools],
    knowledgePermissions: {
      ...spec.knowledgePermissions,
      allowedModules: [...spec.knowledgePermissions.allowedModules],
      allowedVaultSpaceIds: spec.knowledgePermissions.allowedVaultSpaceIds
        ? [...spec.knowledgePermissions.allowedVaultSpaceIds]
        : null,
    },
    executionLimits: { ...spec.executionLimits },
    approvalPolicy: { ...spec.approvalPolicy },
    isSystemDefault: true,
    createdAt: daysIso(-30),
    updatedAt: nowIso(-60),
  }));

  const financeAgent = agents.find((a) => a.key === 'finance_agent') ?? agents[0];
  const monitoringAgent = agents.find((a) => a.key === 'monitoring_agent') ?? agents[0];
  const reportingAgent = agents.find((a) => a.key === 'reporting_agent') ?? agents[0];

  const agentRuns: AgentRunRecord[] = [
    {
      id: 'demo-agent-run-1',
      agentId: financeAgent.id,
      agentKey: financeAgent.key,
      agentName: financeAgent.name,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      triggeredByUserId: DEMO_USER_ID,
      triggeredByName: 'Slate Demo User',
      flowRunId: null,
      goal: 'Audit INV-2026-4108 against PO-2026-882 and summarize variance findings.',
      status: 'completed',
      provider: 'gemini',
      modelId: financeAgent.modelConfig.modelId,
      inputTokens: 1120,
      outputTokens: 310,
      totalTokens: 1430,
      estimatedCostUsd: 0.0007,
      latencyMs: 910,
      stepsUsed: 2,
      toolCallsUsed: 1,
      output: {
        summary:
          'Detected a $2,538.00 variance between INV-2026-4108 ($15,390.00) and PO-2026-882 ($12,852.00) driven by +2 optical sensor units and an unapproved $650 freight surcharge.',
        findings: [
          'Precision Optical Sensor Array billed for 12 units vs 10 units on PO-2026-882 (+$1,700.00).',
          'Expedited Freight Surcharge ($650.00) is absent from the approved PO.',
          'SOC 2 CC8.1 mandates Finance Controller approval for disbursements above $10,000.',
        ],
        recommendedActions: [
          {
            toolName: 'record_processed_document',
            title: 'Hold INV-2026-4108 pending Finance Controller approval',
            summary: 'Requires verified human approval before payment ledger posting.',
            requiresApproval: true,
            status: 'pending_approval',
          },
        ],
        citations: [vaultDocuments[0].title, vaultDocuments[1].title, vaultDocuments[2].title],
      },
      errorCode: null,
      errorMessage: null,
      startedAt: nowIso(-88),
      completedAt: nowIso(-87),
      createdAt: nowIso(-88),
    },
    {
      id: 'demo-agent-run-2',
      agentId: monitoringAgent.id,
      agentKey: monitoringAgent.key,
      agentName: monitoringAgent.name,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      triggeredByUserId: '00000000-0000-4000-8000-000000000102',
      triggeredByName: 'Elena Vance',
      flowRunId: null,
      goal: 'Correlate open Signal threshold alerts with approval queue latency.',
      status: 'completed',
      provider: 'gemini',
      modelId: monitoringAgent.modelConfig.modelId,
      inputTokens: 880,
      outputTokens: 240,
      totalTokens: 1120,
      estimatedCostUsd: 0.0005,
      latencyMs: 740,
      stepsUsed: 2,
      toolCallsUsed: 1,
      output: {
        summary:
          'High-value AP invoice variance disputes coincided with Controller approval queue wait time rising from 92m to 148m (breaching the 120m SLA).',
        findings: [
          'CRITICAL rule alert on invoice_variance_usd ($2,538 > $1,500) requires Controller disposition.',
          'Approval wait time alert acknowledged by Marcus Chen.',
        ],
        recommendedActions: [
          {
            toolName: 'create_workspace_task',
            title: 'Assign backup Finance Controller reviewer during month-end close',
            summary: 'Prevents SLA breaches on >$10k approval gates.',
            requiresApproval: false,
            status: 'executed',
          },
        ],
        citations: ['Slate Signal — Invoice-to-PO Variance Threshold', 'Slate Signal — Approval Queue Age SLA'],
      },
      errorCode: null,
      errorMessage: null,
      startedAt: nowIso(-55),
      completedAt: nowIso(-54),
      createdAt: nowIso(-55),
    },
    {
      id: 'demo-agent-run-3',
      agentId: reportingAgent.id,
      agentKey: reportingAgent.key,
      agentName: reportingAgent.name,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      triggeredByUserId: DEMO_USER_ID,
      triggeredByName: 'Slate Demo User',
      flowRunId: null,
      goal: 'Compile November SQL-verified MRR, gross margin, and governance summary.',
      status: 'completed',
      provider: 'gemini',
      modelId: reportingAgent.modelConfig.modelId,
      inputTokens: 1290,
      outputTokens: 380,
      totalTokens: 1670,
      estimatedCostUsd: 0.0009,
      latencyMs: 990,
      stepsUsed: 3,
      toolCallsUsed: 1,
      output: {
        summary:
          'November MRR reached $456,000 (+7.0% MoM) with 79.3% blended gross margin across 133 active accounts and 97.9% verification pass rate.',
        findings: [
          'Enterprise segment reached $304,000 MRR across 50 accounts (+8.2% MoM).',
          'All 6 Vault documents indexed and cited across Verify and Ask Slate.',
        ],
        recommendedActions: [],
        citations: [vaultDocuments[3].title, 'Slate Pulse — Monthly SaaS Revenue & Margin Ledger'],
      },
      errorCode: null,
      errorMessage: null,
      startedAt: nowIso(-150),
      completedAt: nowIso(-149),
      createdAt: nowIso(-150),
    },
  ];

  const agentToolCalls = new Map<string, AgentToolCallRecord[]>([
    [
      'demo-agent-run-1',
      [
        {
          id: 'demo-tc-1',
          agentRunId: 'demo-agent-run-1',
          agentId: financeAgent.id,
          toolName: 'inspect_verify_jobs',
          authorizationStatus: 'authorized',
          executionStatus: 'completed',
          arguments: { status: 'needs_human_review', limit: 5 },
          result: { count: 1, topJob: verifyJobs[0].title },
          errorMessage: null,
          durationMs: 42,
          createdAt: nowIso(-88),
        },
      ],
    ],
    [
      'demo-agent-run-2',
      [
        {
          id: 'demo-tc-2',
          agentRunId: 'demo-agent-run-2',
          agentId: monitoringAgent.id,
          toolName: 'list_priority_alerts',
          authorizationStatus: 'authorized',
          executionStatus: 'completed',
          arguments: { status: 'open', limit: 10 },
          result: { openCount: 2, criticalCount: 1 },
          errorMessage: null,
          durationMs: 36,
          createdAt: nowIso(-55),
        },
      ],
    ],
    [
      'demo-agent-run-3',
      [
        {
          id: 'demo-tc-3',
          agentRunId: 'demo-agent-run-3',
          agentId: reportingAgent.id,
          toolName: 'read_workspace_metrics',
          authorizationStatus: 'authorized',
          executionStatus: 'completed',
          arguments: { period: '2026-11' },
          result: { mrrUsd: 456000, grossMarginPct: 79.27, activeAccounts: 133 },
          errorMessage: null,
          durationMs: 48,
          createdAt: nowIso(-150),
        },
      ],
    ],
  ]);

  const toolCatalog: AgentToolCatalogItem[] = [
    { name: 'search_vault_knowledge', displayName: 'Search Slate Vault', description: 'Semantic & lexical search across indexed workspace documents.', module: 'vault', kind: 'read', sensitivity: 'standard', requiresApproval: false, requiredPermission: 'vault.read', argumentsHint: '{ query, spaceId?, limit? }' },
    { name: 'inspect_verify_jobs', displayName: 'Inspect Verify Jobs', description: 'Reads cross-document verification jobs and open discrepancy findings.', module: 'verify', kind: 'read', sensitivity: 'standard', requiresApproval: false, requiredPermission: 'verify.read', argumentsHint: '{ status?, limit? }' },
    { name: 'list_priority_alerts', displayName: 'List Signal Alerts', description: 'Fetches open threshold alerts and AI contextual observations.', module: 'signal', kind: 'read', sensitivity: 'standard', requiresApproval: false, requiredPermission: 'signal.read', argumentsHint: '{ status?, priority? }' },
    { name: 'read_workspace_metrics', displayName: 'Read Pulse KPIs', description: 'Queries SQL-backed KPI snapshots and trend series from Slate Pulse.', module: 'pulse', kind: 'read', sensitivity: 'standard', requiresApproval: false, requiredPermission: 'pulse.read', argumentsHint: '{ period?, kpiKey? }' },
    { name: 'create_workspace_task', displayName: 'Create Workspace Task', description: 'Creates an assigned follow-up task in the active workspace.', module: 'core', kind: 'write', sensitivity: 'standard', requiresApproval: true, requiredPermission: 'workspace.read', argumentsHint: '{ title, module, priority }' },
    { name: 'record_processed_document', displayName: 'Post Approved AP Ledger Entry', description: 'Records post-approval financial disposition after verified human sign-off.', module: 'verify', kind: 'write', sensitivity: 'sensitive', requiresApproval: true, requiredPermission: 'verify.decide', argumentsHint: '{ documentId, disposition }' },
  ];

  /* ---- Slate Flow ---- */
  const flowWorkflows: FlowWorkflowRecord[] = BUILTIN_FLOW_TEMPLATES.map((tpl, idx) => ({
    id: `demo-flow-wf-${idx + 1}`,
    organizationId: DEMO_ORG_ID,
    workspaceId: DEMO_WS_OPS_ID,
    key: tpl.key,
    name: tpl.name,
    description: tpl.description,
    category: tpl.category,
    status: idx < 2 ? 'published' : 'draft',
    currentDraftVersion: 1,
    publishedVersion: idx < 2 ? 1 : null,
    publishedVersionId: idx < 2 ? `demo-flow-ver-${idx + 1}` : null,
    templateKey: tpl.key,
    createdAt: daysIso(-20 + idx * 4),
    updatedAt: nowIso(-20 - idx * 30),
  }));

  const flowVersions = new Map<string, FlowWorkflowVersionRecord[]>();
  BUILTIN_FLOW_TEMPLATES.forEach((tpl, idx) => {
    const wf = flowWorkflows[idx];
    flowVersions.set(wf.id, [
      {
        id: `demo-flow-ver-${idx + 1}`,
        workflowId: wf.id,
        organizationId: DEMO_ORG_ID,
        workspaceId: DEMO_WS_OPS_ID,
        versionNumber: 1,
        status: wf.status === 'published' ? 'published' : 'draft',
        graph: tpl.graph,
        validationSummary: {
          valid: true,
          errors: [],
          warnings: [],
          nodeCount: tpl.graph.nodes.length,
          edgeCount: tpl.graph.edges.length,
          triggerNodeId: tpl.graph.nodes[0]?.id ?? null,
          hasApprovalGate: tpl.graph.nodes.some((n) => n.type === 'approval'),
        },
        changeNote: 'Initial governed workflow release',
        publishedAt: wf.status === 'published' ? wf.createdAt : null,
        publishedBy: wf.status === 'published' ? DEMO_USER_ID : null,
        createdAt: wf.createdAt,
      },
    ]);
  });

  const flowRun1Id = 'demo-flow-run-1';
  const flowRun2Id = 'demo-flow-run-2';
  const flowApproval1Id = 'demo-flow-appr-1';

  const flowRuns: FlowRunRecord[] = [
    {
      id: flowRun1Id,
      workflowId: flowWorkflows[0].id,
      workflowName: flowWorkflows[0].name,
      workflowVersionId: 'demo-flow-ver-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      idempotencyKey: 'demo-seed-inv-2026-4108',
      triggerType: 'document_uploaded_trigger',
      triggerPayload: {
        sourceDocumentId: docInv1Id,
        targetDocumentId: docPo1Id,
        sourceDocumentTitle: vaultDocuments[0].title,
        targetDocumentTitle: vaultDocuments[1].title,
        amountUsd: 15390,
      },
      context: {
        verify: {
          jobId: verifyJob1Id,
          overallResult: 'discrepancies_found',
          requiresHumanReview: true,
          openForReviewCount: 3,
        },
      },
      status: 'waiting_approval',
      currentNodeId: 'approval_finance_gate',
      pendingApprovalId: flowApproval1Id,
      attemptCount: 1,
      maxRetries: 3,
      errorMessage: null,
      startedAt: nowIso(-22),
      completedAt: null,
      triggeredBy: DEMO_USER_ID,
      triggeredByName: 'Slate Demo User',
      createdAt: nowIso(-22),
      updatedAt: nowIso(-20),
    },
    {
      id: flowRun2Id,
      workflowId: flowWorkflows[0].id,
      workflowName: flowWorkflows[0].name,
      workflowVersionId: 'demo-flow-ver-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      idempotencyKey: 'demo-seed-inv-2026-4119',
      triggerType: 'document_uploaded_trigger',
      triggerPayload: {
        sourceDocumentId: docInv2Id,
        targetDocumentId: docPo2Id,
        sourceDocumentTitle: vaultDocuments[4].title,
        targetDocumentTitle: vaultDocuments[5].title,
        amountUsd: 6696,
      },
      context: {
        verify: { jobId: verifyJob2Id, overallResult: 'passed', requiresHumanReview: false, openForReviewCount: 0 },
        approval: { decision: 'approved', decidedByName: 'Elena Vance' },
      },
      status: 'completed',
      currentNodeId: 'action_process_approved',
      pendingApprovalId: null,
      attemptCount: 1,
      maxRetries: 3,
      errorMessage: null,
      startedAt: nowIso(-430),
      completedAt: nowIso(-418),
      triggeredBy: '00000000-0000-4000-8000-000000000102',
      triggeredByName: 'Elena Vance',
      createdAt: nowIso(-430),
      updatedAt: nowIso(-418),
    },
  ];

  const flowSteps = new Map<string, FlowRunStepRecord[]>([
    [
      flowRun1Id,
      [
        {
          id: 'demo-fstep-1',
          runId: flowRun1Id,
          workflowId: flowWorkflows[0].id,
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_OPS_ID,
          nodeId: 'trigger_doc_upload',
          nodeType: 'trigger',
          nodeLabel: 'Document Uploaded',
          sequenceNumber: 1,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 1,
          idempotencyToken: 'step-1',
          input: { documentTitle: vaultDocuments[0].title },
          output: { accepted: true },
          branchTaken: 'default',
          errorMessage: null,
          nextRetryAt: null,
          startedAt: nowIso(-22),
          completedAt: nowIso(-22),
          createdAt: nowIso(-22),
          updatedAt: nowIso(-22),
        },
        {
          id: 'demo-fstep-2',
          runId: flowRun1Id,
          workflowId: flowWorkflows[0].id,
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_OPS_ID,
          nodeId: 'action_vault_check',
          nodeType: 'action',
          nodeLabel: 'Vault Ingestion Check',
          sequenceNumber: 2,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 3,
          idempotencyToken: 'step-2',
          input: { sourceDocumentId: docInv1Id, targetDocumentId: docPo1Id },
          output: { indexed: true, chunksVerified: 7 },
          branchTaken: 'default',
          errorMessage: null,
          nextRetryAt: null,
          startedAt: nowIso(-22),
          completedAt: nowIso(-21),
          createdAt: nowIso(-22),
          updatedAt: nowIso(-21),
        },
        {
          id: 'demo-fstep-3',
          runId: flowRun1Id,
          workflowId: flowWorkflows[0].id,
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_OPS_ID,
          nodeId: 'action_verify_docs',
          nodeType: 'action',
          nodeLabel: 'Verify Invoice vs. PO',
          sequenceNumber: 3,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 3,
          idempotencyToken: 'step-3',
          input: { templateKey: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY },
          output: { overallResult: 'discrepancies_found', openFindings: 3, varianceUsd: 2538 },
          branchTaken: 'default',
          errorMessage: null,
          nextRetryAt: null,
          startedAt: nowIso(-21),
          completedAt: nowIso(-20),
          createdAt: nowIso(-21),
          updatedAt: nowIso(-20),
        },
        {
          id: 'demo-fstep-4',
          runId: flowRun1Id,
          workflowId: flowWorkflows[0].id,
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_OPS_ID,
          nodeId: 'approval_finance_gate',
          nodeType: 'approval',
          nodeLabel: 'Finance Approval Gate',
          sequenceNumber: 4,
          status: 'waiting_approval',
          attemptCount: 1,
          maxAttempts: 1,
          idempotencyToken: 'step-4',
          input: { requiredPermission: 'verify.decide' },
          output: null,
          branchTaken: null,
          errorMessage: null,
          nextRetryAt: null,
          startedAt: nowIso(-20),
          completedAt: null,
          createdAt: nowIso(-20),
          updatedAt: nowIso(-20),
        },
      ],
    ],
    [
      flowRun2Id,
      [
        {
          id: 'demo-fstep-5',
          runId: flowRun2Id,
          workflowId: flowWorkflows[0].id,
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_OPS_ID,
          nodeId: 'action_verify_docs',
          nodeType: 'action',
          nodeLabel: 'Verify Invoice vs. PO',
          sequenceNumber: 1,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 3,
          idempotencyToken: 'step-5',
          input: { sourceDocumentId: docInv2Id, targetDocumentId: docPo2Id },
          output: { overallResult: 'passed', openFindings: 0 },
          branchTaken: 'default',
          errorMessage: null,
          nextRetryAt: null,
          startedAt: nowIso(-430),
          completedAt: nowIso(-428),
          createdAt: nowIso(-430),
          updatedAt: nowIso(-428),
        },
        {
          id: 'demo-fstep-6',
          runId: flowRun2Id,
          workflowId: flowWorkflows[0].id,
          organizationId: DEMO_ORG_ID,
          workspaceId: DEMO_WS_OPS_ID,
          nodeId: 'action_process_approved',
          nodeType: 'action',
          nodeLabel: 'Process Approved Document',
          sequenceNumber: 2,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 3,
          idempotencyToken: 'step-6',
          input: { disposition: 'approved_for_payment' },
          output: { recorded: true, approvalVerified: true, amountUsd: 6696 },
          branchTaken: 'approved',
          errorMessage: null,
          nextRetryAt: null,
          startedAt: nowIso(-419),
          completedAt: nowIso(-418),
          createdAt: nowIso(-419),
          updatedAt: nowIso(-418),
        },
      ],
    ],
  ]);

  const flowApprovals: FlowApprovalRecord[] = [
    {
      id: flowApproval1Id,
      runId: flowRun1Id,
      stepId: 'demo-fstep-4',
      workflowId: flowWorkflows[0].id,
      workflowName: flowWorkflows[0].name,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      nodeId: 'approval_finance_gate',
      title: 'Approve Verified Document: Vendor Invoice INV-2026-4108 — Apex Industrial Supply',
      summary:
        'Verification result: discrepancies_found ($2,538.00 variance). 3 findings flagged for human review. Authorize post-approval AP processing or reject to escalate dispute.',
      requiredPermission: 'verify.decide',
      status: 'pending',
      requestedBy: DEMO_USER_ID,
      requestedByName: 'Slate Flow Worker',
      decidedBy: null,
      decidedByName: null,
      decisionNote: null,
      decidedAt: null,
      createdAt: nowIso(-20),
      updatedAt: nowIso(-20),
    },
  ];

  /* ---- Ask Slate ---- */
  const conv1Id = 'demo-conv-1';
  const conv2Id = 'demo-conv-2';

  const conversations: TableRow<'ai_conversations'>[] = [
    {
      id: conv1Id,
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_OPS_ID,
      user_id: DEMO_USER_ID,
      title: 'Q4 Invoice Variance & SOC 2 Governance Check',
      model_id: 'gemini-4-hydrogen',
      status: 'active',
      last_message_at: nowIso(-58),
      created_at: nowIso(-60),
      updated_at: nowIso(-58),
    },
    {
      id: conv2Id,
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_OPS_ID,
      user_id: DEMO_USER_ID,
      title: 'Executive Revenue Trajectory & Competitive Briefing',
      model_id: 'gemini-4-hydrogen',
      status: 'active',
      last_message_at: nowIso(-185),
      created_at: nowIso(-190),
      updated_at: nowIso(-185),
    },
  ];

  const structured1: StructuredAiResponse = {
    summary:
      'INV-2026-4108 exceeds PO-2026-882 by $2,538.00 (+19.7%) and requires Finance Controller sign-off under SOC 2 CC8.1.',
    answer:
      'Based on your indexed Vault documents and active Slate Verify findings:\n\n1. **Quantity Variance**: Invoice INV-2026-4108 bills **12 units** of Precision Optical Sensor Array ($10,200), whereas PO-2026-882 authorized **10 units** ($8,500).\n2. **Unapproved Line Item**: A **$650.00 Expedited Freight Surcharge** appears on the invoice without PO authorization.\n3. **Governance Policy**: Per SOC 2 Control **CC8.1**, disbursements above $10,000 require explicit human approval in Slate Flow before payment release.',
    confidence: 'high',
    citations: [
      { sourceId: docInv1Id, title: vaultDocuments[0].title, module: 'vault', excerpt: '1. Precision Optical Sensor Array | Qty: 12 | Total: $10,200; Grand Total: $15,390.00', isDemo: true },
      { sourceId: docSoc2Id, title: vaultDocuments[2].title, module: 'vault', excerpt: 'Control CC8.1: Financial disbursements exceeding $10,000 require dual verification and explicit human approval gates.', isDemo: true },
    ],
    followUpSuggestions: [
      'Draft a vendor dispute notice for the $650 freight surcharge',
      'Inspect open approval gates in Slate Flow',
      'Compare November MRR against our $450,000 target',
    ],
    proposedActions: [],
    dataLimitations: ['Interactive Demo sandbox data — representative enterprise fixtures.'],
  };

  const structured2: StructuredAiResponse = {
    summary:
      'November MRR reached $456,000 (+7.0% MoM) with 79.3% blended gross margin across 133 active accounts.',
    answer:
      'Synthesized from Slate Pulse SQL-backed KPIs, Slate Vault memos, and Slate Scout competitive tracking:\n\n1. **SQL-Verified Revenue**: Monthly Recurring Revenue climbed from $328,000 in June to **$456,000 in November 2026** (+39.0% over 6 months).\n2. **Gross Margin**: Blended Gross Margin reached **79.3%**, beating the 78.0% target.\n3. **Competitive Intelligence**: Northstar Ops launched an 8% volume tier above 100 seats, while Vanguard Analytics released a basic AP detector lacking deterministic approval gates.',
    confidence: 'high',
    citations: [
      { sourceId: docBoardId, title: vaultDocuments[3].title, module: 'vault', excerpt: 'Automated document verification cut AP reconciliation cycle time by 64%.', isDemo: true },
    ],
    followUpSuggestions: [
      'Show Enterprise vs Mid-Market revenue breakdown in Slate Pulse',
      'Review Slate Scout competitor matrix',
    ],
    proposedActions: [],
    dataLimitations: ['Interactive Demo sandbox data — representative enterprise fixtures.'],
  };

  const messagesByConversation = new Map<string, TableRow<'ai_messages'>[]>([
    [
      conv1Id,
      [
        {
          id: 'demo-msg-1',
          conversation_id: conv1Id,
          organization_id: DEMO_ORG_ID,
          workspace_id: DEMO_WS_OPS_ID,
          user_id: DEMO_USER_ID,
          role: 'user',
          content: 'Why is INV-2026-4108 flagged for human review, and which internal policy applies?',
          attachments_json: [] as Json,
          structured_response_json: null,
          citations_json: [] as Json,
          provider: 'gemini',
          model_id: 'gemini-4-hydrogen',
          token_usage_json: null,
          created_at: nowIso(-60),
        },
        {
          id: 'demo-msg-2',
          conversation_id: conv1Id,
          organization_id: DEMO_ORG_ID,
          workspace_id: DEMO_WS_OPS_ID,
          user_id: DEMO_USER_ID,
          role: 'assistant',
          content: structured1.answer,
          attachments_json: [] as Json,
          structured_response_json: structured1 as unknown as Json,
          citations_json: structured1.citations as unknown as Json,
          provider: 'gemini',
          model_id: 'gemini-4-hydrogen',
          token_usage_json: { inputTokens: 920, outputTokens: 164, totalTokens: 1084, estimatedCostUsd: 0.0012 } as Json,
          created_at: nowIso(-58),
        },
      ],
    ],
    [
      conv2Id,
      [
        {
          id: 'demo-msg-3',
          conversation_id: conv2Id,
          organization_id: DEMO_ORG_ID,
          workspace_id: DEMO_WS_OPS_ID,
          user_id: DEMO_USER_ID,
          role: 'user',
          content: 'Give me an executive summary of our Q4 revenue performance and top competitor shifts.',
          attachments_json: [] as Json,
          structured_response_json: null,
          citations_json: [] as Json,
          provider: 'gemini',
          model_id: 'gemini-4-hydrogen',
          token_usage_json: null,
          created_at: nowIso(-190),
        },
        {
          id: 'demo-msg-4',
          conversation_id: conv2Id,
          organization_id: DEMO_ORG_ID,
          workspace_id: DEMO_WS_OPS_ID,
          user_id: DEMO_USER_ID,
          role: 'assistant',
          content: structured2.answer,
          attachments_json: [] as Json,
          structured_response_json: structured2 as unknown as Json,
          citations_json: structured2.citations as unknown as Json,
          provider: 'gemini',
          model_id: 'gemini-4-hydrogen',
          token_usage_json: { inputTokens: 1180, outputTokens: 210, totalTokens: 1390, estimatedCostUsd: 0.0015 } as Json,
          created_at: nowIso(-185),
        },
      ],
    ],
  ]);

  const aiActions: ActionProposalRecord[] = [
    {
      id: 'demo-ai-act-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      conversationId: conv1Id,
      messageId: 'demo-msg-2',
      executionId: 'demo-ai-exec-1',
      proposedByUserId: DEMO_USER_ID,
      toolName: 'create_workspace_task',
      title: 'Request credit memo from Apex Industrial Supply for $650 freight surcharge',
      summary: 'Creates a high-priority follow-up task in Finance & Procurement linked to INV-2026-4108.',
      arguments: { title: 'Request $650 freight credit memo from Apex Industrial Supply', module: 'verify', priority: 'high' },
      sensitivity: 'standard',
      requiresApproval: true,
      requiredPermission: 'org.read',
      state: 'pending_approval',
      approvedBy: null,
      approvedAt: null,
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      executedBy: null,
      executedAt: null,
      executionResult: null,
      errorMessage: null,
      createdAt: nowIso(-58),
      updatedAt: nowIso(-58),
    },
    {
      id: 'demo-ai-act-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      conversationId: conv2Id,
      messageId: 'demo-msg-4',
      executionId: 'demo-ai-exec-2',
      proposedByUserId: DEMO_USER_ID,
      toolName: 'create_workspace_task',
      title: 'Share November SQL-Verified Pulse Report with Q4 Board Committee',
      summary: 'Logs a board distribution task with verified MRR and gross margin references.',
      arguments: { title: 'Distribute November Pulse Report to Board Committee', module: 'pulse', priority: 'medium' },
      sensitivity: 'standard',
      requiresApproval: true,
      requiredPermission: 'org.read',
      state: 'completed',
      approvedBy: DEMO_USER_ID,
      approvedAt: nowIso(-180),
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      executedBy: DEMO_USER_ID,
      executedAt: nowIso(-179),
      executionResult: { taskCreated: true, status: 'open' },
      errorMessage: null,
      createdAt: nowIso(-184),
      updatedAt: nowIso(-179),
    },
  ];

  const aiExecutions: AiExecutionRecord[] = [
    {
      id: 'demo-ai-exec-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      conversationId: conv1Id,
      messageId: 'demo-msg-2',
      userId: DEMO_USER_ID,
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      promptTemplateId: 'ask_slate_grounded_v1',
      status: 'completed',
      latencyMs: 840,
      inputTokens: 920,
      outputTokens: 164,
      totalTokens: 1084,
      estimatedCostUsd: 0.0012,
      safetyFlags: [],
      errorCode: null,
      errorMessage: null,
      createdAt: nowIso(-58),
      completedAt: nowIso(-58),
    },
    {
      id: 'demo-ai-exec-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      conversationId: conv2Id,
      messageId: 'demo-msg-4',
      userId: DEMO_USER_ID,
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      promptTemplateId: 'ask_slate_grounded_v1',
      status: 'completed',
      latencyMs: 960,
      inputTokens: 1180,
      outputTokens: 210,
      totalTokens: 1390,
      estimatedCostUsd: 0.0015,
      safetyFlags: [],
      errorCode: null,
      errorMessage: null,
      createdAt: nowIso(-185),
      completedAt: nowIso(-185),
    },
  ];

  /* ---- Slate Scout ---- */
  const scoutM1Id = 'demo-scout-m1';
  const scoutM2Id = 'demo-scout-m2';
  const scoutT1Id = 'demo-scout-t1';
  const scoutT2Id = 'demo-scout-t2';
  const scoutS1Id = 'demo-scout-s1';
  const scoutS2Id = 'demo-scout-s2';

  const scoutMissions: ScoutMissionRecord[] = [
    {
      id: scoutM1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      title: 'Enterprise AI Governance & Workflow Competitors',
      objective: 'Track pricing tiers, compliance certifications, and workflow launches across enterprise intelligence vendors.',
      missionType: 'competitor_research',
      status: 'active',
      scheduleCadence: 'daily',
      nextRunAt: nowIso(720),
      lastRunAt: nowIso(-90),
      competitorNames: ['Northstar Ops', 'Vanguard Analytics', 'Meridian Cloud'],
      isDemo: true,
      createdAt: daysIso(-6),
      updatedAt: nowIso(-90),
    },
    {
      id: scoutM2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      title: 'EU AI Act & Financial Audit Regulatory Watch',
      objective: 'Monitor public guidance affecting human-in-the-loop approvals, deterministic audit trails, and AP verification controls.',
      missionType: 'regulatory_watch',
      status: 'active',
      scheduleCadence: 'weekly',
      nextRunAt: nowIso(4320),
      lastRunAt: nowIso(-360),
      competitorNames: [],
      isDemo: true,
      createdAt: daysIso(-10),
      updatedAt: nowIso(-360),
    },
  ];

  const scoutTopics: ScoutTopicRecord[] = [
    {
      id: scoutT1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM1Id,
      name: 'Enterprise Tiered Pricing & Volume Discounts',
      keywords: ['enterprise pricing', 'volume discount', 'SOC 2', 'seat tier'],
      category: 'pricing',
      priority: 'high',
      isActive: true,
      createdAt: daysIso(-6),
    },
    {
      id: scoutT2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM2Id,
      name: 'Automated Financial Control Guidance',
      keywords: ['EU AI Act', 'human oversight', 'audit log', 'SOX'],
      category: 'regulatory',
      priority: 'high',
      isActive: true,
      createdAt: daysIso(-10),
    },
  ];

  const scoutSources: ScoutSourceRecord[] = [
    {
      id: scoutS1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Google Search Grounding (Gemini 4 Hydrogen)',
      sourceType: 'gemini_search_grounding',
      endpointUrl: null,
      domain: 'google.com',
      trustTier: 'primary',
      isEnabled: true,
      lastFetchedAt: nowIso(-90),
      lastStatus: 'ok',
      lastError: null,
      isDemo: true,
      createdAt: daysIso(-14),
    },
    {
      id: scoutS2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Enterprise Business & FinOps RSS Feed',
      sourceType: 'rss_feed',
      endpointUrl: 'https://feeds.reuters.com/reuters/businessNews',
      domain: 'reuters.com',
      trustTier: 'authorized',
      isEnabled: true,
      lastFetchedAt: nowIso(-180),
      lastStatus: 'ok',
      lastError: null,
      isDemo: true,
      createdAt: daysIso(-12),
    },
  ];

  const scoutFindings: ScoutFindingRecord[] = [
    {
      id: 'demo-sf-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM1Id,
      topicId: scoutT1Id,
      sourceId: scoutS2Id,
      findingType: 'pricing_shift',
      title: 'Northstar Ops introduces 8% enterprise volume tier for multi-workspace deployments',
      summary: 'Public pricing update introduces 8% discounting above 100 seats paired with mandatory annual audit add-ons.',
      competitorName: 'Northstar Ops',
      sourceProvider: 'manual_verified',
      sourceTitle: 'Enterprise Pricing Benchmark Archive (Demo)',
      sourceUrl: 'https://example.org/reports/northstar-enterprise-pricing-2026',
      sourceDomain: 'example.org',
      publishedAt: nowIso(-240),
      confidence: 0.91,
      citations: [{ title: 'Enterprise Pricing Benchmark Archive (Demo)', url: 'https://example.org/reports/northstar-enterprise-pricing-2026', domain: 'example.org', provider: 'manual_verified', publishedAt: nowIso(-240) }],
      isDemo: true,
      createdAt: nowIso(-240),
    },
    {
      id: 'demo-sf-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM2Id,
      topicId: scoutT2Id,
      sourceId: scoutS1Id,
      findingType: 'regulatory_update',
      title: 'EU AI Act operational guidance stresses deterministic audit logs for financial workflows',
      summary: 'Compliance working group emphasizes human-in-the-loop approval gates and deterministic rule traceability for disbursements above policy thresholds.',
      competitorName: null,
      sourceProvider: 'manual_verified',
      sourceTitle: 'EU Governance Working Paper (Demo)',
      sourceUrl: 'https://example.org/regulatory/eu-ai-act-financial-controls',
      sourceDomain: 'example.org',
      publishedAt: nowIso(-520),
      confidence: 0.89,
      citations: [{ title: 'EU Governance Working Paper (Demo)', url: 'https://example.org/regulatory/eu-ai-act-financial-controls', domain: 'example.org', provider: 'manual_verified', publishedAt: nowIso(-520) }],
      isDemo: true,
      createdAt: nowIso(-520),
    },
    {
      id: 'demo-sf-3',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM1Id,
      topicId: scoutT1Id,
      sourceId: scoutS2Id,
      findingType: 'competitor_move',
      title: 'Vanguard Analytics launches automated AP discrepancy detector for mid-market ERPs',
      summary: 'Release targets NetSuite and QuickBooks invoice matching without deterministic approval gates or SOC 2 CC8.1 dual-review enforcement.',
      competitorName: 'Vanguard Analytics',
      sourceProvider: 'manual_verified',
      sourceTitle: 'Enterprise FinOps Product Release Tracker (Demo)',
      sourceUrl: 'https://example.org/releases/vanguard-ap-detector-2026',
      sourceDomain: 'example.org',
      publishedAt: nowIso(-680),
      confidence: 0.87,
      citations: [{ title: 'Enterprise FinOps Product Release Tracker (Demo)', url: 'https://example.org/releases/vanguard-ap-detector-2026', domain: 'example.org', provider: 'manual_verified', publishedAt: nowIso(-680) }],
      isDemo: true,
      createdAt: nowIso(-680),
    },
    {
      id: 'demo-sf-4',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM1Id,
      topicId: scoutT1Id,
      sourceId: scoutS2Id,
      findingType: 'product_launch',
      title: 'Meridian Cloud adds EU Frankfurt data residency for regulated enterprise tenants',
      summary: 'Regional deployment expansion targets European industrial procurement teams requiring strict data locality.',
      competitorName: 'Meridian Cloud',
      sourceProvider: 'manual_verified',
      sourceTitle: 'Cloud Infrastructure Digest (Demo)',
      sourceUrl: 'https://example.org/news/meridian-eu-residency-2026',
      sourceDomain: 'example.org',
      publishedAt: nowIso(-980),
      confidence: 0.93,
      citations: [{ title: 'Cloud Infrastructure Digest (Demo)', url: 'https://example.org/news/meridian-eu-residency-2026', domain: 'example.org', provider: 'manual_verified', publishedAt: nowIso(-980) }],
      isDemo: true,
      createdAt: nowIso(-980),
    },
  ];

  const scoutReports: ScoutReportRecord[] = [
    {
      id: 'demo-srep-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      missionId: scoutM1Id,
      title: 'Weekly Competitive & Governance Intelligence Brief',
      executiveSummary:
        'Compiled from 4 verified market and regulatory findings. Competitors are expanding mid-market ERP matching and EU residency, while new EU AI Act financial guidance strengthens demand for Slate AI deterministic human-in-the-loop approval gates.',
      keyTakeaways: [
        'Northstar Ops introduced an 8% volume discount tier above 100 seats with paid audit add-ons.',
        'Vanguard Analytics lacks formal human approval gates on automated AP matching.',
        'EU AI Act guidance explicitly favors deterministic verification and immutable audit logs.',
      ],
      competitorMatrix: [
        { competitor: 'Northstar Ops', signalsCount: 1, latestMove: '8% volume discount tier above 100 seats', primarySourceDomain: 'example.org' },
        { competitor: 'Vanguard Analytics', signalsCount: 1, latestMove: 'Mid-market ERP AP discrepancy detector', primarySourceDomain: 'example.org' },
        { competitor: 'Meridian Cloud', signalsCount: 1, latestMove: 'EU Frankfurt data residency launch', primarySourceDomain: 'example.org' },
      ],
      citations: scoutFindings.flatMap((f) => f.citations),
      findingIds: scoutFindings.map((f) => f.id),
      generatedByProvider: 'verified_citations',
      isDemo: true,
      createdAt: nowIso(-120),
    },
  ];

  /* ---- Slate Signal ---- */
  const sigSrc1Id = 'demo-sig-src-1';
  const sigSrc2Id = 'demo-sig-src-2';
  const sigRule1Id = 'demo-sig-rule-1';
  const sigRule2Id = 'demo-sig-rule-2';
  const sigRule3Id = 'demo-sig-rule-3';
  const sigEv1Id = 'demo-sig-ev-1';
  const sigEv2Id = 'demo-sig-ev-2';
  const sigEv3Id = 'demo-sig-ev-3';

  const signalSources: SignalSourceRecord[] = [
    {
      id: sigSrc1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Accounts Payable Ledger Stream',
      sourceKey: 'ap.ledger.webhook',
      sourceType: 'webhook',
      description: 'Real-time invoice variance & disbursement telemetry from AP processing.',
      isEnabled: true,
      lastEventAt: nowIso(-35),
      isDemo: true,
      createdAt: daysIso(-20),
    },
    {
      id: sigSrc2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Operations SLA & Queue Monitor',
      sourceKey: 'ops.sla.telemetry',
      sourceType: 'internal_module',
      description: 'Tracks verification latency, failed workflow retries, and approval queue dwell time.',
      isEnabled: true,
      lastEventAt: nowIso(-75),
      isDemo: true,
      createdAt: daysIso(-18),
    },
  ];

  const signalRules: SignalRuleRecord[] = [
    {
      id: sigRule1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc1Id,
      name: 'Invoice-to-PO Variance Threshold',
      description: 'Triggers CRITICAL alert when invoice variance exceeds $1,500.',
      metricKey: 'invoice_variance_usd',
      operator: 'gt',
      thresholdValue: 1500,
      thresholdText: null,
      priority: 'critical',
      escalationTarget: 'Finance Controller',
      escalationSlaMinutes: 30,
      isEnabled: true,
      lastTriggeredAt: nowIso(-35),
      triggerCount: 1,
      isDemo: true,
      createdAt: daysIso(-15),
    },
    {
      id: sigRule2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc2Id,
      name: 'Approval Queue Age SLA',
      description: 'Triggers HIGH alert when pending approval wait time reaches 120 minutes.',
      metricKey: 'approval_wait_minutes',
      operator: 'gte',
      thresholdValue: 120,
      thresholdText: null,
      priority: 'high',
      escalationTarget: 'Operations Director',
      escalationSlaMinutes: 60,
      isEnabled: true,
      lastTriggeredAt: nowIso(-75),
      triggerCount: 1,
      isDemo: true,
      createdAt: daysIso(-15),
    },
    {
      id: sigRule3Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc1Id,
      name: 'Gross Margin Sudden Shift (> 4%)',
      description: 'Detects sudden period-over-period percentage swings in unit gross margin.',
      metricKey: 'gross_margin_pct',
      operator: 'pct_change_gt',
      thresholdValue: 4,
      thresholdText: null,
      priority: 'high',
      escalationTarget: 'VP Finance',
      escalationSlaMinutes: 120,
      isEnabled: true,
      lastTriggeredAt: null,
      triggerCount: 0,
      isDemo: true,
      createdAt: daysIso(-12),
    },
  ];

  const signalEvents: SignalEventRecord[] = [
    {
      id: sigEv1Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc1Id,
      eventType: 'invoice.verified',
      metricKey: 'invoice_variance_usd',
      metricValue: 2538,
      previousValue: 0,
      textValue: 'INV-2026-4108 vs PO-2026-882',
      payload: { invoiceNumber: 'INV-2026-4108', poNumber: 'PO-2026-882' },
      evaluatedRulesCount: 1,
      triggeredAlertsCount: 1,
      occurredAt: nowIso(-35),
      isDemo: true,
    },
    {
      id: sigEv2Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc2Id,
      eventType: 'approval.sla_check',
      metricKey: 'approval_wait_minutes',
      metricValue: 148,
      previousValue: 92,
      textValue: 'Controller sign-off queue',
      payload: { queue: 'finance-approvals' },
      evaluatedRulesCount: 1,
      triggeredAlertsCount: 1,
      occurredAt: nowIso(-75),
      isDemo: true,
    },
    {
      id: sigEv3Id,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc1Id,
      eventType: 'invoice.verified',
      metricKey: 'invoice_variance_usd',
      metricValue: 0,
      previousValue: 0,
      textValue: 'INV-2026-4119 vs PO-2026-904 (Clean Match)',
      payload: { invoiceNumber: 'INV-2026-4119', poNumber: 'PO-2026-904' },
      evaluatedRulesCount: 1,
      triggeredAlertsCount: 0,
      occurredAt: nowIso(-195),
      isDemo: true,
    },
  ];

  const signalAlerts: SignalAlertRecord[] = [
    {
      id: 'demo-sig-alert-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc1Id,
      ruleId: sigRule1Id,
      eventId: sigEv1Id,
      origin: 'rule_based',
      priority: 'critical',
      status: 'open',
      title: 'Invoice-to-PO Variance Threshold (invoice_variance_usd > 1500)',
      summary:
        'Deterministic rule triggered: invoice_variance_usd observed 2538 (> 1500) on INV-2026-4108 vs PO-2026-882.',
      ruleExpression: 'invoice_variance_usd > 1500',
      observedValue: '2538',
      thresholdDisplay: '1500',
      assignedToUserId: '00000000-0000-4000-8000-000000000102',
      assignedToName: 'Elena Vance',
      escalatedTo: 'Finance Controller',
      escalationLevel: 0,
      escalatedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNote: null,
      evidence: { invoiceNumber: 'INV-2026-4108', poNumber: 'PO-2026-882' },
      isDemo: true,
      createdAt: nowIso(-35),
      updatedAt: nowIso(-35),
    },
    {
      id: 'demo-sig-alert-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc2Id,
      ruleId: sigRule2Id,
      eventId: sigEv2Id,
      origin: 'rule_based',
      priority: 'high',
      status: 'acknowledged',
      title: 'Approval Queue Age SLA (approval_wait_minutes >= 120)',
      summary:
        'Deterministic rule triggered: approval_wait_minutes observed 148 (>= 120) on finance-approvals queue.',
      ruleExpression: 'approval_wait_minutes >= 120',
      observedValue: '148',
      thresholdDisplay: '120',
      assignedToUserId: '00000000-0000-4000-8000-000000000103',
      assignedToName: 'Marcus Chen',
      escalatedTo: 'Operations Director',
      escalationLevel: 0,
      escalatedAt: null,
      acknowledgedAt: nowIso(-52),
      resolvedAt: null,
      resolutionNote: null,
      evidence: { queue: 'finance-approvals', previousWaitMinutes: 92 },
      isDemo: true,
      createdAt: nowIso(-75),
      updatedAt: nowIso(-52),
    },
    {
      id: 'demo-sig-alert-3',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      sourceId: sigSrc2Id,
      ruleId: null,
      eventId: sigEv2Id,
      origin: 'ai_observation',
      priority: 'medium',
      status: 'open',
      title: 'AI Observation: Approval queue latency coincides with high-variance invoice spike',
      summary:
        'AI-generated contextual observation (non-rule): Approval wait time rose from 92m to 148m in the same 40-minute window as INV-2026-4108 ($2,538 variance). Human review recommended.',
      ruleExpression: null,
      observedValue: '2 correlated events',
      thresholdDisplay: 'AI contextual synthesis (non-rule)',
      assignedToUserId: null,
      assignedToName: null,
      escalatedTo: null,
      escalationLevel: 0,
      escalatedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNote: null,
      evidence: { originLabel: 'AI-Generated Observation (Human Review Required)' },
      isDemo: true,
      createdAt: nowIso(-28),
      updatedAt: nowIso(-28),
    },
  ];

  const signalHistory: SignalHistoryRecord[] = [
    {
      id: 'demo-sh-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      alertId: 'demo-sig-alert-3',
      ruleId: null,
      eventId: sigEv2Id,
      actionType: 'ai_observation_created',
      actorName: 'Slate AI Core',
      detail: 'Generated AI observation correlating invoice variance and approval queue latency.',
      createdAt: nowIso(-28),
    },
    {
      id: 'demo-sh-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      alertId: 'demo-sig-alert-1',
      ruleId: sigRule1Id,
      eventId: sigEv1Id,
      actionType: 'rule_triggered',
      actorName: 'Rule Engine',
      detail: 'Rule-based CRITICAL alert triggered: invoice_variance_usd = 2538 > 1500.',
      createdAt: nowIso(-35),
    },
    {
      id: 'demo-sh-3',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      alertId: 'demo-sig-alert-2',
      ruleId: sigRule2Id,
      eventId: sigEv2Id,
      actionType: 'acknowledged',
      actorName: 'Marcus Chen',
      detail: 'Acknowledged approval queue SLA alert and coordinated Controller triage.',
      createdAt: nowIso(-52),
    },
  ];

  /* ---- Slate Pulse ---- */
  const dsRevId = 'demo-pulse-ds-1';
  const kpiMrrId = 'demo-pulse-kpi-mrr';
  const kpiMarginId = 'demo-pulse-kpi-margin';
  const kpiAcctsId = 'demo-pulse-kpi-accts';

  const pulseDatasets: PulseDatasetRecord[] = [
    {
      id: dsRevId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Monthly SaaS Revenue & Margin Ledger (2026 H2)',
      datasetKey: 'saas_revenue_ledger_2026',
      description: 'Validated monthly revenue, COGS, gross profit, and active accounts by customer segment.',
      sourceSystem: 'erp_sql_export',
      schema: [
        { name: 'period', type: 'date', required: true },
        { name: 'segment', type: 'string', required: true },
        { name: 'revenue_usd', type: 'currency_usd', required: true },
        { name: 'cogs_usd', type: 'currency_usd', required: true },
        { name: 'gross_profit_usd', type: 'currency_usd', required: true },
        { name: 'active_accounts', type: 'number', required: true },
      ],
      rowCount: 12,
      validationStatus: 'validated',
      validationErrors: [],
      checksumSha256: 'demo-pulse-sha256-rev',
      isDemo: true,
      createdAt: daysIso(-15),
      updatedAt: nowIso(-60),
    },
  ];

  const pulseKpis: PulseKpiDefinitionRecord[] = [
    {
      id: kpiMrrId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      datasetId: dsRevId,
      kpiKey: 'monthly_recurring_revenue',
      name: 'Monthly Recurring Revenue',
      description: 'Total validated monthly recurring revenue across Enterprise and Mid-Market segments.',
      aggregation: 'sum',
      valueColumn: 'revenue_usd',
      denominatorColumn: null,
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'currency_usd',
      targetValue: 450000,
      direction: 'higher_is_better',
      sqlFormulaDisplay: 'SELECT SUM(revenue_usd) FROM saas_revenue_ledger_2026 GROUP BY period',
      isDemo: true,
      createdAt: daysIso(-15),
    },
    {
      id: kpiMarginId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      datasetId: dsRevId,
      kpiKey: 'gross_margin_pct',
      name: 'Blended Gross Margin',
      description: 'SQL ratio of SUM(gross_profit_usd) / SUM(revenue_usd) * 100.',
      aggregation: 'ratio',
      valueColumn: 'gross_profit_usd',
      denominatorColumn: 'revenue_usd',
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'percent',
      targetValue: 78,
      direction: 'higher_is_better',
      sqlFormulaDisplay: 'SELECT (SUM(gross_profit_usd) / SUM(revenue_usd)) * 100 FROM saas_revenue_ledger_2026',
      isDemo: true,
      createdAt: daysIso(-15),
    },
    {
      id: kpiAcctsId,
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      datasetId: dsRevId,
      kpiKey: 'active_customer_accounts',
      name: 'Active Customer Accounts',
      description: 'Total active paying organizations summed across Enterprise and Mid-Market.',
      aggregation: 'sum',
      valueColumn: 'active_accounts',
      denominatorColumn: null,
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'count',
      targetValue: 130,
      direction: 'higher_is_better',
      sqlFormulaDisplay: 'SELECT SUM(active_accounts) FROM saas_revenue_ledger_2026 GROUP BY period',
      isDemo: true,
      createdAt: daysIso(-15),
    },
  ];

  const mrrSeries = [
    { periodLabel: '2026-06', value: 328000, rowCount: 2 },
    { periodLabel: '2026-07', value: 352500, rowCount: 2 },
    { periodLabel: '2026-08', value: 375000, rowCount: 2 },
    { periodLabel: '2026-09', value: 400500, rowCount: 2 },
    { periodLabel: '2026-10', value: 426000, rowCount: 2 },
    { periodLabel: '2026-11', value: 456000, rowCount: 2 },
  ];
  const marginSeries = [
    { periodLabel: '2026-06', value: 76.92, rowCount: 2 },
    { periodLabel: '2026-07', value: 77.26, rowCount: 2 },
    { periodLabel: '2026-08', value: 77.78, rowCount: 2 },
    { periodLabel: '2026-09', value: 78.23, rowCount: 2 },
    { periodLabel: '2026-10', value: 78.81, rowCount: 2 },
    { periodLabel: '2026-11', value: 79.27, rowCount: 2 },
  ];
  const acctsSeries = [
    { periodLabel: '2026-06', value: 96, rowCount: 2 },
    { periodLabel: '2026-07', value: 103, rowCount: 2 },
    { periodLabel: '2026-08', value: 110, rowCount: 2 },
    { periodLabel: '2026-09', value: 117, rowCount: 2 },
    { periodLabel: '2026-10', value: 125, rowCount: 2 },
    { periodLabel: '2026-11', value: 133, rowCount: 2 },
  ];

  const buildSnapshots = (
    kpi: PulseKpiDefinitionRecord,
    series: Array<{ periodLabel: string; value: number; rowCount: number }>,
  ): PulseKpiSnapshotRecord[] =>
    series.map((pt, i) => {
      const prev = i > 0 ? series[i - 1].value : null;
      const deltaPct = prev !== null ? Number((((pt.value - prev) / prev) * 100).toFixed(2)) : null;
      return {
        id: `demo-snap-${kpi.kpiKey}-${pt.periodLabel}`,
        organizationId: DEMO_ORG_ID,
        workspaceId: DEMO_WS_OPS_ID,
        kpiId: kpi.id,
        datasetId: dsRevId,
        periodLabel: pt.periodLabel,
        computedValue: pt.value,
        previousValue: prev,
        deltaPct,
        rowCount: pt.rowCount,
        sqlReference: `${kpi.sqlFormulaDisplay} WHERE period = '${pt.periodLabel}'`,
        calculationTrace: { rowsEvaluated: pt.rowCount, aggregation: kpi.aggregation },
        computedAt: nowIso(-60),
        isDemo: true,
      };
    });

  const pulseSnapshots: PulseKpiSnapshotRecord[] = [
    ...buildSnapshots(pulseKpis[0], mrrSeries),
    ...buildSnapshots(pulseKpis[1], marginSeries),
    ...buildSnapshots(pulseKpis[2], acctsSeries),
  ];

  const pulseTrends: PulseTrendAnalysis[] = [
    {
      kpiId: kpiMrrId,
      kpiName: 'Monthly Recurring Revenue',
      datasetName: pulseDatasets[0].name,
      unit: 'currency_usd',
      direction: 'higher_is_better',
      latestValue: 456000,
      latestFormatted: '$456,000',
      previousValue: 426000,
      deltaPct: 7.04,
      movingAverage3: 427500,
      slopePerPeriod: 25600,
      trendStatus: 'improving',
      targetGapPct: 1.33,
      sqlReference: pulseKpis[0].sqlFormulaDisplay,
      series: mrrSeries,
    },
    {
      kpiId: kpiMarginId,
      kpiName: 'Blended Gross Margin',
      datasetName: pulseDatasets[0].name,
      unit: 'percent',
      direction: 'higher_is_better',
      latestValue: 79.27,
      latestFormatted: '79.27%',
      previousValue: 78.81,
      deltaPct: 0.58,
      movingAverage3: 78.77,
      slopePerPeriod: 0.47,
      trendStatus: 'improving',
      targetGapPct: 1.63,
      sqlReference: pulseKpis[1].sqlFormulaDisplay,
      series: marginSeries,
    },
    {
      kpiId: kpiAcctsId,
      kpiName: 'Active Customer Accounts',
      datasetName: pulseDatasets[0].name,
      unit: 'count',
      direction: 'higher_is_better',
      latestValue: 133,
      latestFormatted: '133',
      previousValue: 125,
      deltaPct: 6.4,
      movingAverage3: 125,
      slopePerPeriod: 7.4,
      trendStatus: 'improving',
      targetGapPct: 2.31,
      sqlReference: pulseKpis[2].sqlFormulaDisplay,
      series: acctsSeries,
    },
  ];

  const pulseCategoryBreakdowns: PulseCategoryBreakdownItem[] = [
    {
      datasetId: dsRevId,
      datasetName: pulseDatasets[0].name,
      category: 'Enterprise',
      value: 1529500,
      rowCount: 6,
      sqlReference: "SELECT SUM(revenue_usd) FROM saas_revenue_ledger_2026 WHERE segment = 'Enterprise'",
    },
    {
      datasetId: dsRevId,
      datasetName: pulseDatasets[0].name,
      category: 'Mid-Market',
      value: 808500,
      rowCount: 6,
      sqlReference: "SELECT SUM(revenue_usd) FROM saas_revenue_ledger_2026 WHERE segment = 'Mid-Market'",
    },
  ];

  const pulseDashboards: PulseDashboardRecord[] = [
    {
      id: 'demo-pulse-dash-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Executive Financial & Operations Pulse',
      description: 'SQL-verified MRR trajectory, blended gross margin, and segment revenue breakdown.',
      layout: [
        { id: 'w-trend-mrr', widgetType: 'trend_line', title: 'Monthly Recurring Revenue Trend', kpiId: kpiMrrId, datasetId: dsRevId, span: 2 },
        { id: 'w-bar-seg', widgetType: 'category_bar', title: 'Cumulative Revenue by Segment', datasetId: dsRevId, groupByColumn: 'segment', valueColumn: 'revenue_usd', span: 1 },
        { id: 'w-snap-table', widgetType: 'snapshot_table', title: 'Historical KPI Snapshots', kpiId: kpiMarginId, datasetId: dsRevId, span: 1 },
      ],
      isDefault: true,
      isDemo: true,
      createdAt: daysIso(-14),
      updatedAt: nowIso(-60),
    },
    {
      id: 'demo-pulse-dash-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      name: 'Customer Growth & Gross Margin Review',
      description: 'Active account expansion velocity paired with margin efficiency.',
      layout: [
        { id: 'w-trend-margin', widgetType: 'trend_line', title: 'Blended Gross Margin (%)', kpiId: kpiMarginId, datasetId: dsRevId, span: 1 },
        { id: 'w-trend-accts', widgetType: 'trend_line', title: 'Active Customer Accounts', kpiId: kpiAcctsId, datasetId: dsRevId, span: 1 },
      ],
      isDefault: false,
      isDemo: true,
      createdAt: daysIso(-10),
      updatedAt: nowIso(-90),
    },
  ];

  const pulseReports: PulseReportRecord[] = [
    {
      id: 'demo-pulse-rep-1',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      dashboardId: 'demo-pulse-dash-1',
      title: 'November 2026 SQL-Verified Executive Performance Report',
      summary:
        'Monthly Recurring Revenue reached $456,000 (+7.04% MoM), beating the $450,000 target. Blended Gross Margin expanded to 79.27% across 133 active accounts.',
      metricsSnapshot: [
        { kpiName: 'Monthly Recurring Revenue', periodLabel: '2026-11', formattedValue: '$456,000', deltaPct: 7.04 },
        { kpiName: 'Blended Gross Margin', periodLabel: '2026-11', formattedValue: '79.27%', deltaPct: 0.58 },
        { kpiName: 'Active Customer Accounts', periodLabel: '2026-11', formattedValue: '133', deltaPct: 6.4 },
      ],
      trendFindings: [
        'MRR expanded 6 consecutive months at an average pace of +$25,600/month.',
        'Enterprise segment represents 65.4% of cumulative H2 revenue ($1.53M).',
        'Blended Gross Margin outperformed the 78.0% target by +127 bps.',
      ],
      calculationReferences: [
        { kpiId: kpiMrrId, kpiName: 'Monthly Recurring Revenue', datasetId: dsRevId, datasetName: pulseDatasets[0].name, periodLabel: '2026-11', computedValue: 456000, formattedValue: '$456,000', rowCount: 2, sqlReference: pulseKpis[0].sqlFormulaDisplay },
        { kpiId: kpiMarginId, kpiName: 'Blended Gross Margin', datasetId: dsRevId, datasetName: pulseDatasets[0].name, periodLabel: '2026-11', computedValue: 79.27, formattedValue: '79.27%', rowCount: 2, sqlReference: pulseKpis[1].sqlFormulaDisplay },
      ],
      isDemo: true,
      createdAt: nowIso(-45),
    },
    {
      id: 'demo-pulse-rep-2',
      organizationId: DEMO_ORG_ID,
      workspaceId: DEMO_WS_OPS_ID,
      dashboardId: 'demo-pulse-dash-2',
      title: 'Q4 Board Margin & Customer Expansion Digest',
      summary:
        'Customer base grew from 96 accounts in June to 133 in November (+38.5%), while Enterprise ARPU expansion drove steady gross margin lift.',
      metricsSnapshot: [
        { kpiName: 'Active Customer Accounts', periodLabel: '2026-11', formattedValue: '133', deltaPct: 6.4 },
        { kpiName: 'Blended Gross Margin', periodLabel: '2026-11', formattedValue: '79.27%', deltaPct: 0.58 },
      ],
      trendFindings: [
        'Net account additions averaged +7.4 organizations per month across H2.',
      ],
      calculationReferences: [
        { kpiId: kpiAcctsId, kpiName: 'Active Customer Accounts', datasetId: dsRevId, datasetName: pulseDatasets[0].name, periodLabel: '2026-11', computedValue: 133, formattedValue: '133', rowCount: 2, sqlReference: pulseKpis[2].sqlFormulaDisplay },
      ],
      isDemo: true,
      createdAt: nowIso(-420),
    },
  ];

  /* ---- Billing & Org Admin ---- */
  const fullModules = { vault: true, scout: true, signal: true, pulse: true, flow: true, verify: true, agents: true };
  const plans: SubscriptionPlanRecord[] = [
    {
      id: 'demo-plan-starter',
      planKey: 'starter',
      name: 'Starter',
      description: 'Core workspace intelligence with Slate Vault, Ask Slate, and Slate Pulse.',
      isActive: true,
      isPublic: true,
      sortOrder: 10,
      monthlyPriceCents: 9900,
      annualPriceCents: 99000,
      currency: 'usd',
      trialDays: 14,
      maxUsers: 10,
      maxWorkspaces: 3,
      aiTokensMonthlyLimit: 2_000_000,
      aiRequestsMonthlyLimit: 5_000,
      storageLimitMb: 5_000,
      workflowRunsMonthlyLimit: 500,
      moduleEntitlements: { vault: true, scout: false, signal: false, pulse: true, flow: false, verify: true, agents: false },
      stripeMonthlyPriceId: null,
      stripeAnnualPriceId: null,
      createdAt: daysIso(-90),
      updatedAt: daysIso(-10),
    },
    {
      id: 'demo-plan-growth',
      planKey: 'growth',
      name: 'Growth',
      description: 'Full multi-module enterprise intelligence suite with governed AI agents and approval flows.',
      isActive: true,
      isPublic: true,
      sortOrder: 20,
      monthlyPriceCents: 39900,
      annualPriceCents: 399000,
      currency: 'usd',
      trialDays: 14,
      maxUsers: 50,
      maxWorkspaces: 15,
      aiTokensMonthlyLimit: 15_000_000,
      aiRequestsMonthlyLimit: 35_000,
      storageLimitMb: 50_000,
      workflowRunsMonthlyLimit: 10_000,
      moduleEntitlements: fullModules,
      stripeMonthlyPriceId: null,
      stripeAnnualPriceId: null,
      createdAt: daysIso(-90),
      updatedAt: daysIso(-10),
    },
    {
      id: 'demo-plan-enterprise',
      planKey: 'enterprise',
      name: 'Enterprise',
      description: 'Dedicated governance controls, high-volume AI/storage quotas, custom entitlements, and SLA support.',
      isActive: true,
      isPublic: true,
      sortOrder: 30,
      monthlyPriceCents: 149900,
      annualPriceCents: 1499000,
      currency: 'usd',
      trialDays: 14,
      maxUsers: 500,
      maxWorkspaces: 100,
      aiTokensMonthlyLimit: 50_000_000,
      aiRequestsMonthlyLimit: 150_000,
      storageLimitMb: 512_000,
      workflowRunsMonthlyLimit: 50_000,
      moduleEntitlements: fullModules,
      stripeMonthlyPriceId: null,
      stripeAnnualPriceId: null,
      createdAt: daysIso(-90),
      updatedAt: daysIso(-10),
    },
  ];

  const subscription: OrganizationSubscriptionRecord = {
    id: 'demo-sub-1',
    organizationId: DEMO_ORG_ID,
    planId: plans[2].id,
    planKey: plans[2].planKey,
    planName: plans[2].name,
    status: 'trialing',
    billingInterval: 'annual',
    providerKey: 'stripe',
    providerCustomerId: 'cus_slate_demo_ent',
    providerSubscriptionId: null,
    trialStartsAt: daysIso(-4),
    trialEndsAt: daysIso(10),
    currentPeriodStart: daysIso(-4),
    currentPeriodEnd: daysIso(10),
    cancelAtPeriodEnd: false,
    canceledAt: null,
    entitlementOverrides: {},
    version: 1,
    createdAt: daysIso(-4),
    updatedAt: nowIso(-10),
  };

  const usageHistory: BillingUsageRecord[] = [
    {
      id: 'demo-usage-cur',
      organizationId: DEMO_ORG_ID,
      periodStart: daysIso(-4),
      periodEnd: daysIso(10),
      activeUsersCount: 4,
      workspacesCount: 2,
      aiRequestsCount: 318,
      aiTokensUsed: 642_500,
      storageUsedMb: 128.4,
      workflowRunsCount: 64,
      estimatedAiCostUsd: 2.14,
      sourceBreakdown: { ask_slate: 265_000, vault: 148_500, verify: 112_000, agents: 117_000 },
      computedAt: nowIso(-10),
    },
    {
      id: 'demo-usage-prev',
      organizationId: DEMO_ORG_ID,
      periodStart: daysIso(-34),
      periodEnd: daysIso(-4),
      activeUsersCount: 3,
      workspacesCount: 2,
      aiRequestsCount: 284,
      aiTokensUsed: 518_200,
      storageUsedMb: 94.2,
      workflowRunsCount: 51,
      estimatedAiCostUsd: 1.72,
      sourceBreakdown: { ask_slate: 210_000, vault: 124_200, verify: 96_000, agents: 88_000 },
      computedAt: daysIso(-4),
    },
  ];

  const invoices: BillingInvoiceRecord[] = [
    {
      id: 'demo-bil-inv-2',
      organizationId: DEMO_ORG_ID,
      subscriptionId: subscription.id,
      invoiceNumber: 'INV-2026-ENT02',
      providerKey: 'stripe',
      providerInvoiceId: 'in_demo_ent_2026_11',
      status: 'paid',
      billingInterval: 'monthly',
      amountDueCents: 149900,
      amountPaidCents: 149900,
      currency: 'usd',
      periodStart: daysIso(-34),
      periodEnd: daysIso(-4),
      hostedInvoiceUrl: null,
      failureReason: null,
      issuedAt: daysIso(-34),
      paidAt: daysIso(-34),
      createdAt: daysIso(-34),
    },
    {
      id: 'demo-bil-inv-1',
      organizationId: DEMO_ORG_ID,
      subscriptionId: subscription.id,
      invoiceNumber: 'INV-2026-ENT01',
      providerKey: 'stripe',
      providerInvoiceId: 'in_demo_ent_2026_10',
      status: 'paid',
      billingInterval: 'monthly',
      amountDueCents: 39900,
      amountPaidCents: 39900,
      currency: 'usd',
      periodStart: daysIso(-64),
      periodEnd: daysIso(-34),
      hostedInvoiceUrl: null,
      failureReason: null,
      issuedAt: daysIso(-64),
      paidAt: daysIso(-64),
      createdAt: daysIso(-64),
    },
  ];

  const billingAuditLogs: BillingAuditLogRecord[] = [
    {
      id: 'demo-baudit-1',
      organizationId: DEMO_ORG_ID,
      subscriptionId: subscription.id,
      actorType: 'system',
      actorId: DEMO_USER_ID,
      actorLabel: 'Slate Demo User',
      eventType: 'subscription.trial_started',
      previousState: { planKey: 'growth' },
      newState: { planKey: 'enterprise', status: 'trialing', billingInterval: 'annual' },
      reason: 'Initialized 14-day Enterprise evaluation trial with full governance suite.',
      createdAt: daysIso(-4),
    },
    {
      id: 'demo-baudit-2',
      organizationId: DEMO_ORG_ID,
      subscriptionId: subscription.id,
      actorType: 'webhook',
      actorId: 'evt_demo_ent_paid_02',
      actorLabel: 'Webhook (stripe)',
      eventType: 'webhook.invoice.paid',
      previousState: { invoiceStatus: 'open' },
      newState: { invoiceNumber: 'INV-2026-ENT02', status: 'paid', amountPaidCents: 149900 },
      reason: 'Settled prior monthly Enterprise invoice via verified Stripe webhook.',
      createdAt: daysIso(-34),
    },
  ];

  const deptFinId = 'demo-dept-fin';
  const deptOpsId = 'demo-dept-ops';
  const deptSecId = 'demo-dept-sec';

  const departments: OrgDepartmentRecord[] = [
    { id: deptFinId, organizationId: DEMO_ORG_ID, name: 'Finance & Procurement', code: 'FIN', description: 'AP verification, vendor controls, and spend approvals.', leadName: 'Elena Vance', teamsCount: 1, createdAt: daysIso(-30) },
    { id: deptOpsId, organizationId: DEMO_ORG_ID, name: 'Enterprise Operations', code: 'OPS', description: 'Cross-functional intelligence workflows, monitoring, and compliance.', leadName: 'Slate Demo User', teamsCount: 1, createdAt: daysIso(-30) },
    { id: deptSecId, organizationId: DEMO_ORG_ID, name: 'Security & Governance', code: 'SEC', description: 'SOC 2 Type II compliance, RBAC stewardship, and AI agent audits.', leadName: 'Marcus Chen', teamsCount: 1, createdAt: daysIso(-28) },
  ];

  const teams: OrgTeamRecord[] = [
    { id: 'demo-team-1', organizationId: DEMO_ORG_ID, workspaceId: DEMO_WS_FIN_ID, departmentId: deptFinId, departmentName: 'Finance & Procurement', name: 'AP Verification Desk', description: 'Handles Invoice vs. PO exceptions and >$10k approval gates.', memberCount: 2, memberUserIds: [DEMO_USER_ID, '00000000-0000-4000-8000-000000000102'], createdAt: daysIso(-25) },
    { id: 'demo-team-2', organizationId: DEMO_ORG_ID, workspaceId: DEMO_WS_OPS_ID, departmentId: deptOpsId, departmentName: 'Enterprise Operations', name: 'Intelligence & Signal Triage', description: 'Monitors market discoveries, KPI anomalies, and automated flows.', memberCount: 2, memberUserIds: [DEMO_USER_ID, '00000000-0000-4000-8000-000000000103'], createdAt: daysIso(-20) },
    { id: 'demo-team-3', organizationId: DEMO_ORG_ID, workspaceId: DEMO_WS_OPS_ID, departmentId: deptSecId, departmentName: 'Security & Governance', name: 'AI Governance & Audit', description: 'Reviews agent tool allowlists, approval SLAs, and quarterly SOC 2 evidence.', memberCount: 2, memberUserIds: ['00000000-0000-4000-8000-000000000102', '00000000-0000-4000-8000-000000000103'], createdAt: daysIso(-18) },
  ];

  const rolesCatalog: RolePermissionCatalogItem[] = [
    { id: DEMO_ROLE_OWNER_ID, key: 'owner', name: 'Organization Owner', description: 'Full organization governance, billing, RBAC, and workspace management.', isSystem: true, permissions: DEMO_PERMISSIONS },
    { id: 'demo-role-admin', key: 'admin', name: 'Admin', description: 'Manage workspaces, members, policies, workflows, and verification approvals.', isSystem: true, permissions: DEMO_PERMISSIONS.filter((p) => p !== 'billing.manage') },
    { id: 'demo-role-analyst', key: 'analyst', name: 'Analyst', description: 'Run research missions, SQL KPI analytics, Vault Q&A, and Signal triage.', isSystem: true, permissions: ['org.read', 'workspace.read', 'vault.read', 'vault.write', 'scout.read', 'scout.manage', 'signal.read', 'signal.triage', 'verify.read', 'pulse.read', 'pulse.manage', 'flow.read', 'flow.run'] },
    { id: 'demo-role-member', key: 'member', name: 'Member', description: 'Collaborate across Vault documents, Ask Slate, and workspace tasks.', isSystem: true, permissions: ['org.read', 'workspace.read', 'vault.read', 'vault.write', 'verify.read', 'pulse.read', 'flow.read'] },
    { id: 'demo-role-viewer', key: 'viewer', name: 'Viewer', description: 'Read-only access to executive dashboards, reports, and approved documents.', isSystem: true, permissions: ['org.read', 'workspace.read', 'vault.read', 'pulse.read', 'scout.read'] },
  ];

  const integrations: OrgIntegrationRecord[] = [
    { id: 'demo-int-1', organizationId: DEMO_ORG_ID, integrationKey: 'supabase_postgres', displayName: 'Supabase PostgreSQL & RLS', category: 'storage', status: 'connected', endpointHost: 'db.slate-enterprise.internal', configSummary: { rlsEnforced: true, pgvector: true }, lastCheckedAt: nowIso(-5), lastError: null, updatedAt: nowIso(-5) },
    { id: 'demo-int-2', organizationId: DEMO_ORG_ID, integrationKey: 'stripe_billing', displayName: 'Stripe Commercial Billing', category: 'billing', status: 'connected', endpointHost: 'api.stripe.com', configSummary: { webhookSignature: 'hmac-sha256' }, lastCheckedAt: nowIso(-5), lastError: null, updatedAt: nowIso(-5) },
    { id: 'demo-int-3', organizationId: DEMO_ORG_ID, integrationKey: 'slack_ops_alerts', displayName: 'Slack Executive & Ops Alerts', category: 'messaging', status: 'connected', endpointHost: 'hooks.slack.com', configSummary: { channels: ['#finance-approvals', '#ops-signals'] }, lastCheckedAt: nowIso(-12), lastError: null, updatedAt: nowIso(-12) },
    { id: 'demo-int-4', organizationId: DEMO_ORG_ID, integrationKey: 'netsuite_erp_sync', displayName: 'NetSuite ERP Ledger Sync', category: 'analytics', status: 'connected', endpointHost: 'erp.slate-enterprise.internal', configSummary: { syncCadence: 'hourly', modules: ['verify', 'pulse'] }, lastCheckedAt: nowIso(-18), lastError: null, updatedAt: nowIso(-18) },
  ];

  const orgAuditLogs: OrgAuditLogRecord[] = [
    { id: 'demo-oaudit-1', organizationId: DEMO_ORG_ID, actorUserId: DEMO_USER_ID, actorLabel: 'Slate Demo User', action: 'flow.workflow.published', resourceType: 'workflow', resourceId: flowWorkflows[0].id, summary: 'Published Document Upload -> Verify -> Approval -> Process v1', metadata: {}, createdAt: nowIso(-120) },
    { id: 'demo-oaudit-2', organizationId: DEMO_ORG_ID, actorUserId: '00000000-0000-4000-8000-000000000102', actorLabel: 'Elena Vance', action: 'verify.job.approved', resourceType: 'verify_job', resourceId: verifyJob2Id, summary: 'Approved clean AP match INV-2026-4119 vs PO-2026-904 ($6,696.00)', metadata: {}, createdAt: nowIso(-420) },
    { id: 'demo-oaudit-3', organizationId: DEMO_ORG_ID, actorUserId: '00000000-0000-4000-8000-000000000103', actorLabel: 'Marcus Chen', action: 'signal.alert.acknowledged', resourceType: 'signal_alert', resourceId: 'demo-sig-alert-2', summary: 'Acknowledged Approval Queue Age SLA alert (148m wait time)', metadata: {}, createdAt: nowIso(-52) },
  ];

  /* ---- Command Center Overview ---- */
  const businessActivities: TableRow<'business_activities'>[] = [
    { id: 'demo-act-1', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, actor_type: 'agent', actor_name: 'Finance Agent', module: 'verify', action_title: 'Completed governed audit of INV-2026-4108', detail: 'Detected $2,538.00 variance and cited SOC 2 CC8.1 approval requirement.', status: 'attention', is_demo: true, created_at: nowIso(-87) },
    { id: 'demo-act-2', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, actor_type: 'workflow', actor_name: 'Slate Flow Worker', module: 'flow', action_title: 'Paused Document Verification workflow at Finance Approval Gate', detail: 'Awaiting authorized human sign-off before post-approval ledger posting.', status: 'attention', is_demo: true, created_at: nowIso(-20) },
    { id: 'demo-act-3', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, actor_type: 'agent', actor_name: 'Monitoring Agent', module: 'signal', action_title: 'Correlated invoice variance alert with approval queue SLA', detail: 'Published non-rule AI contextual observation for Operations triage.', status: 'completed', is_demo: true, created_at: nowIso(-28) },
    { id: 'demo-act-4', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, actor_type: 'agent', actor_name: 'Knowledge Agent', module: 'vault', action_title: 'Indexed 6 enterprise documents across 3 Knowledge Spaces', detail: 'Generated section-aware chunks and structured summaries.', status: 'completed', is_demo: true, created_at: nowIso(-175) },
    { id: 'demo-act-5', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, actor_type: 'user', actor_name: 'Elena Vance', module: 'verify', action_title: 'Approved clean AP match INV-2026-4119 ($6,696.00)', detail: 'Zero variance across Meridian Cloud Hardware line items and tax.', status: 'completed', is_demo: true, created_at: nowIso(-420) },
  ];

  const commandCenter: CommandCenterPayload = {
    organizationId: DEMO_ORG_ID,
    workspaceId: DEMO_WS_OPS_ID,
    migrationPending: false,
    allowDevDemoSeed: false,
    hasAnyData: true,
    hasDemoData: true,
    briefing: {
      id: 'demo-brief-1',
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_OPS_ID,
      briefing_date: new Date().toISOString().slice(0, 10),
      headline: 'AP verification flagged 1 high-value variance; 7 governed AI agents operational',
      summary:
        'Invoice INV-2026-4108 from Apex Industrial Supply ($15,390) diverged from PO-2026-882 by $2,538 and is paused at a Slate Flow human approval gate. November MRR reached $456,000 (+7.0% MoM) and all 6 Vault documents are indexed.',
      highlights: [
        'Slate Verify detected +2 optical sensor units and an unapproved $650 freight charge on INV-2026-4108.',
        'Slate Flow paused 1 active workflow run at the Finance Controller approval gate.',
        'Slate Pulse SQL-verified MRR reached $456,000 with 79.3% blended gross margin.',
        'Slate Scout surfaced 4 competitive & EU AI Act governance signals for Q1 planning.',
      ],
      is_demo: true,
      created_by: DEMO_USER_ID,
      created_at: nowIso(-45),
      updated_at: nowIso(-45),
    },
    metrics: [
      { id: 'demo-metric-1', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, metric_key: 'mrr', label: 'Monthly Recurring Revenue', value_display: '$456K', delta_label: '+7.0% MoM', delta_direction: 'up', period_label: 'Nov 2026', is_demo: true, recorded_at: nowIso(-30) },
      { id: 'demo-metric-2', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, metric_key: 'verify_accuracy', label: 'Verification Pass Rate', value_display: '97.9%', delta_label: '+3.1% vs 30d', delta_direction: 'up', period_label: 'Last 30 days', is_demo: true, recorded_at: nowIso(-30) },
      { id: 'demo-metric-3', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, metric_key: 'vault_indexed', label: 'Indexed Vault Docs', value_display: '6', delta_label: '100% indexed', delta_direction: 'neutral', period_label: '3 Spaces', is_demo: true, recorded_at: nowIso(-30) },
      { id: 'demo-metric-4', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, metric_key: 'open_signals', label: 'Open Priority Signals', value_display: '2', delta_label: '1 critical', delta_direction: 'neutral', period_label: 'Live queue', is_demo: true, recorded_at: nowIso(-30) },
    ],
    approvals: [
      {
        id: 'demo-approval-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_OPS_ID,
        title: 'Approve variance resolution for INV-2026-4108 ($15,390 vs $12,852)',
        summary: 'Finance Agent flagged +2 optical sensor units and an unapproved $650 freight surcharge on PO-2026-882.',
        module: 'verify',
        status: 'pending',
        requested_by_name: 'Finance Agent',
        decided_by: null,
        decided_at: null,
        is_demo: true,
        created_at: nowIso(-85),
        updated_at: nowIso(-85),
      },
      {
        id: 'demo-approval-2',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_OPS_ID,
        title: 'Publish November SQL-Verified Pulse Briefing to Board Distribution',
        summary: 'Reporting Agent compiled November MRR ($456K), 79.3% gross margin, and Vault memo citations.',
        module: 'pulse',
        status: 'pending',
        requested_by_name: 'Reporting Agent',
        decided_by: null,
        decided_at: null,
        is_demo: true,
        created_at: nowIso(-45),
        updated_at: nowIso(-45),
      },
    ],
    alerts: [
      {
        id: 'demo-alert-1',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_OPS_ID,
        title: 'Invoice INV-2026-4108 exceeds PO tolerance threshold (+19.7%)',
        summary: 'Deterministic rule check flagged line-item quantity mismatch and unapproved $650 freight surcharge.',
        severity: 'high',
        source_module: 'verify',
        status: 'open',
        acknowledged_by: null,
        acknowledged_at: null,
        is_demo: true,
        created_at: nowIso(-90),
        updated_at: nowIso(-90),
      },
      {
        id: 'demo-alert-2',
        organization_id: DEMO_ORG_ID,
        workspace_id: DEMO_WS_OPS_ID,
        title: 'Approval Queue Age SLA breached (148m >= 120m)',
        summary: 'Slate Signal detected Finance Controller approval dwell time exceeding 2 hours.',
        severity: 'medium',
        source_module: 'signal',
        status: 'open',
        acknowledged_by: null,
        acknowledged_at: null,
        is_demo: true,
        created_at: nowIso(-75),
        updated_at: nowIso(-75),
      },
    ],
    workflows: [
      { id: flowWorkflows[0].id, organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, name: flowWorkflows[0].name, status: 'active', trigger_label: 'On Document Upload', runs_today: 14, success_rate: 96, last_run_at: nowIso(-20), is_demo: true, created_at: daysIso(-20), updated_at: nowIso(-20) },
      { id: flowWorkflows[1].id, organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, name: flowWorkflows[1].name, status: 'active', trigger_label: 'Manual / Signal Trigger', runs_today: 6, success_rate: 100, last_run_at: nowIso(-55), is_demo: true, created_at: daysIso(-16), updated_at: nowIso(-55) },
    ],
    agentActivities: businessActivities.filter((a) => a.actor_type === 'agent'),
    businessActivities,
    documents: vaultDocuments.map((d) => ({
      id: d.id,
      organization_id: DEMO_ORG_ID,
      workspace_id: DEMO_WS_OPS_ID,
      title: d.title,
      collection_name: vaultSpaces.find((s) => s.id === d.spaceId)?.name ?? 'General',
      file_type: d.fileExtension.toUpperCase(),
      status: 'indexed',
      updated_by_name: d.uploadedBy === DEMO_USER_ID ? 'Slate Demo User' : 'Elena Vance',
      is_demo: true,
      created_at: d.createdAt,
      updated_at: d.updatedAt,
    })),
    discoveries: [
      { id: 'demo-disc-1', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, title: 'Northstar Ops introduces 8% enterprise volume discount tier', source_domain: 'example.org', category: 'Competitor Pricing', summary: 'Public enterprise pricing update targets 100+ seat multi-workspace renewals.', confidence: 91, is_demo: true, discovered_at: nowIso(-240), created_at: nowIso(-240) },
      { id: 'demo-disc-2', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, title: 'EU AI Act operational guidance stresses deterministic audit logs', source_domain: 'example.org', category: 'Regulatory Watch', summary: 'Emphasizes human-in-the-loop approval gates for automated financial disbursements.', confidence: 89, is_demo: true, discovered_at: nowIso(-520), created_at: nowIso(-520) },
      { id: 'demo-disc-3', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, title: 'Vanguard Analytics launches mid-market ERP AP discrepancy detector', source_domain: 'example.org', category: 'Product Launch', summary: 'Targets NetSuite/QuickBooks invoice checks without deterministic dual-review approval gates.', confidence: 87, is_demo: true, discovered_at: nowIso(-680), created_at: nowIso(-680) },
    ],
    tasks: [
      { id: 'demo-task-1', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, title: 'Review INV-2026-4108 variance findings with Apex Industrial Supply', module: 'verify', priority: 'high', status: 'open', due_date: new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10), assignee_name: 'Slate Demo User', created_by: DEMO_USER_ID, is_demo: true, created_at: nowIso(-80), updated_at: nowIso(-80) },
      { id: 'demo-task-2', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, title: 'Sign off SOC 2 CC8.1 annual policy attestation', module: 'vault', priority: 'medium', status: 'in_progress', due_date: new Date(Date.now() + 86_400_000 * 5).toISOString().slice(0, 10), assignee_name: 'Elena Vance', created_by: DEMO_USER_ID, is_demo: true, created_at: nowIso(-420), updated_at: nowIso(-420) },
      { id: 'demo-task-3', organization_id: DEMO_ORG_ID, workspace_id: DEMO_WS_OPS_ID, title: 'Evaluate Northstar Ops 8% enterprise volume tier before Q1 renewals', module: 'scout', priority: 'medium', status: 'open', due_date: new Date(Date.now() + 86_400_000 * 7).toISOString().slice(0, 10), assignee_name: 'Marcus Chen', created_by: DEMO_USER_ID, is_demo: true, created_at: nowIso(-260), updated_at: nowIso(-260) },
    ],
    notifications: [
      { id: 'demo-notif-1', organization_id: DEMO_ORG_ID, user_id: DEMO_USER_ID, title: 'Approval Gate Paused: INV-2026-4108', body: 'Slate Flow paused the Document Verification workflow pending Controller sign-off.', module: 'flow', read_at: null, is_demo: true, created_at: nowIso(-20) },
      { id: 'demo-notif-2', organization_id: DEMO_ORG_ID, user_id: DEMO_USER_ID, title: 'Vault Indexing Complete', body: 'All 6 enterprise demo documents are indexed across Vault, Verify, and Ask Slate.', module: 'vault', read_at: null, is_demo: true, created_at: nowIso(-175) },
      { id: 'demo-notif-3', organization_id: DEMO_ORG_ID, user_id: DEMO_USER_ID, title: 'Clean AP Match Approved: INV-2026-4119', body: 'Elena Vance approved Meridian Cloud Hardware invoice ($6,696.00) with zero discrepancies.', module: 'verify', read_at: nowIso(-410), is_demo: true, created_at: nowIso(-420) },
    ],
  };

  return {
    theme: 'light',
    activeWorkspaceId: DEMO_WS_OPS_ID,
    overview,
    commandCenter,
    conversations,
    messagesByConversation,
    aiActions,
    aiExecutions,
    agents,
    agentRuns,
    agentToolCalls,
    toolCatalog,
    vaultSpaces,
    vaultDocuments,
    vaultVersions,
    vaultChunks,
    verifyTemplates,
    verifyJobs,
    verifyFindings,
    verifyAuditLogs,
    flowWorkflows,
    flowVersions,
    flowRuns,
    flowSteps,
    flowApprovals,
    scoutMissions,
    scoutTopics,
    scoutSources,
    scoutFindings,
    scoutReports,
    signalSources,
    signalRules,
    signalEvents,
    signalAlerts,
    signalHistory,
    pulseDatasets,
    pulseKpis,
    pulseSnapshots,
    pulseTrends,
    pulseDashboards,
    pulseReports,
    pulseCategoryBreakdowns,
    plans,
    subscription,
    usageHistory,
    invoices,
    billingAuditLogs,
    departments,
    teams,
    rolesCatalog,
    integrations,
    orgAuditLogs,
  };
}

function getStore(): StaticDemoStore {
  if (!storeInstance) {
    storeInstance = createInitialStaticDemoStore();
  }
  return storeInstance;
}

export function isStaticDemoFallbackActive(): boolean {
  if (staticDemoActive) return true;
  if (hasStaticDemoCookie()) {
    staticDemoActive = true;
    return true;
  }
  return false;
}

export function enableStaticDemoFallback(visitor?: {
  fullName?: string;
  email?: string;
}): {
  token: string;
  expiresAt: string;
  ttlSeconds: number;
  session: SessionBootstrap;
} {
  staticDemoActive = true;
  staticDemoVisitor = {
    fullName: visitor?.fullName?.trim() || 'Slate Demo User',
    email: visitor?.email?.trim().toLowerCase() || 'demo@slateai.demo',
  };
  writeStaticDemoCookie(true);
  storeInstance = createInitialStaticDemoStore();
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
  staticDemoVisitor = { fullName: 'Slate Demo User', email: 'demo@slateai.demo' };
  storeInstance = null;
  writeStaticDemoCookie(false);
}

export function buildStaticDemoSession(): SessionBootstrap {
  const s = getStore();
  const activeWs =
    s.overview.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? s.overview.workspaces[0];

  return {
    authenticated: true,
    configured: true,
    googleOAuthEnabled: false,
    needsOnboarding: false,
    user: {
      id: DEMO_USER_ID,
      email: staticDemoVisitor.email,
      fullName: staticDemoVisitor.fullName,
      emailVerified: true,
    },
    organizations: [s.overview.organization],
    activeOrganization: s.overview.organization,
    workspaces: s.overview.workspaces,
    activeWorkspace: activeWs,
    permissions: DEMO_PERMISSIONS,
    theme: s.theme,
    platformAdmin: { isPlatformAdmin: false, role: null },
    demoAccessEnabled: true,
    isDemoSession: true,
  };
}

function buildBillingPayload(s: StaticDemoStore): BillingWorkspacePayload {
  const plan = s.plans.find((p) => p.planKey === s.subscription.planKey) ?? s.plans[2];
  const cur = s.usageHistory[0];
  const pct = (used: number, limit: number) => Number(((used / Math.max(1, limit)) * 100).toFixed(1));

  return {
    migrationPending: false,
    providerStatus: {
      activeProvider: 'stripe',
      stripeConfigured: false,
      webhookSecretConfigured: false,
      supportedEvents: ['invoice.paid', 'invoice.payment_failed', 'customer.subscription.updated'],
    },
    plans: s.plans,
    subscription: s.subscription,
    entitlements: {
      maxUsers: plan.maxUsers,
      maxWorkspaces: plan.maxWorkspaces,
      aiRequestsMonthlyLimit: plan.aiRequestsMonthlyLimit,
      aiTokensMonthlyLimit: plan.aiTokensMonthlyLimit,
      storageLimitMb: plan.storageLimitMb,
      workflowRunsMonthlyLimit: plan.workflowRunsMonthlyLimit,
      modules: plan.moduleEntitlements,
      hasOverrides: false,
    },
    currentUsage: cur,
    usageMeters: [
      { key: 'users', label: 'Active Users', used: cur.activeUsersCount, limit: plan.maxUsers, unit: 'users', utilizationPct: pct(cur.activeUsersCount, plan.maxUsers), status: 'ok' },
      { key: 'workspaces', label: 'Workspaces', used: cur.workspacesCount, limit: plan.maxWorkspaces, unit: 'workspaces', utilizationPct: pct(cur.workspacesCount, plan.maxWorkspaces), status: 'ok' },
      { key: 'ai_tokens', label: 'AI Tokens', used: cur.aiTokensUsed, limit: plan.aiTokensMonthlyLimit, unit: 'tokens', utilizationPct: pct(cur.aiTokensUsed, plan.aiTokensMonthlyLimit), status: 'ok' },
      { key: 'ai_requests', label: 'AI Requests', used: cur.aiRequestsCount, limit: plan.aiRequestsMonthlyLimit, unit: 'requests', utilizationPct: pct(cur.aiRequestsCount, plan.aiRequestsMonthlyLimit), status: 'ok' },
      { key: 'storage_mb', label: 'Vault Storage', used: cur.storageUsedMb, limit: plan.storageLimitMb, unit: 'MB', utilizationPct: pct(cur.storageUsedMb, plan.storageLimitMb), status: 'ok' },
      { key: 'workflow_runs', label: 'Workflow Runs', used: cur.workflowRunsCount, limit: plan.workflowRunsMonthlyLimit, unit: 'runs', utilizationPct: pct(cur.workflowRunsCount, plan.workflowRunsMonthlyLimit), status: 'ok' },
    ],
    usageHistory: s.usageHistory,
    invoices: s.invoices,
    auditLogs: s.billingAuditLogs,
  };
}

function buildOrgAdminPayload(s: StaticDemoStore): OrgAdminPayload {
  return {
    migrationPending: false,
    organization: {
      id: DEMO_ORG_ID,
      name: s.overview.organization.name,
      slug: s.overview.organization.slug,
      accountType: s.overview.organization.accountType,
      planTier: s.subscription.planKey,
      status: 'active',
    },
    departments: s.departments,
    teams: s.teams,
    rolesCatalog: s.rolesCatalog,
    integrations: s.integrations,
    auditLogs: s.orgAuditLogs,
    billing: buildBillingPayload(s),
  };
}

export function handleStaticDemoRequest<T>(path: string, init: RequestInit = {}): T {
  const s = getStore();
  const method = (init.method ?? 'GET').toUpperCase();
  const [cleanPath, queryString] = path.split('?');
  const searchParams = new URLSearchParams(queryString ?? '');
  const body = parseJsonBody(init);

  /* ---- Session, Theme & Context ---- */
  if (cleanPath === '/api/auth/session') return buildStaticDemoSession() as T;
  if (cleanPath === '/api/auth/logout') {
    disableStaticDemoFallback();
    return { ok: true } as T;
  }
  if (cleanPath === '/api/preferences/theme') {
    const nextTheme = body.theme as ThemePreference | undefined;
    if (nextTheme === 'light' || nextTheme === 'dark' || nextTheme === 'system') {
      s.theme = nextTheme;
    }
    return { theme: s.theme } as T;
  }
  if (cleanPath === '/api/organizations/switch') {
    if (typeof body.workspaceId === 'string') {
      s.activeWorkspaceId = body.workspaceId;
    }
    return buildStaticDemoSession() as T;
  }
  if (/^\/api\/organizations\/[^/]+\/overview$/.test(cleanPath)) {
    return s.overview as T;
  }
  if (/^\/api\/organizations\/[^/]+\/workspaces$/.test(cleanPath) && method === 'POST') {
    const name = String(body.name ?? '').trim();
    if (name.length >= 2) {
      s.overview.workspaces = [
        ...s.overview.workspaces,
        {
          id: makeId('demo-ws'),
          organizationId: DEMO_ORG_ID,
          name,
          slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace',
          description: typeof body.description === 'string' ? body.description : null,
          isDefault: false,
        },
      ];
    }
    return { overview: s.overview } as T;
  }
  const demoRenameWsMatch = cleanPath.match(/^\/api\/workspaces\/([^/]+)$/);
  if (demoRenameWsMatch && method === 'PATCH') {
    const ws = s.overview.workspaces.find((w) => w.id === decodeURIComponent(demoRenameWsMatch[1]));
    if (ws && typeof body.name === 'string' && body.name.trim()) {
      ws.name = body.name.trim();
      ws.description = typeof body.description === 'string' ? body.description : ws.description;
    }
    return { overview: s.overview } as T;
  }
  const demoWsMemberMatch = cleanPath.match(/^\/api\/workspaces\/([^/]+)\/members$/);
  if (demoWsMemberMatch && method === 'POST') {
    const wsId = decodeURIComponent(demoWsMemberMatch[1]);
    const roleKey = typeof body.roleKey === 'string' ? body.roleKey : 'member';
    const roleName = roleKey.charAt(0).toUpperCase() + roleKey.slice(1);
    const orgMember = s.overview.members.find((m) => m.userId === body.userId);
    if (orgMember) {
      const existing = s.overview.workspaceMembers.find(
        (wm) => wm.workspaceId === wsId && wm.userId === orgMember.userId,
      );
      if (existing) {
        existing.roleKey = roleKey;
        existing.roleName = roleName;
      } else {
        s.overview.workspaceMembers = [
          ...s.overview.workspaceMembers,
          {
            id: makeId('demo-wm'),
            workspaceId: wsId,
            userId: orgMember.userId,
            email: orgMember.email,
            fullName: orgMember.fullName,
            roleKey,
            roleName,
          },
        ];
      }
    }
    return s.overview as T;
  }
  const demoWsMemberDelMatch = cleanPath.match(/^\/api\/workspaces\/([^/]+)\/members\/([^/]+)$/);
  if (demoWsMemberDelMatch && method === 'DELETE') {
    const wsId = decodeURIComponent(demoWsMemberDelMatch[1]);
    const userId = decodeURIComponent(demoWsMemberDelMatch[2]);
    s.overview.workspaceMembers = s.overview.workspaceMembers.filter(
      (wm) => !(wm.workspaceId === wsId && wm.userId === userId),
    );
    return s.overview as T;
  }
  const demoOrgMemberMatch = cleanPath.match(/^\/api\/organizations\/[^/]+\/members\/([^/]+)$/);
  if (demoOrgMemberMatch && method === 'PATCH') {
    const userId = decodeURIComponent(demoOrgMemberMatch[1]);
    const roleKey = typeof body.roleKey === 'string' ? body.roleKey : 'member';
    const member = s.overview.members.find((m) => m.userId === userId);
    if (member) {
      member.roleKey = roleKey;
      member.roleName = roleKey.charAt(0).toUpperCase() + roleKey.slice(1);
    }
    return s.overview as T;
  }
  if (demoOrgMemberMatch && method === 'DELETE') {
    const userId = decodeURIComponent(demoOrgMemberMatch[1]);
    s.overview.members = s.overview.members.filter((m) => m.userId !== userId);
    s.overview.workspaceMembers = s.overview.workspaceMembers.filter((wm) => wm.userId !== userId);
    return s.overview as T;
  }
  if (/^\/api\/organizations\/[^/]+\/invitations$/.test(cleanPath) && method === 'POST') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const roleKey = typeof body.roleKey === 'string' ? body.roleKey : 'member';
    const roleName = roleKey.charAt(0).toUpperCase() + roleKey.slice(1);
    const invId = makeId('demo-inv');
    const expiresAt = daysIso(7);
    s.overview.invitations = [
      {
        id: invId,
        organizationId: DEMO_ORG_ID,
        workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : null,
        email,
        roleKey,
        roleName,
        status: 'pending',
        expiresAt,
        createdAt: nowIso(),
      },
      ...s.overview.invitations,
    ];
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://one.slateai.dev';
    return {
      invitation: {
        id: invId,
        organization_id: DEMO_ORG_ID,
        workspace_id: typeof body.workspaceId === 'string' ? body.workspaceId : null,
        email,
        role_key: roleKey,
        status: 'pending',
        expires_at: expiresAt,
      },
      inviteUrl: `${origin}/invite/demo_${invId}`,
      overview: s.overview,
    } as T;
  }
  const demoRevokeInviteMatch = cleanPath.match(/^\/api\/invitations\/([^/]+)$/);
  if (demoRevokeInviteMatch && method === 'DELETE') {
    const invId = decodeURIComponent(demoRevokeInviteMatch[1]);
    s.overview.invitations = s.overview.invitations.filter((inv) => inv.id !== invId);
    return s.overview as T;
  }

  /* ---- Command Center & Global Search ---- */
  if (/^\/api\/organizations\/[^/]+\/command-center$/.test(cleanPath)) {
    return s.commandCenter as T;
  }
  if (/^\/api\/organizations\/[^/]+\/search$/.test(cleanPath)) {
    const q = (searchParams.get('q') ?? '').trim().toLowerCase();
    const results: GlobalSearchResultItem[] = [];
    if (q) {
      for (const d of s.vaultDocuments) {
        if (d.title.toLowerCase().includes(q) || (d.summaryText ?? '').toLowerCase().includes(q)) {
          results.push({ id: d.id, type: 'document', title: d.title, subtitle: d.summaryText ?? d.fileName, targetPath: '/command-center/vault', isDemo: true });
        }
      }
      for (const a of s.commandCenter.alerts) {
        if (a.title.toLowerCase().includes(q) || a.summary.toLowerCase().includes(q)) {
          results.push({ id: a.id, type: 'alert', title: a.title, subtitle: a.summary, targetPath: '/command-center/signal', isDemo: true });
        }
      }
      for (const t of s.commandCenter.tasks) {
        if (t.title.toLowerCase().includes(q)) {
          results.push({ id: t.id, type: 'task', title: t.title, subtitle: `${t.priority} • ${t.status}`, targetPath: '/command-center/tasks', isDemo: true });
        }
      }
      for (const wf of s.flowWorkflows) {
        if (wf.name.toLowerCase().includes(q)) {
          results.push({ id: wf.id, type: 'workflow', title: wf.name, subtitle: wf.description, targetPath: '/command-center/flow', isDemo: true });
        }
      }
    }
    return { results: results.slice(0, 12) } as T;
  }
  const approvalMatch = cleanPath.match(/^\/api\/organizations\/[^/]+\/approvals\/([^/]+)\/decide$/);
  if (approvalMatch && method === 'POST') {
    const id = decodeURIComponent(approvalMatch[1]);
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    const item = s.commandCenter.approvals.find((a) => a.id === id);
    if (item) {
      item.status = decision;
      item.decided_by = DEMO_USER_ID;
      item.decided_at = nowIso();
      item.updated_at = nowIso();
    }
    return { approval: item ?? s.commandCenter.approvals[0] } as T;
  }
  const alertMatch = cleanPath.match(/^\/api\/organizations\/[^/]+\/alerts\/([^/]+)\/status$/);
  if (alertMatch && method === 'POST') {
    const id = decodeURIComponent(alertMatch[1]);
    const status = body.status === 'resolved' ? 'resolved' : 'acknowledged';
    const item = s.commandCenter.alerts.find((a) => a.id === id);
    if (item) {
      item.status = status;
      item.acknowledged_by = DEMO_USER_ID;
      item.acknowledged_at = nowIso();
      item.updated_at = nowIso();
    }
    return { alert: item ?? s.commandCenter.alerts[0] } as T;
  }
  if (/^\/api\/organizations\/[^/]+\/tasks$/.test(cleanPath) && method === 'POST') {
    const priority: TableRow<'workspace_tasks'>['priority'] =
      body.priority === 'high' || body.priority === 'low' ? body.priority : 'medium';
    const task: TableRow<'workspace_tasks'> = {
      id: makeId('demo-task'),
      organization_id: DEMO_ORG_ID,
      workspace_id: s.activeWorkspaceId,
      title: String(body.title ?? 'New Demo Task'),
      module: String(body.module ?? 'core'),
      priority,
      status: 'open',
      due_date: typeof body.dueDate === 'string' ? body.dueDate : null,
      assignee_name: 'Slate Demo User',
      created_by: DEMO_USER_ID,
      is_demo: true,
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    s.commandCenter.tasks = [task, ...s.commandCenter.tasks];
    return { task } as T;
  }
  const taskMatch = cleanPath.match(/^\/api\/organizations\/[^/]+\/tasks\/([^/]+)$/);
  if (taskMatch && method === 'PATCH') {
    const id = decodeURIComponent(taskMatch[1]);
    const task = s.commandCenter.tasks.find((t) => t.id === id);
    if (task && (body.status === 'open' || body.status === 'in_progress' || body.status === 'completed')) {
      task.status = body.status;
      task.updated_at = nowIso();
    }
    return { task: task ?? s.commandCenter.tasks[0] } as T;
  }
  const notifMatch = cleanPath.match(/^\/api\/notifications\/([^/]+)\/read$/);
  if (notifMatch && method === 'PATCH') {
    const id = decodeURIComponent(notifMatch[1]);
    const notif = s.commandCenter.notifications.find((n) => n.id === id) ?? null;
    if (notif) notif.read_at = nowIso();
    return { notification: notif } as T;
  }

  /* ---- Ask Slate ---- */
  if (cleanPath === '/api/ai/status') {
    return {
      providers: [
        { provider: 'gemini', displayName: 'Google Gemini (Interactive Demo)', configured: true, supportsStreaming: false, supportsStructuredOutput: true, supportsMultimodal: true },
      ],
      models: [
        { id: 'gemini-4-hydrogen', provider: 'gemini', displayName: 'Gemini 4 Flash', description: 'Balanced enterprise intelligence model (Interactive Demo)', tier: 'balanced', contextWindowTokens: 1_000_000, maxOutputTokens: 8192, capabilities: ['chat', 'structured_json', 'multimodal'], pricingPerMillionTokensUsd: { input: 0.15, output: 0.6 }, defaultForChat: true },
      ],
      defaultModelId: 'gemini-4-hydrogen',
      migrationPending: false,
      capabilities: {
        organizationId: DEMO_ORG_ID,
        organizationName: s.overview.organization.name,
        workspaceId: s.activeWorkspaceId,
        workspaceName: 'Executive Operations',
        userRoleKey: 'owner',
        userRoleName: 'Organization Owner',
        permissions: DEMO_PERMISSIONS,
        migrationPending: false,
        hasDemoData: true,
        recordCounts: {
          briefings: 1,
          metrics: s.commandCenter.metrics.length,
          documents: s.vaultDocuments.length,
          discoveries: s.commandCenter.discoveries.length,
          alerts: s.commandCenter.alerts.length,
          workflows: s.flowWorkflows.length,
          approvals: s.commandCenter.approvals.length,
          tasks: s.commandCenter.tasks.length,
        },
        configuredIntegrations: ['Slate Vault', 'Slate Verify', 'Slate Flow', 'Slate Scout', 'Slate Signal', 'Slate Pulse'],
        unconfiguredIntegrations: [],
      },
      suggestions: [
        'Why is INV-2026-4108 flagged for human review?',
        'Summarize November MRR and gross margin from Slate Pulse',
        'Which competitors changed enterprise pricing this week?',
        'List all open approval gates and priority alerts',
      ],
      usageToday: { requestsToday: 18, tokensToday: 24_860, estimatedCostUsdToday: 0.03 },
      rateLimit: { userRemainingPerMinute: 30, orgRemainingPerMinute: 120, userLimitPerMinute: 30, orgLimitPerMinute: 120, orgDailyTokenLimit: 1_000_000 },
      authorizedTools: s.toolCatalog.map((t) => ({ name: t.name, description: t.description, sensitivity: t.sensitivity, requiresApproval: t.requiresApproval, argumentsHint: t.argumentsHint })),
    } as T;
  }
  if (cleanPath === '/api/ai/conversations' && method === 'GET') {
    return { migrationPending: false, conversations: s.conversations } as T;
  }
  if (cleanPath === '/api/ai/conversations' && method === 'POST') {
    const conv: TableRow<'ai_conversations'> = {
      id: makeId('demo-conv'),
      organization_id: DEMO_ORG_ID,
      workspace_id: s.activeWorkspaceId,
      user_id: DEMO_USER_ID,
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'New Intelligence Session',
      model_id: typeof body.modelId === 'string' ? body.modelId : 'gemini-4-hydrogen',
      status: 'active',
      last_message_at: nowIso(),
      created_at: nowIso(),
      updated_at: nowIso(),
    };
    s.conversations = [conv, ...s.conversations];
    s.messagesByConversation.set(conv.id, []);
    return { conversation: conv } as T;
  }
  const convDetailMatch = cleanPath.match(/^\/api\/ai\/conversations\/([^/]+)$/);
  if (convDetailMatch && method === 'GET') {
    const convId = decodeURIComponent(convDetailMatch[1]);
    const conversation = s.conversations.find((c) => c.id === convId) ?? s.conversations[0];
    return {
      conversation,
      messages: s.messagesByConversation.get(conversation.id) ?? [],
      actions: s.aiActions.filter((a) => a.conversationId === conversation.id),
    } as T;
  }
  if (convDetailMatch && method === 'DELETE') {
    const convId = decodeURIComponent(convDetailMatch[1]);
    s.conversations = s.conversations.filter((c) => c.id !== convId);
    s.messagesByConversation.delete(convId);
    return { ok: true } as T;
  }
  if (cleanPath === '/api/ai/actions' && method === 'GET') {
    return { migrationPending: false, actions: s.aiActions } as T;
  }
  const aiActMatch = cleanPath.match(/^\/api\/ai\/actions\/([^/]+)\/transition$/);
  if (aiActMatch && method === 'POST') {
    const id = decodeURIComponent(aiActMatch[1]);
    const action = s.aiActions.find((a) => a.id === id) ?? s.aiActions[0];
    const cmd = String(body.command ?? 'approve');
    if (action) {
      if (cmd === 'approve') {
        action.state = 'approved';
        action.approvedBy = DEMO_USER_ID;
        action.approvedAt = nowIso();
      } else if (cmd === 'reject') {
        action.state = 'rejected';
        action.rejectedBy = DEMO_USER_ID;
        action.rejectedAt = nowIso();
        action.rejectionReason = typeof body.rejectionReason === 'string' ? body.rejectionReason : 'Rejected in demo review';
      } else if (cmd === 'execute') {
        action.state = 'completed';
        action.executedBy = DEMO_USER_ID;
        action.executedAt = nowIso();
        action.executionResult = { ok: true, executedInDemo: true };
      }
      action.updatedAt = nowIso();
    }
    return { action } as T;
  }
  if (cleanPath === '/api/ai/executions') {
    return {
      migrationPending: false,
      executions: s.aiExecutions,
      usageToday: { requestsToday: 18, tokensToday: 24_860, estimatedCostUsdToday: 0.03 },
    } as T;
  }

  /* ---- AI Agents ---- */
  if (cleanPath === '/api/agents' && method === 'GET') {
    const payload: AgentsWorkspacePayload = {
      migrationPending: false,
      agents: s.agents,
      recentRuns: s.agentRuns,
      toolCatalog: s.toolCatalog,
      availableModels: [
        { id: 'gemini-4-hydrogen', displayName: 'Gemini 4 Flash', tier: 'balanced', description: 'Balanced enterprise reasoning and governed tool execution' },
      ],
    };
    return payload as T;
  }
  const agentPatchMatch = cleanPath.match(/^\/api\/agents\/([^/]+)$/);
  if (agentPatchMatch && method === 'PATCH') {
    const id = decodeURIComponent(agentPatchMatch[1]);
    const agent = s.agents.find((a) => a.id === id) ?? s.agents[0];
    if (typeof body.isEnabled === 'boolean') agent.isEnabled = body.isEnabled;
    if (typeof body.objective === 'string') agent.objective = body.objective;
    agent.updatedAt = nowIso();
    return { agent } as T;
  }
  const agentRunPostMatch = cleanPath.match(/^\/api\/agents\/([^/]+)\/run$/);
  if (agentRunPostMatch && method === 'POST') {
    const id = decodeURIComponent(agentRunPostMatch[1]);
    const agent = s.agents.find((a) => a.id === id) ?? s.agents[0];
    const goal = String(body.goal ?? 'Inspect workspace intelligence');
    const runId = makeId('demo-agent-run');
    const run: AgentRunRecord = {
      id: runId,
      agentId: agent.id,
      agentKey: agent.key,
      agentName: agent.name,
      organizationId: DEMO_ORG_ID,
      workspaceId: s.activeWorkspaceId,
      triggeredByUserId: DEMO_USER_ID,
      triggeredByName: 'Slate Demo User',
      flowRunId: null,
      goal,
      status: 'completed',
      provider: 'gemini',
      modelId: agent.modelConfig.modelId,
      inputTokens: 940,
      outputTokens: 260,
      totalTokens: 1200,
      estimatedCostUsd: 0.0006,
      latencyMs: 680,
      stepsUsed: 2,
      toolCallsUsed: 1,
      output: {
        summary: `${agent.name} completed governed analysis for "${goal.slice(0, 100)}" using authorized read-only tools.`,
        findings: [
          'INV-2026-4108 remains paused at the Finance Controller approval gate ($2,538.00 variance).',
          'November SQL-verified MRR stands at $456,000 with 79.3% blended gross margin.',
        ],
        recommendedActions: [],
        citations: [s.vaultDocuments[0].title, s.vaultDocuments[2].title],
      },
      errorCode: null,
      errorMessage: null,
      startedAt: nowIso(),
      completedAt: nowIso(),
      createdAt: nowIso(),
    };
    const tc: AgentToolCallRecord = {
      id: makeId('demo-tc'),
      agentRunId: runId,
      agentId: agent.id,
      toolName: agent.allowedTools[0] ?? 'search_vault_knowledge',
      authorizationStatus: 'authorized',
      executionStatus: 'completed',
      arguments: { goal },
      result: { status: 'ok', recordsInspected: 6 },
      errorMessage: null,
      durationMs: 44,
      createdAt: nowIso(),
    };
    s.agentRuns = [run, ...s.agentRuns];
    s.agentToolCalls.set(runId, [tc]);
    return { run, toolCalls: [tc] } as T;
  }
  const agentRunDetailMatch = cleanPath.match(/^\/api\/agents\/runs\/([^/]+)$/);
  if (agentRunDetailMatch && method === 'GET') {
    const runId = decodeURIComponent(agentRunDetailMatch[1]);
    const run = s.agentRuns.find((r) => r.id === runId) ?? s.agentRuns[0];
    return { run, toolCalls: s.agentToolCalls.get(run.id) ?? [] } as T;
  }

  /* ---- Slate Vault ---- */
  if (cleanPath === '/api/vault/spaces' && method === 'GET') {
    return { migrationPending: false, spaces: s.vaultSpaces } as T;
  }
  if (cleanPath === '/api/vault/spaces' && method === 'POST') {
    const name = String(body.name ?? 'New Knowledge Space').trim();
    const space: VaultKnowledgeSpace = {
      id: makeId('demo-space'),
      organizationId: DEMO_ORG_ID,
      workspaceId: s.activeWorkspaceId,
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      description: typeof body.description === 'string' ? body.description : null,
      isDefault: false,
      documentCount: 0,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    s.vaultSpaces = [...s.vaultSpaces, space];
    return { space } as T;
  }
  if (cleanPath === '/api/vault/documents' && method === 'GET') {
    const spaceId = searchParams.get('spaceId');
    const documents = spaceId
      ? s.vaultDocuments.filter((d) => d.spaceId === spaceId)
      : s.vaultDocuments;
    return { migrationPending: false, documents } as T;
  }
  const vaultDetailMatch = cleanPath.match(/^\/api\/vault\/documents\/([^/]+)$/);
  if (vaultDetailMatch && method === 'GET') {
    const docId = decodeURIComponent(vaultDetailMatch[1]);
    const document = s.vaultDocuments.find((d) => d.id === docId) ?? s.vaultDocuments[0];
    return {
      document,
      versions: s.vaultVersions.get(document.id) ?? [],
      chunksPreview: s.vaultChunks.get(document.id) ?? [],
    } as T;
  }
  if (cleanPath === '/api/vault/search' && method === 'POST') {
    const query = String(body.query ?? '').toLowerCase();
    const matches: VaultSearchMatch[] = s.vaultDocuments
      .filter((d) => !query || d.title.toLowerCase().includes(query) || (d.summaryText ?? '').toLowerCase().includes(query) || (d.extractedTextPreview ?? '').toLowerCase().includes(query))
      .map((d, idx) => ({
        chunkId: `chunk-${d.id}-1`,
        documentId: d.id,
        versionId: `ver-${d.id}-v${d.currentVersion}`,
        spaceId: d.spaceId,
        documentTitle: d.title,
        fileName: d.fileName,
        chunkIndex: 0,
        pageOrSection: 'Page 1 — Executive Header & Terms',
        content: d.extractedTextPreview ?? d.summaryText ?? d.title,
        similarity: Number((0.94 - idx * 0.03).toFixed(2)),
        retrievalMethod: 'pgvector',
      }));
    return { matches, retrievalMethod: 'pgvector' } as T;
  }
  if (cleanPath === '/api/vault/qa' && method === 'POST') {
    const question = String(body.question ?? '');
    const resp: VaultQaResponse = {
      answer: `Grounded Vault answer for "${question}":\n\n• **INV-2026-4108 ($15,390)** differs from **PO-2026-882 ($12,852)** by $2,538 due to +2 optical sensor units ($1,700) and an unapproved $650 freight surcharge.\n• **SOC 2 Control CC8.1** mandates dual verification and human approval gates for disbursements over $10,000.\n• **Q4 Operating Memo** confirms AP reconciliation cycle time fell 64% after deploying automated verification.`,
      summary: 'Synthesized grounded citations across indexed Finance, Security, and Strategy documents.',
      confidence: 'high',
      citations: [
        { chunkId: `chunk-${s.vaultDocuments[0].id}-1`, documentId: s.vaultDocuments[0].id, documentTitle: s.vaultDocuments[0].title, pageOrSection: 'Page 1', excerpt: s.vaultDocuments[0].extractedTextPreview ?? '', similarity: 0.94 },
        { chunkId: `chunk-${s.vaultDocuments[2].id}-1`, documentId: s.vaultDocuments[2].id, documentTitle: s.vaultDocuments[2].title, pageOrSection: 'Control CC8.1', excerpt: s.vaultDocuments[2].extractedTextPreview ?? '', similarity: 0.91 },
      ],
      limitations: ['Interactive Demo sandbox data — synthetic indexed fixtures.'],
      modelId: 'gemini-4-hydrogen',
    };
    return resp as T;
  }
  if (cleanPath === '/api/vault/compare' && method === 'POST') {
    const docA = s.vaultDocuments.find((d) => d.id === body.documentAId) ?? s.vaultDocuments[0];
    const docB = s.vaultDocuments.find((d) => d.id === body.documentBId) ?? s.vaultDocuments[1];
    const resp: VaultComparisonResponse = {
      documentA: { id: docA.id, title: docA.title, fileName: docA.fileName, version: docA.currentVersion },
      documentB: { id: docB.id, title: docB.title, fileName: docB.fileName, version: docB.currentVersion },
      executiveSummary: `Side-by-side comparison between ${docA.title} and ${docB.title} highlights key financial and scope variances requiring Controller review.`,
      similarities: ['Matching vendor entity (Apex Industrial Supply) and PO reference PO-2026-882', 'Identical unit pricing ($850/unit for optical sensors, $425/unit for calibration harnesses)'],
      differences: [
        { topic: 'Optical Sensor Quantity', severity: 'high', documentAStatement: '12 units billed ($10,200.00)', documentBStatement: '10 units authorized ($8,500.00)', impact: '+$1,700.00 subtotal overage' },
        { topic: 'Expedited Freight Surcharge', severity: 'high', documentAStatement: '$650.00 freight line billed', documentBStatement: 'No freight surcharge authorized', impact: '+$650.00 unapproved charge' },
        { topic: 'Grand Total', severity: 'high', documentAStatement: '$15,390.00 (incl. $1,140 tax)', documentBStatement: '$12,852.00 (incl. $952 tax)', impact: '+$2,538.00 (+19.7%) total variance' },
      ],
      missingInDocumentA: [],
      missingInDocumentB: ['Expedited Freight Surcharge ($650.00)'],
      modelId: 'gemini-4-hydrogen',
    };
    return resp as T;
  }

  /* ---- Slate Verify ---- */
  if (cleanPath === '/api/verify/templates') {
    return { migrationPending: false, templates: s.verifyTemplates } as T;
  }
  if (cleanPath === '/api/verify/jobs' && method === 'GET') {
    return { migrationPending: false, jobs: s.verifyJobs } as T;
  }
  if (cleanPath === '/api/verify/jobs' && method === 'POST') {
    const src = s.vaultDocuments.find((d) => d.id === body.sourceDocumentId) ?? s.vaultDocuments[0];
    const tgt = s.vaultDocuments.find((d) => d.id === body.targetDocumentId) ?? s.vaultDocuments[1];
    const jobId = makeId('demo-verify-job');
    const newJob: VerificationJobRecord = {
      ...s.verifyJobs[0],
      id: jobId,
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : `${src.title} vs. ${tgt.title}`,
      sourceDocumentId: src.id,
      targetDocumentId: tgt.id,
      sourceDocumentTitle: src.title,
      targetDocumentTitle: tgt.title,
      status: 'needs_human_review',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    const findings = (s.verifyFindings.get(s.verifyJobs[0].id) ?? []).map((f, i) => ({
      ...f,
      id: `${jobId}-f-${i + 1}`,
      jobId,
      status: f.requiresHumanReview ? ('open' as const) : ('accepted' as const),
    }));
    s.verifyJobs = [newJob, ...s.verifyJobs];
    s.verifyFindings.set(jobId, findings);
    return { job: newJob, findings, auditLogs: s.verifyAuditLogs } as T;
  }
  const verifyJobDetailMatch = cleanPath.match(/^\/api\/verify\/jobs\/([^/]+)$/);
  if (verifyJobDetailMatch && method === 'GET') {
    const jobId = decodeURIComponent(verifyJobDetailMatch[1]);
    const job = s.verifyJobs.find((j) => j.id === jobId) ?? s.verifyJobs[0];
    return {
      job,
      findings: s.verifyFindings.get(job.id) ?? [],
      auditLogs: s.verifyAuditLogs.filter((l) => l.jobId === job.id),
    } as T;
  }
  const verifyFindingMatch = cleanPath.match(/^\/api\/verify\/findings\/([^/]+)\/decision$/);
  if (verifyFindingMatch && method === 'POST') {
    const findingId = decodeURIComponent(verifyFindingMatch[1]);
    let matched: VerificationFindingRecord | undefined;
    for (const list of s.verifyFindings.values()) {
      const found = list.find((f) => f.id === findingId);
      if (found) {
        found.status = (body.decision as VerificationFindingRecord['status']) ?? 'resolved';
        found.decidedBy = DEMO_USER_ID;
        found.decidedAt = nowIso();
        found.decisionNote = typeof body.note === 'string' ? body.note : null;
        found.updatedAt = nowIso();
        matched = found;
      }
    }
    return { finding: matched } as T;
  }
  const verifyReviewMatch = cleanPath.match(/^\/api\/verify\/jobs\/([^/]+)\/review$/);
  if (verifyReviewMatch && method === 'POST') {
    const jobId = decodeURIComponent(verifyReviewMatch[1]);
    const job = s.verifyJobs.find((j) => j.id === jobId) ?? s.verifyJobs[0];
    job.status = body.decision === 'rejected' ? 'rejected' : 'approved';
    job.reviewedBy = DEMO_USER_ID;
    job.reviewedAt = nowIso();
    job.reviewNotes = typeof body.reviewNotes === 'string' ? body.reviewNotes : null;
    job.updatedAt = nowIso();
    const log: VerifyAuditLogRecord = {
      id: makeId('demo-vaudit'),
      jobId: job.id,
      findingId: null,
      actorUserId: DEMO_USER_ID,
      actorName: 'Slate Demo User',
      eventType: job.status === 'approved' ? 'job_approved' : 'job_rejected',
      summary: `${job.status === 'approved' ? 'Approved' : 'Rejected'} ${job.title}`,
      details: { reviewNotes: job.reviewNotes },
      createdAt: nowIso(),
    };
    s.verifyAuditLogs = [log, ...s.verifyAuditLogs];
    return { job, findings: s.verifyFindings.get(job.id) ?? [], auditLogs: s.verifyAuditLogs.filter((l) => l.jobId === job.id) } as T;
  }
  if (cleanPath === '/api/verify/audit-logs') {
    return { migrationPending: false, auditLogs: s.verifyAuditLogs } as T;
  }

  /* ---- Slate Flow ---- */
  if (cleanPath === '/api/flow/workspace') {
    const payload: FlowWorkspacePayload = {
      migrationPending: false,
      templates: [...BUILTIN_FLOW_TEMPLATES],
      workflows: s.flowWorkflows,
      recentRuns: s.flowRuns,
      pendingApprovals: s.flowApprovals.filter((a) => a.status === 'pending'),
    };
    return payload as T;
  }
  const flowWfDetailMatch = cleanPath.match(/^\/api\/flow\/workflows\/([^/]+)$/);
  if (flowWfDetailMatch && method === 'GET') {
    const wfId = decodeURIComponent(flowWfDetailMatch[1]);
    const workflow = s.flowWorkflows.find((w) => w.id === wfId) ?? s.flowWorkflows[0];
    const versions = s.flowVersions.get(workflow.id) ?? [];
    const detail: FlowWorkflowDetailPayload = { workflow, versions, latestVersion: versions[0] ?? null };
    return detail as T;
  }
  const flowExecMatch = cleanPath.match(/^\/api\/flow\/workflows\/([^/]+)\/execute$/);
  if (flowExecMatch && method === 'POST') {
    const wfId = decodeURIComponent(flowExecMatch[1]);
    const workflow = s.flowWorkflows.find((w) => w.id === wfId) ?? s.flowWorkflows[0];
    const runId = makeId('demo-flow-run');
    const apprId = makeId('demo-flow-appr');
    const run: FlowRunRecord = {
      ...s.flowRuns[0],
      id: runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : makeId('idem'),
      triggerPayload: (body.triggerPayload as Record<string, unknown>) ?? {},
      status: 'waiting_approval',
      pendingApprovalId: apprId,
      startedAt: nowIso(),
      completedAt: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    const approval: FlowApprovalRecord = {
      ...s.flowApprovals[0],
      id: apprId,
      runId,
      workflowId: workflow.id,
      workflowName: workflow.name,
      status: 'pending',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    const steps = (s.flowSteps.get(s.flowRuns[0].id) ?? []).map((st, idx) => ({
      ...st,
      id: `${runId}-s-${idx + 1}`,
      runId,
      workflowId: workflow.id,
    }));
    s.flowRuns = [run, ...s.flowRuns];
    s.flowApprovals = [approval, ...s.flowApprovals];
    s.flowSteps.set(runId, steps);
    return { run, steps, approvals: [approval], deduplicated: false } as T;
  }
  const flowRunDetailMatch = cleanPath.match(/^\/api\/flow\/runs\/([^/]+)$/);
  if (flowRunDetailMatch && method === 'GET') {
    const runId = decodeURIComponent(flowRunDetailMatch[1]);
    const run = s.flowRuns.find((r) => r.id === runId) ?? s.flowRuns[0];
    const payload: FlowRunDetailPayload = {
      run,
      steps: s.flowSteps.get(run.id) ?? [],
      approvals: s.flowApprovals.filter((a) => a.runId === run.id),
    };
    return payload as T;
  }
  const flowApprovalDecideMatch = cleanPath.match(/^\/api\/flow\/approvals\/([^/]+)\/decide$/);
  if (flowApprovalDecideMatch && method === 'POST') {
    const apprId = decodeURIComponent(flowApprovalDecideMatch[1]);
    const approval = s.flowApprovals.find((a) => a.id === apprId) ?? s.flowApprovals[0];
    const decision = body.decision === 'rejected' ? 'rejected' : 'approved';
    approval.status = decision;
    approval.decidedBy = DEMO_USER_ID;
    approval.decidedByName = 'Slate Demo User';
    approval.decisionNote = typeof body.decisionNote === 'string' ? body.decisionNote : null;
    approval.decidedAt = nowIso();
    approval.updatedAt = nowIso();
    const run = s.flowRuns.find((r) => r.id === approval.runId) ?? s.flowRuns[0];
    run.status = 'completed';
    run.pendingApprovalId = null;
    run.completedAt = nowIso();
    run.updatedAt = nowIso();
    const steps = s.flowSteps.get(run.id) ?? [];
    for (const st of steps) {
      if (st.status === 'waiting_approval') {
        st.status = 'completed';
        st.branchTaken = decision;
        st.completedAt = nowIso();
      }
    }
    return { approval, runDetail: { run, steps, approvals: [approval] } } as T;
  }

  /* ---- Slate Scout ---- */
  if (cleanPath === '/api/scout/workspace') {
    const payload: ScoutWorkspacePayload = {
      migrationPending: false,
      providerStatus: {
        geminiSearchGroundingConfigured: true,
        configuredFeedSourcesCount: s.scoutSources.length,
        activeScheduledMissionsCount: s.scoutMissions.filter((m) => m.status === 'active').length,
      },
      missions: s.scoutMissions,
      topics: s.scoutTopics,
      sources: s.scoutSources,
      findings: s.scoutFindings,
      reports: s.scoutReports,
      usage: { module: 'scout', requests30d: 18, units30d: 36, tokens30d: 22_400, estimatedCostUsd30d: 0.04 },
    };
    return payload as T;
  }
  if (cleanPath === '/api/scout/reports' && method === 'POST') {
    const rep: ScoutReportRecord = {
      ...s.scoutReports[0],
      id: makeId('demo-srep'),
      title: String(body.title ?? 'Executive Competitive Intelligence Brief'),
      createdAt: nowIso(),
    };
    s.scoutReports = [rep, ...s.scoutReports];
    return { report: rep } as T;
  }
  if (/^\/api\/scout\/missions\/[^/]+\/run$/.test(cleanPath) && method === 'POST') {
    return {
      findingsCreated: [],
      providerMessages: ['Interactive Demo sandbox: displaying verified competitive & regulatory findings.'],
      tokensUsed: 420,
    } as T;
  }

  /* ---- Slate Signal ---- */
  if (cleanPath === '/api/signal/workspace') {
    const payload: SignalWorkspacePayload = {
      migrationPending: false,
      sources: s.signalSources,
      rules: s.signalRules,
      events: s.signalEvents,
      alerts: s.signalAlerts,
      history: s.signalHistory,
      counts: {
        openRuleAlerts: s.signalAlerts.filter((a) => a.origin === 'rule_based' && a.status !== 'resolved').length,
        openAiObservations: s.signalAlerts.filter((a) => a.origin === 'ai_observation' && a.status !== 'resolved').length,
        escalatedAlerts: s.signalAlerts.filter((a) => a.status === 'escalated').length,
        resolvedAlerts: s.signalAlerts.filter((a) => a.status === 'resolved').length,
        activeRules: s.signalRules.filter((r) => r.isEnabled).length,
      },
      usage: { module: 'signal', requests30d: 34, units30d: 68, tokens30d: 11_200, estimatedCostUsd30d: 0.02 },
    };
    return payload as T;
  }
  const sigRuleToggleMatch = cleanPath.match(/^\/api\/signal\/rules\/([^/]+)$/);
  if (sigRuleToggleMatch && method === 'PATCH') {
    const id = decodeURIComponent(sigRuleToggleMatch[1]);
    const rule = s.signalRules.find((r) => r.id === id) ?? s.signalRules[0];
    if (typeof body.isEnabled === 'boolean') rule.isEnabled = body.isEnabled;
    return { rule } as T;
  }
  const sigAlertActMatch = cleanPath.match(/^\/api\/signal\/alerts\/([^/]+)\/action$/);
  if (sigAlertActMatch && method === 'POST') {
    const id = decodeURIComponent(sigAlertActMatch[1]);
    const alert = s.signalAlerts.find((a) => a.id === id) ?? s.signalAlerts[0];
    const action = String(body.action ?? 'acknowledge');
    if (action === 'acknowledge') {
      alert.status = 'acknowledged';
      alert.acknowledgedAt = nowIso();
    } else if (action === 'escalate') {
      alert.status = 'escalated';
      alert.escalationLevel += 1;
      alert.escalatedTo = typeof body.escalatedTo === 'string' ? body.escalatedTo : 'VP Operations';
      alert.escalatedAt = nowIso();
    } else if (action === 'resolve') {
      alert.status = 'resolved';
      alert.resolvedAt = nowIso();
      alert.resolutionNote = typeof body.resolutionNote === 'string' ? body.resolutionNote : 'Resolved in demo';
    } else if (action === 'assign' && typeof body.assignedToName === 'string') {
      alert.assignedToName = body.assignedToName;
    }
    alert.updatedAt = nowIso();
    return { alert } as T;
  }
  if (cleanPath === '/api/signal/observations' && method === 'POST') {
    const alert: SignalAlertRecord = {
      ...s.signalAlerts[2],
      id: makeId('demo-sig-obs'),
      title: 'AI Observation: Consistent AP throughput across non-disputed vendors',
      summary: 'AI-generated observation (non-rule): Clean-match vendor invoices clear verification in under 15 seconds while high-variance invoices drive 100% of Controller queue dwell time.',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    s.signalAlerts = [alert, ...s.signalAlerts];
    return { alert } as T;
  }

  /* ---- Slate Pulse ---- */
  if (cleanPath === '/api/pulse/workspace') {
    const payload: PulseWorkspacePayload = {
      migrationPending: false,
      datasets: s.pulseDatasets,
      kpis: s.pulseKpis,
      snapshots: s.pulseSnapshots,
      trends: s.pulseTrends,
      dashboards: s.pulseDashboards,
      reports: s.pulseReports,
      categoryBreakdowns: s.pulseCategoryBreakdowns,
      usage: { module: 'pulse', requests30d: 28, units30d: 72, tokens30d: 16_400, estimatedCostUsd30d: 0.03 },
    };
    return payload as T;
  }
  if (cleanPath === '/api/pulse/reports' && method === 'POST') {
    const rep: PulseReportRecord = {
      ...s.pulseReports[0],
      id: makeId('demo-pulse-rep'),
      title: String(body.title ?? 'SQL-Verified Executive Pulse Report'),
      createdAt: nowIso(),
    };
    s.pulseReports = [rep, ...s.pulseReports];
    return { report: rep } as T;
  }
  if (cleanPath === '/api/pulse/analytics/query' && method === 'POST') {
    const question = String(body.question ?? '');
    const resp: PulseNlAnalyticsResponse = {
      question,
      answer: `SQL-backed Pulse result: For November 2026, **Monthly Recurring Revenue** reached **$456,000** (+7.04% MoM, beating the $450,000 target), **Blended Gross Margin** stood at **79.27%**, and **Active Customer Accounts** grew to **133** (50 Enterprise, 83 Mid-Market).`,
      grounded: true,
      refusedUnbackedClaim: false,
      provider: 'deterministic_sql',
      matchedCalculations: s.pulseReports[0].calculationReferences,
      dataLimitations: [],
    };
    return resp as T;
  }

  /* ---- Billing & Organization Admin ---- */
  if (cleanPath === '/api/billing/workspace') {
    return buildBillingPayload(s) as T;
  }
  if (cleanPath === '/api/org-admin/workspace') {
    return buildOrgAdminPayload(s) as T;
  }
  if (cleanPath === '/api/org-admin/departments' && method === 'POST') {
    const department: OrgDepartmentRecord = {
      id: makeId('demo-dept'),
      organizationId: DEMO_ORG_ID,
      name: String(body.name ?? 'New Department'),
      code: String(body.code ?? 'NEW').toUpperCase().slice(0, 6),
      description: typeof body.description === 'string' ? body.description : null,
      leadName: typeof body.leadName === 'string' ? body.leadName : 'Slate Demo User',
      teamsCount: 0,
      createdAt: nowIso(),
    };
    s.departments = [...s.departments, department];
    return { department, workspace: buildOrgAdminPayload(s) } as T;
  }
  if (cleanPath === '/api/org-admin/teams' && method === 'POST') {
    const dept = s.departments.find((d) => d.id === body.departmentId);
    const team: OrgTeamRecord = {
      id: makeId('demo-team'),
      organizationId: DEMO_ORG_ID,
      workspaceId: typeof body.workspaceId === 'string' ? body.workspaceId : s.activeWorkspaceId,
      departmentId: dept?.id ?? null,
      departmentName: dept?.name ?? null,
      name: String(body.name ?? 'New Team'),
      description: typeof body.description === 'string' ? body.description : null,
      memberCount: 1,
      memberUserIds: [DEMO_USER_ID],
      createdAt: nowIso(),
    };
    s.teams = [...s.teams, team];
    return { team, workspace: buildOrgAdminPayload(s) } as T;
  }

  return { ok: true } as T;
}

export function buildStaticDemoAiMessageResponse(
  conversationId: string,
  content: string,
  modelId = 'gemini-4-hydrogen',
): AiSendMessageResponse {
  const s = getStore();
  const now = nowIso();
  const q = content.toLowerCase();

  let answer =
    `Grounded Demo Synthesis for "${content.trim().slice(0, 140)}":\n\n` +
    `• **Slate Verify**: INV-2026-4108 ($15,390) has a **$2,538.00 variance** vs PO-2026-882 ($12,852) due to +2 optical sensor units and an unapproved $650 freight surcharge, while INV-2026-4119 ($6,696) passed cleanly.\n` +
    `• **Slate Pulse**: November SQL-verified MRR reached **$456,000** (+7.04% MoM) with **79.27% blended gross margin** across 133 active accounts.\n` +
    `• **Slate Signal & Flow**: 1 workflow run is paused at the Finance Controller approval gate, and 1 critical variance alert is open for disposition.`;

  if (q.includes('competitor') || q.includes('scout') || q.includes('pricing')) {
    answer =
      `Grounded Slate Scout Competitive Summary:\n\n` +
      `• **Northstar Ops**: Introduced an 8% enterprise volume tier above 100 seats with paid audit add-ons.\n` +
      `• **Vanguard Analytics**: Launched a mid-market ERP AP detector, but lacks deterministic human approval gates.\n` +
      `• **Meridian Cloud**: Added EU Frankfurt data residency for regulated European procurement teams.\n` +
      `• **EU AI Act Guidance**: Reinforces deterministic verification and human-in-the-loop audit logs for high-value financial disbursements.`;
  } else if (q.includes('mrr') || q.includes('revenue') || q.includes('margin') || q.includes('pulse')) {
    answer =
      `SQL-Verified Slate Pulse Financial Summary (2026 H2):\n\n` +
      `• **Monthly Recurring Revenue**: Climbed from $328,000 (Jun) to **$456,000 (Nov)** (+39.0% over 6 months, beating the $450,000 target).\n` +
      `• **Blended Gross Margin**: Expanded steadily to **79.27%** (+127 bps above the 78.0% target).\n` +
      `• **Segment Mix**: Enterprise accounts generated $1.53M cumulative H2 revenue (65.4%) across 50 accounts; Mid-Market generated $808.5K across 83 accounts.`;
  }

  const structured: StructuredAiResponse = {
    answer,
    summary: 'Synthesized grounded demo intelligence across Vault, Verify, Flow, Scout, Signal, and Pulse.',
    confidence: 'high',
    citations: [
      { sourceId: s.vaultDocuments[0].id, title: s.vaultDocuments[0].title, module: 'vault', excerpt: 'INV-2026-4108 Total: $15,390.00 vs PO-2026-882 Total: $12,852.00', isDemo: true },
      { sourceId: s.vaultDocuments[2].id, title: s.vaultDocuments[2].title, module: 'vault', excerpt: 'SOC 2 CC8.1 mandates human approval gates for disbursements > $10,000.', isDemo: true },
    ],
    followUpSuggestions: [
      'Inspect open Slate Verify findings on INV-2026-4108',
      'Compare November MRR against target in Slate Pulse',
      'Review competitor pricing shifts in Slate Scout',
    ],
    proposedActions: [],
    dataLimitations: ['Interactive Demo sandbox — synthetic enterprise workspace data.'],
  };

  const userMessage: TableRow<'ai_messages'> = {
    id: makeId('demo-msg-u'),
    conversation_id: conversationId,
    organization_id: DEMO_ORG_ID,
    workspace_id: s.activeWorkspaceId,
    user_id: DEMO_USER_ID,
    role: 'user',
    content,
    attachments_json: [] as Json,
    structured_response_json: null,
    citations_json: [] as Json,
    provider: null,
    model_id: modelId,
    token_usage_json: null,
    created_at: now,
  };

  const assistantMessage: TableRow<'ai_messages'> = {
    id: makeId('demo-msg-a'),
    conversation_id: conversationId,
    organization_id: DEMO_ORG_ID,
    workspace_id: s.activeWorkspaceId,
    user_id: DEMO_USER_ID,
    role: 'assistant',
    content: answer,
    attachments_json: [] as Json,
    structured_response_json: structured as unknown as Json,
    citations_json: structured.citations as unknown as Json,
    provider: 'gemini',
    model_id: modelId,
    token_usage_json: { inputTokens: 840, outputTokens: 195, totalTokens: 1035, estimatedCostUsd: 0.0011 } as Json,
    created_at: now,
  };

  const existing = s.messagesByConversation.get(conversationId) ?? [];
  s.messagesByConversation.set(conversationId, [...existing, userMessage, assistantMessage]);

  const exec: AiExecutionRecord = {
    id: makeId('demo-ai-exec'),
    organizationId: DEMO_ORG_ID,
    workspaceId: s.activeWorkspaceId,
    conversationId,
    messageId: assistantMessage.id,
    userId: DEMO_USER_ID,
    provider: 'gemini',
    modelId,
    promptTemplateId: 'ask_slate_grounded_v1',
    status: 'completed',
    latencyMs: 620,
    inputTokens: 840,
    outputTokens: 195,
    totalTokens: 1035,
    estimatedCostUsd: 0.0011,
    safetyFlags: [],
    errorCode: null,
    errorMessage: null,
    createdAt: now,
    completedAt: now,
  };
  s.aiExecutions = [exec, ...s.aiExecutions];

  return {
    userMessage,
    assistantMessage,
    structured,
    actions: [],
    execution: exec,
    usage: { inputTokens: 840, outputTokens: 195, totalTokens: 1035, estimatedCostUsd: 0.0011 },
  };
}
