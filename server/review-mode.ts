/**
 * Server-Only Screen Review Access & Interactive Sandbox for Preview Environments.
 *
 * Security invariants:
 * - Active ONLY when Supabase is NOT configured (`!getSupabaseConfigStatus().publicReady`).
 * - NEVER stores literal passwords or secrets in source code.
 * - Supports server-side `process.env.SLATE_REVIEW_PASSWORD` (and optional `SLATE_REVIEW_EMAIL`)
 *   configured via Settings -> Secrets, which always overrides any claimed credential.
 * - When `SLATE_REVIEW_PASSWORD` is unset and no reviewer credential has been claimed yet,
 *   exposes a one-time atomic first-run claim endpoint (`POST /api/review/claim`) that hashes
 *   the reviewer-chosen password with `crypto.scryptSync` + 16-byte random salt and locks itself.
 * - Issues HMAC-SHA256 signed Bearer tokens verified strictly on the server (held in client JS memory).
 * - Unauthenticated requests to every protected `/api/*` route pass through to `requireSupabaseConfigured`
 *   and continue to fail closed.
 */

import crypto from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { INITIAL_SLATE_AGENTS } from '../lib/agents/catalog';
import type {
  AgentApprovalPolicy,
  AgentExecutionLimits,
  AgentKnowledgePermissions,
  AgentModelConfig,
  AgentRecord,
  AgentRunRecord,
  AgentToolCallRecord,
  AgentsWorkspacePayload,
} from '../lib/agents/types';
import { defaultModelRegistry } from '../lib/ai/models';
import { defaultToolRegistry } from '../lib/ai/tools';
import type {
  ActionProposalRecord,
  AiExecutionRecord,
  StructuredAiResponse,
} from '../lib/ai/types';
import { BUILTIN_FLOW_TEMPLATES, getFlowTemplateByKey } from '../lib/flow/templates';
import type {
  FlowCategory,
  FlowGraphDefinition,
  FlowWorkflowDetailPayload,
  FlowWorkflowRecord,
  FlowWorkflowVersionRecord,
  FlowWorkspacePayload,
} from '../lib/flow/types';
import { validateFlowGraph } from '../lib/flow/validator';
import {
  FlowAsyncWorker,
  InMemoryFlowStorageAdapter,
  type FlowActionExecutionOutput,
  type FlowActionRunner,
  type FlowWorkerAuthContext,
} from '../lib/flow/worker';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isMigrationPendingError } from '../lib/bi/usage';
import { createAdminSupabaseClient } from '../lib/supabase/admin';
import { getPublicSupabaseEnv, getSupabaseConfigStatus } from '../lib/supabase/env';
import type { Database, Json, TableRow, ThemePreference } from '../lib/supabase/types';
import { chunkDocumentSections, estimateTokenCount } from '../lib/vault/chunker';
import type {
  VaultDocumentRecord,
  VaultDocumentVersionRecord,
  VaultKnowledgeSpace,
  VaultSearchMatch,
} from '../lib/vault/types';
import { compareInvoiceAgainstPurchaseOrder } from '../lib/verify/comparator';
import { extractStructuredFinancialDocDeterministic } from '../lib/verify/extractor';
import {
  DEFAULT_INVOICE_VS_PO_RULES,
  DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
} from '../lib/verify/templates';
import type {
  VerificationFindingRecord,
  VerificationJobRecord,
  VerifyAuditLogRecord,
  VerifyFindingStatus,
  VerifyTemplateRecord,
} from '../lib/verify/types';
import type { CommandCenterPayload, GlobalSearchResultItem } from './command-center';
import type {
  OrganizationOverviewPayload,
  ReviewAccessStatus,
  SessionBootstrap,
  SessionOrganizationSummary,
  SessionWorkspaceSummary,
} from './session-context';
import {
  createInitialReviewBiSandbox,
  handleReviewBiRoute,
  type ReviewBiSandbox,
} from './review-bi-sandbox';
import {
  createInitialReviewCommercialSandbox,
  handleReviewCommercialRoute,
  handleReviewPaymentWebhook,
  resolveReviewPlatformAdmin,
  type ReviewCommercialSandbox,
} from './review-commercial-sandbox';

// ============================================================================
// Server-Side Credential & Signed Token Verification (Zero Hardcoded Secrets)
// ============================================================================

interface ClaimedReviewerCredential {
  email: string;
  fullName: string;
  saltHex: string;
  hashHex: string;
  claimedAt: string;
}

interface VerifiedReviewPrincipal {
  userId: string;
  email: string;
  fullName: string;
  tokenId: string;
  scope?: 'review' | 'demo';
}

const SESSION_SIGNING_SECRET =
  process.env.SLATE_SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const DEFAULT_CHAT_MODEL_ID = defaultModelRegistry.getDefaultChatModel().id;
const REVIEW_TOKEN_TTL_SECONDS = 4 * 60 * 60; // 4-hour temporary review session
const REVIEW_AUTH_WINDOW_MS = 15 * 60 * 1000;
const REVIEW_AUTH_MAX_ATTEMPTS = 20;
const REVIEW_USER_ID = '00000000-0000-4000-8000-000000000101';
const ORG_PRIMARY_ID = '00000000-0000-4000-8000-000000000201';
const ORG_SECONDARY_ID = '00000000-0000-4000-8000-000000000202';
const WS_OPS_ID = '00000000-0000-4000-8000-000000000301';
const WS_FINANCE_ID = '00000000-0000-4000-8000-000000000302';
const WS_ADVISORY_ID = '00000000-0000-4000-8000-000000000303';
const ROLE_OWNER_ID = '00000000-0000-4000-8000-000000000401';

const OWNER_PERMISSIONS: string[] = [
  'org.read',
  'org.manage',
  'billing.manage',
  'workspace.manage',
  'members.invite',
  'members.manage_roles',
  'vault.read',
  'vault.write',
  'scout.read',
  'scout.manage',
  'scout.write',
  'signal.read',
  'signal.triage',
  'signal.manage_rules',
  'pulse.read',
  'pulse.manage',
  'flow.read',
  'flow.write',
  'flow.run',
  'flow.manage',
  'flow.execute',
  'verify.read',
  'verify.write',
  'verify.decide',
];

let claimedCredential: ClaimedReviewerCredential | null = null;
const revokedTokenIds = new Set<string>();
const reviewAuthAttemptsByIp = new Map<string, number[]>();

function checkReviewAuthRateLimit(req: Request): boolean {
  const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const cutoff = now - REVIEW_AUTH_WINDOW_MS;
  const recent = (reviewAuthAttemptsByIp.get(clientKey) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= REVIEW_AUTH_MAX_ATTEMPTS) {
    reviewAuthAttemptsByIp.set(clientKey, recent);
    return false;
  }
  recent.push(now);
  reviewAuthAttemptsByIp.set(clientKey, recent);
  return true;
}

function isReviewModeAvailable(): boolean {
  return !getSupabaseConfigStatus().publicReady;
}

export function isDemoAccessEnabled(): boolean {
  return process.env.SLATE_DEMO_ACCESS_ENABLED?.trim().toLowerCase() !== 'false';
}

function getEnvReviewPassword(): string | null {
  const value = process.env.SLATE_REVIEW_PASSWORD;
  return value && value.trim().length > 0 ? value : null;
}

function getEnvReviewEmail(): string | null {
  const value = process.env.SLATE_REVIEW_EMAIL?.trim().toLowerCase();
  return value && value.length > 0 ? value : null;
}

export function getReviewAccessStatus(active: boolean): ReviewAccessStatus {
  const configuredByEnv = Boolean(getEnvReviewPassword());
  return {
    available: isReviewModeAvailable(),
    configuredByEnv,
    claimed: Boolean(claimedCredential),
    active,
  };
}

function deriveNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? 'Reviewer';
  const cleaned = local.replace(/[._-]+/g, ' ').trim();
  if (!cleaned) return 'Slate Reviewer';
  return cleaned
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function hashPasswordScrypt(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString('hex');
}

function signReviewToken(principal: VerifiedReviewPrincipal): {
  token: string;
  expiresAt: string;
  ttlSeconds: number;
} {
  const ttlSeconds = principal.scope === 'demo' ? 2 * 60 * 60 : REVIEW_TOKEN_TTL_SECONDS;
  const expSeconds = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = {
    sub: principal.userId,
    email: principal.email,
    name: principal.fullName,
    jti: principal.tokenId,
    scope: principal.scope ?? 'review',
    exp: expSeconds,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(`v1.${payloadB64}`)
    .digest('base64url');
  return {
    token: `v1.${payloadB64}.${sigB64}`,
    expiresAt: new Date(expSeconds * 1000).toISOString(),
    ttlSeconds,
  };
}

const SANDBOX_COOKIE_NAME = 'slate_sandbox_session';

function isHttpsReq(req: Request): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return req.secure;
}

function readSandboxCookie(req: Request): string | null {
  const raw = req.headers.cookie;
  if (typeof raw !== 'string' || !raw) return null;
  for (const segment of raw.split(';')) {
    const idx = segment.indexOf('=');
    if (idx === -1) continue;
    const key = segment.slice(0, idx).trim();
    if (key === SANDBOX_COOKIE_NAME) {
      const val = segment.slice(idx + 1).trim();
      return val ? decodeURIComponent(val) : null;
    }
  }
  return null;
}

function setSandboxSessionCookie(req: Request, res: Response, token: string, maxAgeSeconds: number): void {
  const secure = isHttpsReq(req);
  const parts = [
    `${SANDBOX_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    `SameSite=${secure ? 'None' : 'Lax'}`,
  ];
  if (secure) {
    parts.push('Secure', 'Partitioned');
  }
  const serialized = parts.join('; ');
  const existing = res.getHeader('Set-Cookie');
  const nextCookies = Array.isArray(existing)
    ? [...existing.map(String), serialized]
    : existing
      ? [String(existing), serialized]
      : [serialized];
  res.setHeader('Set-Cookie', nextCookies);
}

export function clearSandboxSessionCookie(req: Request, res: Response): void {
  setSandboxSessionCookie(req, res, '', 0);
}

export function verifyReviewBearerToken(req: Request): VerifiedReviewPrincipal | null {
  const authHeader = req.headers.authorization;
  let rawToken: string | null = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  } else {
    rawToken = readSandboxCookie(req);
  }
  if (!rawToken) {
    return null;
  }

  const parts = rawToken.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return null;
  }

  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(`v1.${payloadB64}`)
    .digest();

  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      email?: string;
      name?: string;
      jti?: string;
      scope?: 'review' | 'demo';
      exp?: number;
    };
    const scope: 'review' | 'demo' = parsed.scope === 'demo' ? 'demo' : 'review';
    if (scope === 'demo' && !isDemoAccessEnabled()) {
      return null;
    }
    if (scope === 'review' && !isReviewModeAvailable()) {
      return null;
    }
    if (
      !parsed.sub ||
      !parsed.email ||
      !parsed.jti ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Math.floor(Date.now() / 1000) ||
      revokedTokenIds.has(parsed.jti)
    ) {
      return null;
    }
    return {
      userId: parsed.sub,
      email: parsed.email,
      fullName: parsed.name || deriveNameFromEmail(parsed.email),
      tokenId: parsed.jti,
      scope,
    };
  } catch {
    return null;
  }
}

export function resetReviewModeStateForTests(): void {
  claimedCredential = null;
  revokedTokenIds.clear();
  reviewAuthAttemptsByIp.clear();
  sandboxState = null;
}

// ============================================================================
// Interactive Screen Review Sandbox State (All 14 Slate AI Modules)
// ============================================================================

interface VaultStoredChunk {
  id: string;
  documentId: string;
  versionId: string;
  spaceId: string;
  chunkIndex: number;
  pageOrSection: string;
  content: string;
  tokenEstimate: number;
}

interface ReviewSandboxState {
  activeOrganizationId: string;
  activeWorkspaceId: string;
  theme: ThemePreference;
  organizations: SessionOrganizationSummary[];
  workspaces: SessionWorkspaceSummary[];
  members: OrganizationOverviewPayload['members'];
  workspaceMembers: OrganizationOverviewPayload['workspaceMembers'];
  invitations: OrganizationOverviewPayload['invitations'];
  briefing: TableRow<'command_briefings'> | null;
  metrics: TableRow<'business_metrics'>[];
  approvals: TableRow<'approval_requests'>[];
  alerts: TableRow<'priority_alerts'>[];
  workflowsSummary: TableRow<'workspace_workflows'>[];
  activities: TableRow<'business_activities'>[];
  recentDocuments: TableRow<'workspace_documents'>[];
  discoveries: TableRow<'research_discoveries'>[];
  tasks: TableRow<'workspace_tasks'>[];
  notifications: TableRow<'user_notifications'>[];
  conversations: TableRow<'ai_conversations'>[];
  messagesByConversation: Map<string, TableRow<'ai_messages'>[]>;
  aiActions: ActionProposalRecord[];
  aiExecutions: AiExecutionRecord[];
  agents: AgentRecord[];
  agentRuns: AgentRunRecord[];
  agentToolCalls: AgentToolCallRecord[];
  vaultSpaces: VaultKnowledgeSpace[];
  vaultDocuments: VaultDocumentRecord[];
  vaultVersions: Map<string, VaultDocumentVersionRecord[]>;
  vaultChunks: VaultStoredChunk[];
  vaultFullText: Map<string, string>;
  verifyTemplates: VerifyTemplateRecord[];
  verifyJobs: VerificationJobRecord[];
  verifyFindings: Map<string, VerificationFindingRecord[]>;
  verifyAuditLogs: VerifyAuditLogRecord[];
  flowStorage: InMemoryFlowStorageAdapter;
  flowWorker: FlowAsyncWorker;
  bi: ReviewBiSandbox;
  commercial: ReviewCommercialSandbox;
}

let sandboxState: ReviewSandboxState | null = null;
const MAX_DEMO_SANDBOXES = 40;
const demoSandboxes = new Map<string, ReviewSandboxState>();

const DEMO_ROLE_NAMES: Record<string, string> = {
  owner: 'Owner',
  admin: 'Admin',
  analyst: 'Analyst',
  member: 'Member',
  viewer: 'Viewer',
};

function nowIso(offsetMinutes = 0): string {
  return new Date(Date.now() + offsetMinutes * 60_000).toISOString();
}

function createFlowWorkflowInMemory(
  storage: InMemoryFlowStorageAdapter,
  input: {
    organizationId: string;
    workspaceId: string;
    name: string;
    description: string;
    category: FlowCategory;
    templateKey: string | null;
    graph: FlowGraphDefinition;
    publish: boolean;
    publishedBy: string;
  },
): FlowWorkflowDetailPayload {
  const now = nowIso();
  const workflowId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const { result: validation } = validateFlowGraph(input.graph);

  const version: FlowWorkflowVersionRecord = {
    id: versionId,
    workflowId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    versionNumber: 1,
    status: input.publish ? 'published' : 'draft',
    graph: input.graph,
    validationSummary: validation,
    changeNote: 'Initial version',
    publishedAt: input.publish ? now : null,
    publishedBy: input.publish ? input.publishedBy : null,
    createdAt: now,
  };

  const workflow: FlowWorkflowRecord = {
    id: workflowId,
    organizationId: input.organizationId,
    workspaceId: input.workspaceId,
    key:
      input.templateKey ??
      (input.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'workflow'),
    name: input.name,
    description: input.description,
    category: input.category,
    status: input.publish ? 'published' : 'draft',
    currentDraftVersion: 1,
    publishedVersion: input.publish ? 1 : null,
    publishedVersionId: input.publish ? versionId : null,
    templateKey: input.templateKey,
    createdAt: now,
    updatedAt: now,
  };

  storage.workflows.set(workflowId, workflow);
  storage.versions.set(versionId, version);
  return {
    workflow,
    versions: [version],
    latestVersion: version,
  };
}

function getFlowWorkflowDetailInMemory(
  storage: InMemoryFlowStorageAdapter,
  workflowId: string,
  organizationId: string,
): FlowWorkflowDetailPayload | null {
  const workflow = storage.workflows.get(workflowId);
  if (!workflow || workflow.organizationId !== organizationId) return null;
  const versions = Array.from(storage.versions.values())
    .filter((v) => v.workflowId === workflowId)
    .sort((a, b) => b.versionNumber - a.versionNumber);
  return {
    workflow,
    versions,
    latestVersion: versions[0] ?? null,
  };
}

function buildReviewSandbox(principal: VerifiedReviewPrincipal): ReviewSandboxState {
  const organizations: SessionOrganizationSummary[] = [
    {
      id: ORG_PRIMARY_ID,
      name: 'Slate Enterprise Operations',
      slug: 'slate-enterprise-ops',
      accountType: 'business',
      planTier: 'enterprise',
      roleKey: 'owner',
      roleName: 'Owner',
      roleId: ROLE_OWNER_ID,
    },
    {
      id: ORG_SECONDARY_ID,
      name: 'Northwind Capital Advisory',
      slug: 'northwind-capital',
      accountType: 'business',
      planTier: 'growth',
      roleKey: 'owner',
      roleName: 'Owner',
      roleId: ROLE_OWNER_ID,
    },
  ];

  const workspaces: SessionWorkspaceSummary[] = [
    {
      id: WS_OPS_ID,
      organizationId: ORG_PRIMARY_ID,
      name: 'Executive Operations',
      slug: 'executive-operations',
      description: 'Primary cross-functional workspace for Vault, Verify, Flow, and AI Agents.',
      isDefault: true,
    },
    {
      id: WS_FINANCE_ID,
      organizationId: ORG_PRIMARY_ID,
      name: 'Finance & Procurement',
      slug: 'finance-procurement',
      description: 'Invoice verification, PO reconciliation, and approval governance.',
      isDefault: false,
    },
    {
      id: WS_ADVISORY_ID,
      organizationId: ORG_SECONDARY_ID,
      name: 'Portfolio Intelligence',
      slug: 'portfolio-intelligence',
      description: 'Market discovery and executive briefings.',
      isDefault: true,
    },
  ];

  const members: OrganizationOverviewPayload['members'] = [
    {
      id: crypto.randomUUID(),
      userId: principal.userId,
      email: principal.email,
      fullName: principal.fullName,
      roleKey: 'owner',
      roleName: 'Owner',
      status: 'active',
      joinedAt: nowIso(-43200),
    },
    {
      id: crypto.randomUUID(),
      userId: '00000000-0000-4000-8000-000000000102',
      email: 'elena.vance@slate-demo.internal',
      fullName: 'Elena Vance',
      roleKey: 'admin',
      roleName: 'Admin',
      status: 'active',
      joinedAt: nowIso(-21600),
    },
    {
      id: crypto.randomUUID(),
      userId: '00000000-0000-4000-8000-000000000103',
      email: 'marcus.chen@slate-demo.internal',
      fullName: 'Marcus Chen',
      roleKey: 'analyst',
      roleName: 'Analyst',
      status: 'active',
      joinedAt: nowIso(-10800),
    },
  ];

  const workspaceMembers: OrganizationOverviewPayload['workspaceMembers'] = members.map((m) => ({
    id: crypto.randomUUID(),
    workspaceId: WS_OPS_ID,
    userId: m.userId,
    email: m.email,
    fullName: m.fullName,
    roleKey: m.roleKey,
    roleName: m.roleName,
  }));

  const invitations: OrganizationOverviewPayload['invitations'] = [
    {
      id: crypto.randomUUID(),
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_FINANCE_ID,
      email: 'ap.controller@slate-demo.internal',
      roleKey: 'analyst',
      roleName: 'Analyst',
      status: 'pending',
      expiresAt: nowIso(10080),
      createdAt: nowIso(-720),
    },
  ];

  // --- Slate Vault Seed ---
  const spaceFinanceId = '00000000-0000-4000-8000-000000001001';
  const spaceSecurityId = '00000000-0000-4000-8000-000000001002';
  const spaceStrategyId = '00000000-0000-4000-8000-000000001003';

  const invoiceDocId = '00000000-0000-4000-8000-000000002001';
  const poDocId = '00000000-0000-4000-8000-000000002002';
  const soc2DocId = '00000000-0000-4000-8000-000000002003';
  const boardMemoDocId = '00000000-0000-4000-8000-000000002004';
  const cleanInvoiceDocId = '00000000-0000-4000-8000-000000002005';
  const cleanPoDocId = '00000000-0000-4000-8000-000000002006';

  const invoiceText = [
    'INVOICE',
    'Vendor: Apex Industrial Supply LLC',
    'Invoice Number: INV-2026-4108',
    'Purchase Order: PO-2026-882',
    'Date: 2026-11-24',
    'Currency: USD',
    '',
    'Line Items:',
    '1. Precision Optical Sensor Array | Qty: 12 | Unit Price: 850.00 | Total: 10200.00',
    '2. Industrial Calibration Harness | Qty: 8 | Unit Price: 425.00 | Total: 3400.00',
    '3. Expedited Freight Surcharge | Qty: 1 | Unit Price: 650.00 | Total: 650.00',
    '',
    'Subtotal: $14,250.00',
    'Tax: $1,140.00',
    'Total: $15,390.00',
  ].join('\n');

  const poText = [
    'PURCHASE ORDER',
    'Vendor: Apex Industrial Supply, Inc.',
    'PO Number: PO-2026-882',
    'Date: 2026-11-18',
    'Currency: USD',
    '',
    'Line Items:',
    '1. Precision Optical Sensor Array | Qty: 10 | Unit Price: 850.00 | Total: 8500.00',
    '2. Industrial Calibration Harness | Qty: 8 | Unit Price: 425.00 | Total: 3400.00',
    '',
    'Subtotal: $11,900.00',
    'Tax: $952.00',
    'Total: $12,852.00',
  ].join('\n');

  const cleanInvoiceText = [
    'INVOICE',
    'Vendor: Meridian Cloud Hardware Inc.',
    'Invoice Number: INV-2026-4119',
    'Purchase Order: PO-2026-904',
    'Date: 2026-11-22',
    'Currency: USD',
    '',
    'Line Items:',
    '1. Rackmount Telemetry Gateway | Qty: 4 | Unit Price: 1200.00 | Total: 4800.00',
    '2. Annual Redundant Support SLA | Qty: 1 | Unit Price: 1400.00 | Total: 1400.00',
    '',
    'Subtotal: $6,200.00',
    'Tax: $496.00',
    'Total: $6,696.00',
  ].join('\n');

  const cleanPoText = [
    'PURCHASE ORDER',
    'Vendor: Meridian Cloud Hardware Inc.',
    'PO Number: PO-2026-904',
    'Date: 2026-11-15',
    'Currency: USD',
    '',
    'Line Items:',
    '1. Rackmount Telemetry Gateway | Qty: 4 | Unit Price: 1200.00 | Total: 4800.00',
    '2. Annual Redundant Support SLA | Qty: 1 | Unit Price: 1400.00 | Total: 1400.00',
    '',
    'Subtotal: $6,200.00',
    'Tax: $496.00',
    'Total: $6,696.00',
  ].join('\n');

  const soc2Text = [
    'SLATE ENTERPRISE — SOC 2 TYPE II CONTROLS MATRIX (FY2026)',
    'Control CC6.1: Logical access to multi-tenant records requires server-verified authentication and row-level isolation.',
    'Control CC7.2: Automated AI agents operate strictly on least-privilege tool allowlists with immutable execution logs.',
    'Control CC8.1: Financial disbursements exceeding $10,000 require dual verification and explicit human approval gates in Slate Flow.',
  ].join('\n');

  const boardMemoText = [
    'Q4 EXECUTIVE OPERATING MEMO — SLATE ENTERPRISE',
    'Key Highlights:',
    '- Automated document verification reduced accounts payable reconciliation cycle time by 64% across North America operations.',
    '- Vendor invoice exception rate declined from 9.4% to 2.1% after enabling Invoice vs. PO rule checks.',
    '- Priority initiative: Expand Slate Flow approval gates to vendor onboarding and quarterly compliance attestations.',
  ].join('\n');

  const vaultSpaces: VaultKnowledgeSpace[] = [
    {
      id: spaceFinanceId,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      name: 'Finance & Procurement',
      slug: 'finance-procurement',
      description: 'Vendor invoices, purchase orders, and AP reconciliation packets.',
      isDefault: true,
      documentCount: 4,
      createdAt: nowIso(-20000),
      updatedAt: nowIso(-120),
    },
    {
      id: spaceSecurityId,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      name: 'Security & Governance',
      slug: 'security-governance',
      description: 'SOC 2 policies, RBAC standards, and AI approval guardrails.',
      isDefault: false,
      documentCount: 1,
      createdAt: nowIso(-18000),
      updatedAt: nowIso(-240),
    },
    {
      id: spaceStrategyId,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      name: 'Executive Strategy',
      slug: 'executive-strategy',
      description: 'Board memos, operating plans, and quarterly intelligence digests.',
      isDefault: false,
      documentCount: 1,
      createdAt: nowIso(-14000),
      updatedAt: nowIso(-360),
    },
  ];

  const vaultVersions = new Map<string, VaultDocumentVersionRecord[]>();
  const vaultChunks: VaultStoredChunk[] = [];
  const vaultFullText = new Map<string, string>();

  const seedVaultDoc = (spec: {
    id: string;
    spaceId: string;
    title: string;
    fileName: string;
    text: string;
    docType: string;
    overview: string;
    keyPoints: string[];
    entities: string[];
    offsetMin: number;
  }): VaultDocumentRecord => {
    const versionId = crypto.randomUUID();
    const chunks = chunkDocumentSections([{ label: 'Page 1', text: spec.text }]);
    const createdAt = nowIso(spec.offsetMin);
    const sha = crypto.createHash('sha256').update(spec.text).digest('hex');

    for (const c of chunks) {
      vaultChunks.push({
        id: crypto.randomUUID(),
        documentId: spec.id,
        versionId,
        spaceId: spec.spaceId,
        chunkIndex: c.chunkIndex,
        pageOrSection: c.pageOrSection,
        content: c.content,
        tokenEstimate: c.tokenEstimate,
      });
    }
    vaultFullText.set(spec.id, spec.text);
    vaultVersions.set(spec.id, [
      {
        id: versionId,
        documentId: spec.id,
        versionNumber: 1,
        fileName: spec.fileName,
        mimeType: 'text/plain',
        sizeBytes: Buffer.byteLength(spec.text, 'utf8'),
        sha256Hash: sha,
        processingStatus: 'indexed',
        processingError: null,
        chunkCount: chunks.length,
        summaryText: spec.overview,
        indexedAt: createdAt,
        createdAt,
      },
    ]);

    return {
      id: spec.id,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      spaceId: spec.spaceId,
      title: spec.title,
      fileName: spec.fileName,
      mimeType: 'text/plain',
      fileExtension: 'txt',
      sizeBytes: Buffer.byteLength(spec.text, 'utf8'),
      sha256Hash: sha,
      storageBucket: 'slate-vault-private',
      storagePath: `${ORG_PRIMARY_ID}/${WS_OPS_ID}/${spec.id}/v1/${spec.fileName}`,
      currentVersion: 1,
      processingStatus: 'indexed',
      processingError: null,
      chunkCount: chunks.length,
      tokenCount: estimateTokenCount(spec.text),
      summaryText: spec.overview,
      summaryJson: {
        overview: spec.overview,
        keyPoints: spec.keyPoints,
        entities: spec.entities,
        documentType: spec.docType,
      },
      metadata: { isDemoReview: true },
      extractedTextPreview: spec.text.slice(0, 420),
      uploadedBy: principal.userId,
      indexedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    };
  };

  const vaultDocuments: VaultDocumentRecord[] = [
    seedVaultDoc({
      id: invoiceDocId,
      spaceId: spaceFinanceId,
      title: 'Vendor Invoice INV-2026-4108 — Apex Industrial Supply',
      fileName: 'INV-2026-4108-apex-industrial.txt',
      text: invoiceText,
      docType: 'Vendor Invoice',
      overview:
        'Invoice INV-2026-4108 from Apex Industrial Supply LLC totaling $15,390.00 against PO-2026-882.',
      keyPoints: [
        'Billed 12x Precision Optical Sensor Arrays ($10,200.00)',
        'Billed 8x Industrial Calibration Harnesses ($3,400.00)',
        'Includes $650.00 Expedited Freight Surcharge',
      ],
      entities: ['Apex Industrial Supply LLC', 'INV-2026-4108', 'PO-2026-882'],
      offsetMin: -180,
    }),
    seedVaultDoc({
      id: poDocId,
      spaceId: spaceFinanceId,
      title: 'Purchase Order PO-2026-882 — Apex Industrial Supply',
      fileName: 'PO-2026-882-apex-industrial.txt',
      text: poText,
      docType: 'Purchase Order',
      overview:
        'Approved Purchase Order PO-2026-882 for Apex Industrial Supply, Inc. totaling $12,852.00.',
      keyPoints: [
        'Authorized 10x Precision Optical Sensor Arrays ($8,500.00)',
        'Authorized 8x Industrial Calibration Harnesses ($3,400.00)',
        'No freight surcharge authorized on original PO',
      ],
      entities: ['Apex Industrial Supply, Inc.', 'PO-2026-882'],
      offsetMin: -320,
    }),
    seedVaultDoc({
      id: soc2DocId,
      spaceId: spaceSecurityId,
      title: 'SOC 2 Type II Controls Matrix (FY2026)',
      fileName: 'soc2-controls-matrix-fy2026.txt',
      text: soc2Text,
      docType: 'Compliance Policy',
      overview:
        'Core access control, least-privilege AI agent governance, and >$10,000 approval thresholds.',
      keyPoints: [
        'CC6.1 enforces server-verified multi-tenant row isolation',
        'CC7.2 enforces least-privilege tool allowlists for all AI agents',
        'CC8.1 mandates human approval gates for disbursements > $10,000',
      ],
      entities: ['SOC 2 Type II', 'CC6.1', 'CC7.2', 'CC8.1'],
      offsetMin: -960,
    }),
    seedVaultDoc({
      id: boardMemoDocId,
      spaceId: spaceStrategyId,
      title: 'Q4 Executive Operating Memo',
      fileName: 'q4-executive-operating-memo.txt',
      text: boardMemoText,
      docType: 'Executive Memo',
      overview:
        'Q4 operational performance memo highlighting a 64% reduction in AP reconciliation time.',
      keyPoints: [
        'AP reconciliation cycle time cut by 64%',
        'Invoice exception rate dropped from 9.4% to 2.1%',
        'Expanding Slate Flow gates to vendor onboarding',
      ],
      entities: ['North America Operations', 'Slate Flow'],
      offsetMin: -1440,
    }),
    seedVaultDoc({
      id: cleanInvoiceDocId,
      spaceId: spaceFinanceId,
      title: 'Vendor Invoice INV-2026-4119 — Meridian Cloud Hardware',
      fileName: 'INV-2026-4119-meridian-hardware.txt',
      text: cleanInvoiceText,
      docType: 'Vendor Invoice',
      overview:
        'Clean-matched invoice INV-2026-4119 from Meridian Cloud Hardware Inc. totaling $6,696.00 against PO-2026-904.',
      keyPoints: [
        'Billed 4x Rackmount Telemetry Gateways ($4,800.00)',
        'Billed 1x Annual Redundant Support SLA ($1,400.00)',
        'Exact match to PO-2026-904 across quantity, unit price, and tax',
      ],
      entities: ['Meridian Cloud Hardware Inc.', 'INV-2026-4119', 'PO-2026-904'],
      offsetMin: -540,
    }),
    seedVaultDoc({
      id: cleanPoDocId,
      spaceId: spaceFinanceId,
      title: 'Purchase Order PO-2026-904 — Meridian Cloud Hardware',
      fileName: 'PO-2026-904-meridian-hardware.txt',
      text: cleanPoText,
      docType: 'Purchase Order',
      overview:
        'Approved Purchase Order PO-2026-904 for Meridian Cloud Hardware Inc. totaling $6,696.00.',
      keyPoints: [
        'Authorized 4x Rackmount Telemetry Gateways ($4,800.00)',
        'Authorized 1x Annual Redundant Support SLA ($1,400.00)',
        'Subtotal $6,200.00 + $496.00 tax = $6,696.00 total',
      ],
      entities: ['Meridian Cloud Hardware Inc.', 'PO-2026-904'],
      offsetMin: -720,
    }),
  ];

  // --- Slate Verify Seed (REAL deterministic extractor + comparator!) ---
  const verifyTemplateId = '00000000-0000-4000-8000-000000003001';
  const verifyTemplates: VerifyTemplateRecord[] = [
    {
      id: verifyTemplateId,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      key: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
      name: 'Invoice vs. Purchase Order Verification',
      description:
        'Deterministic cross-document verification comparing vendor, invoice/PO identifiers, currency, line item quantities & unit prices, tax, and totals.',
      sourceDocLabel: 'Vendor Invoice',
      targetDocLabel: 'Purchase Order',
      rules: [...DEFAULT_INVOICE_VS_PO_RULES],
      isSystemDefault: true,
      createdAt: nowIso(-20000),
      updatedAt: nowIso(-20000),
    },
  ];

  const sourceExtracted = extractStructuredFinancialDocDeterministic({
    text: invoiceText,
    documentRole: 'invoice',
    documentId: invoiceDocId,
    documentTitle: vaultDocuments[0].title,
  });
  const targetExtracted = extractStructuredFinancialDocDeterministic({
    text: poText,
    documentRole: 'purchase_order',
    documentId: poDocId,
    documentTitle: vaultDocuments[1].title,
  });
  const initialOutcome = compareInvoiceAgainstPurchaseOrder(
    sourceExtracted,
    targetExtracted,
    DEFAULT_INVOICE_VS_PO_RULES,
  );

  const initialVerifyJobId = '00000000-0000-4000-8000-000000003101';
  const initialVerifyJob: VerificationJobRecord = {
    id: initialVerifyJobId,
    organizationId: ORG_PRIMARY_ID,
    workspaceId: WS_OPS_ID,
    templateId: verifyTemplateId,
    templateKey: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
    title: 'INV-2026-4108 vs. PO-2026-882 (Apex Industrial Supply)',
    status: initialOutcome.requiresHumanReview ? 'needs_human_review' : 'approved',
    sourceDocumentId: invoiceDocId,
    targetDocumentId: poDocId,
    sourceDocumentTitle: vaultDocuments[0].title,
    targetDocumentTitle: vaultDocuments[1].title,
    sourceExtracted,
    targetExtracted,
    overallResult: initialOutcome.overallResult,
    requiresHumanReview: initialOutcome.requiresHumanReview,
    reviewReason: initialOutcome.reviewReason,
    aiModelId: DEFAULT_CHAT_MODEL_ID,
    aiConfidenceSummary: initialOutcome.aiConfidenceSummary,
    findingCounts: initialOutcome.findingCounts,
    reviewedBy: null,
    reviewedAt: null,
    reviewNotes: null,
    errorMessage: null,
    createdBy: principal.userId,
    createdAt: nowIso(-95),
    updatedAt: nowIso(-94),
  };

  const cleanSourceExtracted = extractStructuredFinancialDocDeterministic({
    text: cleanInvoiceText,
    documentRole: 'invoice',
    documentId: cleanInvoiceDocId,
    documentTitle: vaultDocuments[4].title,
  });
  const cleanTargetExtracted = extractStructuredFinancialDocDeterministic({
    text: cleanPoText,
    documentRole: 'purchase_order',
    documentId: cleanPoDocId,
    documentTitle: vaultDocuments[5].title,
  });
  const cleanOutcome = compareInvoiceAgainstPurchaseOrder(
    cleanSourceExtracted,
    cleanTargetExtracted,
    DEFAULT_INVOICE_VS_PO_RULES,
  );
  const cleanVerifyJobId = '00000000-0000-4000-8000-000000003102';
  const cleanVerifyJob: VerificationJobRecord = {
    id: cleanVerifyJobId,
    organizationId: ORG_PRIMARY_ID,
    workspaceId: WS_OPS_ID,
    templateId: verifyTemplateId,
    templateKey: DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
    title: 'INV-2026-4119 vs. PO-2026-904 (Meridian Cloud Hardware)',
    status: 'approved',
    sourceDocumentId: cleanInvoiceDocId,
    targetDocumentId: cleanPoDocId,
    sourceDocumentTitle: vaultDocuments[4].title,
    targetDocumentTitle: vaultDocuments[5].title,
    sourceExtracted: cleanSourceExtracted,
    targetExtracted: cleanTargetExtracted,
    overallResult: cleanOutcome.overallResult,
    requiresHumanReview: false,
    reviewReason: null,
    aiModelId: DEFAULT_CHAT_MODEL_ID,
    aiConfidenceSummary: cleanOutcome.aiConfidenceSummary,
    findingCounts: cleanOutcome.findingCounts,
    reviewedBy: principal.userId,
    reviewedAt: nowIso(-420),
    reviewNotes: 'All line items, tax, and totals reconciled cleanly within zero-tolerance policy.',
    errorMessage: null,
    createdBy: principal.userId,
    createdAt: nowIso(-460),
    updatedAt: nowIso(-420),
  };

  const verifyFindings = new Map<string, VerificationFindingRecord[]>();
  verifyFindings.set(
    initialVerifyJobId,
    initialOutcome.findings.map((draft) => ({
      ...draft,
      id: crypto.randomUUID(),
      jobId: initialVerifyJobId,
      status: 'open',
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
      createdAt: nowIso(-94),
      updatedAt: nowIso(-94),
    })),
  );
  verifyFindings.set(
    cleanVerifyJobId,
    cleanOutcome.findings.map((draft) => ({
      ...draft,
      id: crypto.randomUUID(),
      jobId: cleanVerifyJobId,
      status: 'accepted',
      decidedBy: principal.userId,
      decidedAt: nowIso(-420),
      decisionNote: 'Verified clean match',
      createdAt: nowIso(-459),
      updatedAt: nowIso(-420),
    })),
  );

  const verifyAuditLogs: VerifyAuditLogRecord[] = [
    {
      id: crypto.randomUUID(),
      jobId: initialVerifyJobId,
      findingId: null,
      actorUserId: principal.userId,
      actorName: principal.fullName,
      eventType: 'job_created',
      summary: 'Created Invoice vs. Purchase Order verification job for INV-2026-4108.',
      details: { sourceDocumentId: invoiceDocId, targetDocumentId: poDocId },
      createdAt: nowIso(-95),
    },
    {
      id: crypto.randomUUID(),
      jobId: initialVerifyJobId,
      findingId: null,
      actorUserId: null,
      actorName: 'Slate Verify Rule Engine',
      eventType: 'comparison_completed',
      summary: `Deterministic comparison completed: ${initialOutcome.overallResult} (${initialOutcome.findingCounts.openForReview} findings awaiting human review).`,
      details: { findingCounts: initialOutcome.findingCounts },
      createdAt: nowIso(-94),
    },
    {
      id: crypto.randomUUID(),
      jobId: cleanVerifyJobId,
      findingId: null,
      actorUserId: principal.userId,
      actorName: 'Elena Vance',
      eventType: 'job_approved',
      summary: 'Approved clean-matched verification job INV-2026-4119 vs. PO-2026-904 ($6,696.00).',
      details: { overallResult: cleanOutcome.overallResult },
      createdAt: nowIso(-420),
    },
  ];

  // --- Shared Slate AI Agents Seed (All 7 Initial Governed Agents) ---
  const agents: AgentRecord[] = INITIAL_SLATE_AGENTS.map((spec, idx) => ({
    id: `00000000-0000-4000-8000-00000000400${idx + 1}`,
    organizationId: ORG_PRIMARY_ID,
    workspaceId: WS_OPS_ID,
    key: spec.key,
    name: spec.name,
    roleType: spec.roleType,
    module: spec.module,
    objective: spec.objective,
    isSystemDefault: true,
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
    createdAt: nowIso(-20000),
    updatedAt: nowIso(-300),
  }));

  const sampleRunId = '00000000-0000-4000-8000-000000004101';
  const sampleRun2Id = '00000000-0000-4000-8000-000000004102';
  const sampleRun3Id = '00000000-0000-4000-8000-000000004103';
  const financeAgent = agents.find((a) => a.key === 'finance_agent') ?? agents[0];
  const monitoringAgent = agents.find((a) => a.key === 'monitoring_agent') ?? agents[0];
  const reportingAgent = agents.find((a) => a.key === 'reporting_agent') ?? agents[0];
  const agentRuns: AgentRunRecord[] = [
    {
      id: sampleRunId,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      agentId: financeAgent.id,
      agentKey: financeAgent.key,
      agentName: financeAgent.name,
      triggeredByUserId: principal.userId,
      triggeredByName: principal.fullName,
      flowRunId: null,
      goal: 'Audit INV-2026-4108 against PO-2026-882 and summarize variance findings.',
      status: 'completed',
      provider: 'gemini',
      modelId: financeAgent.modelConfig.modelId,
      inputTokens: 1120,
      outputTokens: 300,
      totalTokens: 1420,
      estimatedCostUsd: 0.0007,
      latencyMs: 910,
      stepsUsed: 2,
      toolCallsUsed: 1,
      output: {
        summary:
          'Detected a $2,538.00 variance between INV-2026-4108 ($15,390.00) and PO-2026-882 ($12,852.00) driven by 2 extra sensor units and an unapproved $650 freight surcharge.',
        findings: [
          'Precision Optical Sensor Array billed for 12 units vs 10 units on PO-2026-882 (+$1,700.00).',
          'Expedited Freight Surcharge ($650.00) is absent from the approved PO.',
          'SOC 2 CC8.1 requires explicit Controller approval for disbursements above $10,000.',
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
      id: sampleRun2Id,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      agentId: monitoringAgent.id,
      agentKey: monitoringAgent.key,
      agentName: monitoringAgent.name,
      triggeredByUserId: principal.userId,
      triggeredByName: 'Elena Vance',
      flowRunId: null,
      goal: 'Correlate active Signal alerts with approval queue latency and recommend triage.',
      status: 'completed',
      provider: 'gemini',
      modelId: monitoringAgent.modelConfig.modelId,
      inputTokens: 860,
      outputTokens: 245,
      totalTokens: 1105,
      estimatedCostUsd: 0.0005,
      latencyMs: 740,
      stepsUsed: 2,
      toolCallsUsed: 1,
      output: {
        summary:
          'Two active threshold alerts share a common root cause: high-value AP invoice variance disputes increased Finance Controller queue dwell time from 92m to 148m.',
        findings: [
          'CRITICAL rule alert on invoice_variance_usd ($2,538 > $1,500) remains unassigned for final sign-off.',
          'Approval wait time breached 120-minute SLA threshold; acknowledged by Marcus Chen.',
        ],
        recommendedActions: [
          {
            toolName: 'create_workspace_task',
            title: 'Assign secondary AP Controller reviewer during month-end close',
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
      id: sampleRun3Id,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      agentId: reportingAgent.id,
      agentKey: reportingAgent.key,
      agentName: reportingAgent.name,
      triggeredByUserId: principal.userId,
      triggeredByName: principal.fullName,
      flowRunId: null,
      goal: 'Compile November SQL-verified MRR, gross margin, and SOC 2 readiness digest.',
      status: 'completed',
      provider: 'gemini',
      modelId: reportingAgent.modelConfig.modelId,
      inputTokens: 1340,
      outputTokens: 390,
      totalTokens: 1730,
      estimatedCostUsd: 0.0009,
      latencyMs: 1020,
      stepsUsed: 3,
      toolCallsUsed: 2,
      output: {
        summary:
          'November MRR reached $456,000 (+7.0% MoM) with 79.3% blended gross margin across 133 active accounts. AP verification pass rate stands at 97.9%.',
        findings: [
          'Enterprise segment grew to $304,000 MRR across 50 accounts (+8.2% MoM).',
          'All 6 Vault knowledge documents are indexed and cited across Verify and Ask Slate.',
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

  const agentToolCalls: AgentToolCallRecord[] = [
    {
      id: crypto.randomUUID(),
      agentRunId: sampleRunId,
      agentId: financeAgent.id,
      toolName: 'inspect_verify_jobs',
      authorizationStatus: 'authorized',
      executionStatus: 'completed',
      arguments: { status: 'needs_human_review', limit: 5 },
      result: { count: 1, topJob: initialVerifyJob.title },
      errorMessage: null,
      durationMs: 42,
      createdAt: nowIso(-88),
    },
    {
      id: crypto.randomUUID(),
      agentRunId: sampleRun2Id,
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
    {
      id: crypto.randomUUID(),
      agentRunId: sampleRun3Id,
      agentId: reportingAgent.id,
      toolName: 'read_workspace_metrics',
      authorizationStatus: 'authorized',
      executionStatus: 'completed',
      arguments: { period: '2026-11' },
      result: { mrrUsd: 456000, grossMarginPct: 79.27, activeAccounts: 133 },
      errorMessage: null,
      durationMs: 51,
      createdAt: nowIso(-150),
    },
  ];

  // --- Slate Flow Seed (Backed by REAL FlowAsyncWorker + InMemoryFlowStorageAdapter) ---
  const flowStorage = new InMemoryFlowStorageAdapter();
  const flagshipTemplate = getFlowTemplateByKey('document_verify_approval_process')!;

  const flowActionRunner: FlowActionRunner = {
    async executeAction({ config, context }): Promise<FlowActionExecutionOutput> {
      const actionKind = config.actionKind;
      const triggerObj =
        context.trigger && typeof context.trigger === 'object'
          ? (context.trigger as Record<string, unknown>)
          : {};

      if (actionKind === 'vault_ingest_check') {
        const title =
          typeof triggerObj.documentTitle === 'string' && triggerObj.documentTitle.trim()
            ? triggerObj.documentTitle.trim()
            : vaultDocuments[0].title;
        return {
          output: {
            documentId: triggerObj.sourceDocumentId ?? invoiceDocId,
            documentTitle: title,
            indexed: true,
            chunkCount: 1,
          },
          contextPatch: {
            document: {
              id: triggerObj.sourceDocumentId ?? invoiceDocId,
              title,
              indexed: true,
            },
          },
        };
      }
      if (actionKind === 'verify_invoice_vs_po') {
        return {
          output: {
            verifyJobId: initialVerifyJobId,
            overallResult: initialOutcome.overallResult,
            requiresHumanReview: initialOutcome.requiresHumanReview,
            openFindings: initialOutcome.findingCounts.openForReview,
            discrepancySummary: '$2,538.00 variance (2 extra units + $650 freight surcharge)',
          },
          contextPatch: {
            verification: {
              jobId: initialVerifyJobId,
              overallResult: initialOutcome.overallResult,
              requiresHumanReview: initialOutcome.requiresHumanReview,
              openFindings: initialOutcome.findingCounts.openForReview,
            },
          },
        };
      }
      if (actionKind === 'run_ai_agent') {
        const targetAgentKey = config.agentKey ?? 'finance_agent';
        return {
          output: {
            agentKey: targetAgentKey,
            status: 'completed',
            summary: `Governed agent "${targetAgentKey}" synthesized verification context and attached policy citations.`,
          },
        };
      }
      if (actionKind === 'process_approved_document' || actionKind === 'execute_authorized_tool') {
        return {
          output: {
            recorded: true,
            disposition: config.disposition ?? 'approved_for_payment',
            approvalVerified: Boolean(context.approval),
            auditTimestamp: nowIso(),
          },
        };
      }
      if (actionKind === 'escalate_rejected_document' || actionKind === 'create_workspace_task') {
        return {
          output: {
            taskCreated: true,
            title: config.taskTitleTemplate ?? 'Follow up on Slate Flow workflow outcome',
            priority: config.taskPriority ?? 'high',
          },
        };
      }
      return { output: { actionKind, executed: true } };
    },
  };

  const flowWorker = new FlowAsyncWorker(flowStorage, flowActionRunner);

  const seededWorkflow = createFlowWorkflowInMemory(flowStorage, {
    organizationId: ORG_PRIMARY_ID,
    workspaceId: WS_OPS_ID,
    name: flagshipTemplate.name,
    description: flagshipTemplate.description,
    category: flagshipTemplate.category,
    templateKey: flagshipTemplate.key,
    graph: flagshipTemplate.graph,
    publish: true,
    publishedBy: principal.userId,
  });

  const signalTriageTemplate = getFlowTemplateByKey('signal_alert_triage_flow');
  if (signalTriageTemplate) {
    createFlowWorkflowInMemory(flowStorage, {
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      name: signalTriageTemplate.name,
      description: signalTriageTemplate.description,
      category: signalTriageTemplate.category,
      templateKey: signalTriageTemplate.key,
      graph: signalTriageTemplate.graph,
      publish: true,
      publishedBy: principal.userId,
    });
  }

  const briefingTemplate = getFlowTemplateByKey('weekly_executive_briefing_flow');
  if (briefingTemplate) {
    createFlowWorkflowInMemory(flowStorage, {
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      name: briefingTemplate.name,
      description: briefingTemplate.description,
      category: briefingTemplate.category,
      templateKey: briefingTemplate.key,
      graph: briefingTemplate.graph,
      publish: false,
      publishedBy: principal.userId,
    });
  }

  const reviewFlowAuth: FlowWorkerAuthContext = {
    organizationId: ORG_PRIMARY_ID,
    workspaceId: WS_OPS_ID,
    userId: principal.userId,
    userName: principal.fullName,
    userRoleKey: 'owner',
    permissions: OWNER_PERMISSIONS,
  };

  // Trigger one live run that pauses at the human approval gate so reviewers immediately see an actionable gate
  void (async () => {
    const enqueued = await flowWorker.enqueueWorkflowRun({
      workflowId: seededWorkflow.workflow.id,
      idempotencyKey: 'review-seed-inv-2026-4108',
      triggerPayload: {
        sourceDocumentId: invoiceDocId,
        targetDocumentId: poDocId,
        documentTitle: vaultDocuments[0].title,
        vendor: 'Apex Industrial Supply LLC',
        amountUsd: 15390,
      },
      auth: reviewFlowAuth,
      autoSchedule: false,
    });
    await flowWorker.drainRun(enqueued.run.id, reviewFlowAuth);
  })();

  // --- Ask Slate Seed ---
  const convId = '00000000-0000-4000-8000-000000005001';
  const conv2Id = '00000000-0000-4000-8000-000000005002';
  const conversations: TableRow<'ai_conversations'>[] = [
    {
      id: convId,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      user_id: principal.userId,
      title: 'Q4 Invoice Variance & SOC 2 Governance Check',
      model_id: DEFAULT_CHAT_MODEL_ID,
      status: 'active',
      last_message_at: nowIso(-58),
      created_at: nowIso(-60),
      updated_at: nowIso(-58),
    },
    {
      id: conv2Id,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      user_id: principal.userId,
      title: 'Executive Revenue Trajectory & Competitive Briefing',
      model_id: DEFAULT_CHAT_MODEL_ID,
      status: 'active',
      last_message_at: nowIso(-185),
      created_at: nowIso(-190),
      updated_at: nowIso(-185),
    },
  ];

  const sampleStructured: StructuredAiResponse = {
    summary:
      'INV-2026-4108 exceeds PO-2026-882 by $2,538.00 and requires Controller sign-off under SOC 2 CC8.1.',
    answer:
      'Based on your indexed Vault documents and active Slate Verify findings:\n\n1. **Quantity Variance**: Invoice INV-2026-4108 bills **12 units** of Precision Optical Sensor Array ($10,200), whereas PO-2026-882 authorized **10 units** ($8,500).\n2. **Unapproved Line Item**: A **$650.00 Expedited Freight Surcharge** appears on the invoice without PO authorization.\n3. **Governance Requirement**: Per SOC 2 Control **CC8.1**, disbursements over $10,000 require explicit human approval before payment processing.',
    confidence: 'high',
    citations: [
      {
        sourceId: invoiceDocId,
        title: vaultDocuments[0].title,
        module: 'vault',
        excerpt: '1. Precision Optical Sensor Array | Qty: 12 | Total: 10200.00; Total: $15,390.00',
        isDemo: true,
      },
      {
        sourceId: soc2DocId,
        title: vaultDocuments[2].title,
        module: 'vault',
        excerpt:
          'Control CC8.1: Financial disbursements exceeding $10,000 require dual verification and explicit human approval gates.',
        isDemo: true,
      },
    ],
    followUpSuggestions: [
      'Draft a vendor dispute notice for the $650 freight surcharge',
      'Show all open approval gates in Slate Flow',
      'Summarize Q4 operational KPIs across workspaces',
    ],
    proposedActions: [],
    dataLimitations: ['Interactive Demo sandbox data — connect Supabase for live workspace queries.'],
  };

  const sampleStructured2: StructuredAiResponse = {
    summary:
      'November MRR reached $456,000 (+7.0% MoM) with 79.3% blended gross margin while AP reconciliation cycle time fell 64%.',
    answer:
      'Synthesized from Slate Pulse SQL KPIs, Slate Vault memos, and Slate Scout briefings:\n\n1. **SQL-Verified Revenue**: Monthly Recurring Revenue climbed from $328,000 in June to **$456,000 in November 2026** across 133 active accounts.\n2. **Margin Efficiency**: Blended Gross Margin reached **79.3%**, beating the 78.0% target.\n3. **Competitive Watch**: Northstar Ops introduced an 8% volume tier above 100 seats, while EU AI Act guidance reinforces our deterministic human approval gates as a key differentiator.',
    confidence: 'high',
    citations: [
      {
        sourceId: boardMemoDocId,
        title: vaultDocuments[3].title,
        module: 'vault',
        excerpt: 'Automated document verification reduced accounts payable reconciliation cycle time by 64%.',
        isDemo: true,
      },
    ],
    followUpSuggestions: [
      'Break down Enterprise vs. Mid-Market MRR growth in Slate Pulse',
      'Review Slate Scout competitor matrix for Q1 planning',
    ],
    proposedActions: [],
    dataLimitations: ['Interactive Demo sandbox data — connect Supabase for live workspace queries.'],
  };

  const messagesByConversation = new Map<string, TableRow<'ai_messages'>[]>();
  const assistantMsgId = crypto.randomUUID();
  const assistantMsg2Id = crypto.randomUUID();
  const sampleExecId = crypto.randomUUID();
  const sampleExec2Id = crypto.randomUUID();

  messagesByConversation.set(convId, [
    {
      id: crypto.randomUUID(),
      conversation_id: convId,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      user_id: principal.userId,
      role: 'user',
      content: 'Why is INV-2026-4108 flagged for human review, and which internal policy applies?',
      attachments_json: [] as Json,
      structured_response_json: null,
      citations_json: [] as Json,
      provider: 'gemini',
      model_id: DEFAULT_CHAT_MODEL_ID,
      token_usage_json: null,
      created_at: nowIso(-60),
    },
    {
      id: assistantMsgId,
      conversation_id: convId,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      user_id: principal.userId,
      role: 'assistant',
      content: sampleStructured.answer,
      attachments_json: [] as Json,
      structured_response_json: sampleStructured as unknown as Json,
      citations_json: sampleStructured.citations as unknown as Json,
      provider: 'gemini',
      model_id: DEFAULT_CHAT_MODEL_ID,
      token_usage_json: {
        inputTokens: 920,
        outputTokens: 164,
        totalTokens: 1084,
        estimatedCostUsd: 0.0012,
      } as Json,
      created_at: nowIso(-59),
    },
  ]);

  messagesByConversation.set(conv2Id, [
    {
      id: crypto.randomUUID(),
      conversation_id: conv2Id,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      user_id: principal.userId,
      role: 'user',
      content: 'Give me an executive summary of our Q4 revenue performance and top competitor shifts.',
      attachments_json: [] as Json,
      structured_response_json: null,
      citations_json: [] as Json,
      provider: 'gemini',
      model_id: DEFAULT_CHAT_MODEL_ID,
      token_usage_json: null,
      created_at: nowIso(-190),
    },
    {
      id: assistantMsg2Id,
      conversation_id: conv2Id,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      user_id: principal.userId,
      role: 'assistant',
      content: sampleStructured2.answer,
      attachments_json: [] as Json,
      structured_response_json: sampleStructured2 as unknown as Json,
      citations_json: sampleStructured2.citations as unknown as Json,
      provider: 'gemini',
      model_id: DEFAULT_CHAT_MODEL_ID,
      token_usage_json: {
        inputTokens: 1180,
        outputTokens: 210,
        totalTokens: 1390,
        estimatedCostUsd: 0.0015,
      } as Json,
      created_at: nowIso(-185),
    },
  ]);

  const aiActions: ActionProposalRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      conversationId: convId,
      messageId: assistantMsgId,
      executionId: sampleExecId,
      proposedByUserId: principal.userId,
      toolName: 'create_workspace_task',
      title: 'Request credit memo from Apex Industrial Supply for $650 freight surcharge',
      summary:
        'Creates a high-priority follow-up task in Finance & Procurement linked to INV-2026-4108.',
      arguments: {
        title: 'Request credit memo from Apex Industrial Supply ($650 freight)',
        module: 'verify',
        priority: 'high',
      },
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
      id: crypto.randomUUID(),
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      conversationId: conv2Id,
      messageId: assistantMsg2Id,
      executionId: sampleExec2Id,
      proposedByUserId: principal.userId,
      toolName: 'create_workspace_task',
      title: 'Share November SQL-Verified Pulse Report with Q4 Board Committee',
      summary: 'Logs a board distribution task with verified MRR and gross margin references.',
      arguments: {
        title: 'Distribute November Pulse Report to Board Committee',
        module: 'pulse',
        priority: 'medium',
      },
      sensitivity: 'standard',
      requiresApproval: true,
      requiredPermission: 'org.read',
      state: 'completed',
      approvedBy: principal.userId,
      approvedAt: nowIso(-180),
      rejectedBy: null,
      rejectedAt: null,
      rejectionReason: null,
      executedBy: principal.userId,
      executedAt: nowIso(-179),
      executionResult: { taskCreated: true, status: 'open' },
      errorMessage: null,
      createdAt: nowIso(-184),
      updatedAt: nowIso(-179),
    },
  ];

  const aiExecutions: AiExecutionRecord[] = [
    {
      id: sampleExecId,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      conversationId: convId,
      messageId: assistantMsgId,
      userId: principal.userId,
      provider: 'gemini',
      modelId: DEFAULT_CHAT_MODEL_ID,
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
      createdAt: nowIso(-59),
      completedAt: nowIso(-59),
    },
    {
      id: sampleExec2Id,
      organizationId: ORG_PRIMARY_ID,
      workspaceId: WS_OPS_ID,
      conversationId: conv2Id,
      messageId: assistantMsg2Id,
      userId: principal.userId,
      provider: 'gemini',
      modelId: DEFAULT_CHAT_MODEL_ID,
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

  // --- Command Center Seed (Clearly Marked as Demo Review Data) ---
  const briefing: TableRow<'command_briefings'> = {
    id: crypto.randomUUID(),
    organization_id: ORG_PRIMARY_ID,
    workspace_id: WS_OPS_ID,
    briefing_date: new Date().toISOString().slice(0, 10),
    headline: 'AP verification flagged 1 high-value variance; 7 governed AI agents operational',
    summary:
      'Invoice INV-2026-4108 from Apex Industrial Supply ($15,390) diverged from PO-2026-882 by $2,538 and is paused at a Slate Flow human approval gate. All Vault knowledge spaces are indexed and SOC 2 compliance posture remains healthy.',
    highlights: [
      'Slate Verify detected 2 extra optical sensor units and an unapproved $650 freight charge on INV-2026-4108.',
      'Slate Flow paused 1 active workflow run at the Finance Controller approval gate.',
      'Slate Scout surfaced 2 supplier pricing shifts relevant to Q1 renewals.',
    ],
    is_demo: true,
    created_by: principal.userId,
    created_at: nowIso(-120),
    updated_at: nowIso(-120),
  };

  const metrics: TableRow<'business_metrics'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      metric_key: 'verified_spend',
      label: 'Verified Monthly Spend',
      value_display: '$1.42M',
      delta_label: '+14.2% vs prior 30d',
      delta_direction: 'up',
      period_label: 'Last 30 days',
      is_demo: true,
      recorded_at: nowIso(-30),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      metric_key: 'auto_reconciliation',
      label: 'Verification Pass Rate',
      value_display: '97.9%',
      delta_label: '+3.1% vs prior 30d',
      delta_direction: 'up',
      period_label: 'Last 30 days',
      is_demo: true,
      recorded_at: nowIso(-30),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      metric_key: 'vault_indexed',
      label: 'Indexed Vault Docs',
      value_display: '6',
      delta_label: '100% indexed',
      delta_direction: 'neutral',
      period_label: 'Current workspace',
      is_demo: true,
      recorded_at: nowIso(-30),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      metric_key: 'open_signals',
      label: 'Open Risk Signals',
      value_display: '2',
      delta_label: '-1 vs last week',
      delta_direction: 'down',
      period_label: 'Active queue',
      is_demo: true,
      recorded_at: nowIso(-30),
    },
  ];

  const approvals: TableRow<'approval_requests'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Approve variance resolution for INV-2026-4108 ($15,390 vs $12,852)',
      module: 'verify',
      requested_by_name: 'Finance Agent',
      summary: 'Finance Agent flagged +2 sensor units and $650 freight surcharge not on PO-2026-882.',
      status: 'pending',
      decided_by: null,
      decided_at: null,
      is_demo: true,
      created_at: nowIso(-85),
      updated_at: nowIso(-85),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Publish Q4 Executive Pulse Briefing to Board Distribution',
      module: 'pulse',
      requested_by_name: 'Reporting Agent',
      summary: 'Reporting Agent compiled Q4 KPI metrics and Vault summary citations.',
      status: 'pending',
      decided_by: null,
      decided_at: null,
      is_demo: true,
      created_at: nowIso(-45),
      updated_at: nowIso(-45),
    },
  ];

  const alerts: TableRow<'priority_alerts'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Invoice INV-2026-4108 exceeds PO tolerance threshold (+19.7%)',
      source_module: 'verify',
      severity: 'high',
      status: 'open',
      summary: 'Deterministic rule check flagged line-item quantity mismatch and unapproved freight line.',
      acknowledged_by: null,
      acknowledged_at: null,
      is_demo: true,
      created_at: nowIso(-90),
      updated_at: nowIso(-90),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Optical sensor component lead time extended by 11 days',
      source_module: 'signal',
      severity: 'medium',
      status: 'open',
      summary: 'Slate Signal detected supplier fulfillment delay impacting Q1 hardware procurement.',
      acknowledged_by: null,
      acknowledged_at: null,
      is_demo: true,
      created_at: nowIso(-210),
      updated_at: nowIso(-210),
    },
  ];

  const workflowsSummary: TableRow<'workspace_workflows'>[] = [
    {
      id: seededWorkflow.workflow.id,
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      name: flagshipTemplate.name,
      trigger_label: 'On Document Upload',
      status: 'active',
      runs_today: 14,
      success_rate: 96,
      last_run_at: nowIso(-15),
      is_demo: true,
      created_at: nowIso(-4000),
      updated_at: nowIso(-15),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      name: 'Daily Executive Pulse Digest',
      trigger_label: 'Scheduled 07:00 UTC',
      status: 'active',
      runs_today: 1,
      success_rate: 100,
      last_run_at: nowIso(-360),
      is_demo: true,
      created_at: nowIso(-8000),
      updated_at: nowIso(-360),
    },
  ];

  const activities: TableRow<'business_activities'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      actor_type: 'agent',
      actor_name: 'Finance Agent',
      module: 'verify',
      action_title: 'Completed governed audit of INV-2026-4108',
      detail: 'Identified $2,538.00 discrepancy and cited SOC 2 CC8.1 approval requirement.',
      status: 'completed',
      is_demo: true,
      created_at: nowIso(-87),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      actor_type: 'agent',
      actor_name: 'Knowledge Agent',
      module: 'vault',
      action_title: 'Indexed 4 workspace documents in Slate Vault',
      detail: 'Generated section-aware chunks and structured summaries across 3 knowledge spaces.',
      status: 'completed',
      is_demo: true,
      created_at: nowIso(-175),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      actor_type: 'workflow',
      actor_name: 'Slate Flow Worker',
      module: 'flow',
      action_title: 'Paused Document Upload → Verify → Approval workflow at approval gate',
      detail: 'Awaiting authorized human sign-off before post-approval ledger recording.',
      status: 'attention',
      is_demo: true,
      created_at: nowIso(-15),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      actor_type: 'user',
      actor_name: principal.fullName,
      module: 'vault',
      action_title: 'Uploaded Vendor Invoice INV-2026-4108',
      detail: 'Stored in Finance & Procurement knowledge space.',
      status: 'completed',
      is_demo: true,
      created_at: nowIso(-180),
    },
  ];

  const recentDocuments: TableRow<'workspace_documents'>[] = vaultDocuments.map((d) => ({
    id: d.id,
    organization_id: ORG_PRIMARY_ID,
    workspace_id: WS_OPS_ID,
    title: d.title,
    file_type: d.fileExtension.toUpperCase(),
    collection_name: vaultSpaces.find((s) => s.id === d.spaceId)?.name ?? 'General',
    status: 'indexed',
    updated_by_name: principal.fullName,
    is_demo: true,
    created_at: d.createdAt,
    updated_at: d.updatedAt,
  }));

  const discoveries: TableRow<'research_discoveries'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Tier-1 Optical Sensor Suppliers Adjusting Q1 Volume Rebates',
      source_domain: 'supplychain-intel.slate-scout.internal',
      category: 'Supplier Pricing',
      confidence: 91,
      summary:
        'Three competing distributors introduced 6–8% tiered volume discounts for orders above 100 units.',
      is_demo: true,
      discovered_at: nowIso(-260),
      created_at: nowIso(-260),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Updated EU AI Act Governance Guidance for Automated Financial Workflows',
      source_domain: 'regulatory-watch.slate-scout.internal',
      category: 'Compliance',
      confidence: 88,
      summary:
        'Emphasizes human-in-the-loop audit trails and deterministic validation for high-value invoice approvals.',
      is_demo: true,
      discovered_at: nowIso(-640),
      created_at: nowIso(-640),
    },
  ];

  const tasks: TableRow<'workspace_tasks'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Review INV-2026-4108 variance findings with Apex account manager',
      module: 'verify',
      priority: 'high',
      status: 'open',
      due_date: new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10),
      assignee_name: principal.fullName,
      created_by: principal.userId,
      is_demo: true,
      created_at: nowIso(-80),
      updated_at: nowIso(-80),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Sign off SOC 2 CC8.1 annual policy attestation',
      module: 'vault',
      priority: 'medium',
      status: 'in_progress',
      due_date: new Date(Date.now() + 86_400_000 * 5).toISOString().slice(0, 10),
      assignee_name: 'Elena Vance',
      created_by: principal.userId,
      is_demo: true,
      created_at: nowIso(-420),
      updated_at: nowIso(-420),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      workspace_id: WS_OPS_ID,
      title: 'Evaluate Northstar Ops 8% enterprise volume discount tier before Q1 renewals',
      module: 'scout',
      priority: 'medium',
      status: 'open',
      due_date: new Date(Date.now() + 86_400_000 * 7).toISOString().slice(0, 10),
      assignee_name: 'Marcus Chen',
      created_by: principal.userId,
      is_demo: true,
      created_at: nowIso(-260),
      updated_at: nowIso(-260),
    },
  ];

  const notifications: TableRow<'user_notifications'>[] = [
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      user_id: principal.userId,
      title: 'Approval Gate Paused: INV-2026-4108',
      body: 'Slate Flow paused the Document Verification workflow pending Controller sign-off.',
      module: 'flow',
      read_at: null,
      is_demo: true,
      created_at: nowIso(-15),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      user_id: principal.userId,
      title: 'Vault Indexing Complete',
      body: 'All 6 enterprise demo documents are indexed and searchable across Vault, Verify, and Ask Slate.',
      module: 'vault',
      read_at: null,
      is_demo: true,
      created_at: nowIso(-175),
    },
    {
      id: crypto.randomUUID(),
      organization_id: ORG_PRIMARY_ID,
      user_id: principal.userId,
      title: 'Clean AP Match Approved: INV-2026-4119',
      body: 'Elena Vance approved Meridian Cloud Hardware invoice ($6,696.00) with zero discrepancies.',
      module: 'verify',
      read_at: nowIso(-410),
      is_demo: true,
      created_at: nowIso(-420),
    },
  ];

  return {
    activeOrganizationId: ORG_PRIMARY_ID,
    activeWorkspaceId: WS_OPS_ID,
    theme: 'light',
    organizations,
    workspaces,
    members,
    workspaceMembers,
    invitations,
    briefing,
    metrics,
    approvals,
    alerts,
    workflowsSummary,
    activities,
    recentDocuments,
    discoveries,
    tasks,
    notifications,
    conversations,
    messagesByConversation,
    aiActions,
    aiExecutions,
    agents,
    agentRuns,
    agentToolCalls,
    vaultSpaces,
    vaultDocuments,
    vaultVersions,
    vaultChunks,
    vaultFullText,
    verifyTemplates,
    verifyJobs: [initialVerifyJob, cleanVerifyJob],
    verifyFindings,
    verifyAuditLogs,
    flowStorage,
    flowWorker,
    bi: createInitialReviewBiSandbox(ORG_PRIMARY_ID, WS_OPS_ID),
    commercial: createInitialReviewCommercialSandbox({
      primaryOrgId: ORG_PRIMARY_ID,
      secondaryOrgId: ORG_SECONDARY_ID,
      primaryWorkspaceId: WS_OPS_ID,
      financeWorkspaceId: WS_FINANCE_ID,
      reviewerUserId: principal.userId,
      reviewerEmail: principal.email,
      reviewerName: principal.fullName,
    }),
  };
}

function getSandbox(principal: VerifiedReviewPrincipal): ReviewSandboxState {
  if (principal.scope === 'demo') {
    const existing = demoSandboxes.get(principal.tokenId);
    if (existing) {
      return existing;
    }
    if (demoSandboxes.size >= MAX_DEMO_SANDBOXES) {
      const oldestKey = demoSandboxes.keys().next().value;
      if (oldestKey) {
        demoSandboxes.delete(oldestKey);
      }
    }
    const fresh = buildReviewSandbox(principal);
    demoSandboxes.set(principal.tokenId, fresh);
    return fresh;
  }
  if (!sandboxState) {
    sandboxState = buildReviewSandbox(principal);
  }
  return sandboxState;
}

export function buildReviewSessionBootstrap(principal: VerifiedReviewPrincipal): SessionBootstrap {
  const state = getSandbox(principal);
  const activeOrganization =
    state.organizations.find((o) => o.id === state.activeOrganizationId) ?? state.organizations[0];
  const orgWorkspaces = state.workspaces.filter((w) => w.organizationId === activeOrganization.id);
  const activeWorkspace =
    orgWorkspaces.find((w) => w.id === state.activeWorkspaceId) ?? orgWorkspaces[0] ?? null;

  const isDemo = principal.scope === 'demo';
  return {
    authenticated: true,
    configured: true,
    googleOAuthEnabled: false,
    needsOnboarding: false,
    user: {
      id: principal.userId,
      email: principal.email,
      fullName: principal.fullName,
      emailVerified: true,
    },
    organizations: state.organizations,
    activeOrganization,
    workspaces: orgWorkspaces,
    activeWorkspace,
    permissions: OWNER_PERMISSIONS,
    theme: state.theme,
    platformAdmin: isDemo
      ? { isPlatformAdmin: false, role: null }
      : resolveReviewPlatformAdmin(principal.email),
    reviewAccess: getReviewAccessStatus(true),
    demoAccessEnabled: isDemoAccessEnabled(),
    isDemoSession: isDemo,
  };
}

function buildCommandCenterSafe(
  state: ReviewSandboxState,
  orgId: string,
  workspaceId: string | null,
): CommandCenterPayload {
  const effectiveOrgId = state.organizations.some((o) => o.id === orgId) ? orgId : ORG_PRIMARY_ID;
  const effectiveWsId = workspaceId ?? state.activeWorkspaceId;
  return {
    organizationId: effectiveOrgId,
    workspaceId: effectiveWsId,
    migrationPending: false,
    allowDevDemoSeed: true,
    hasAnyData: state.metrics.length > 0 || state.recentDocuments.length > 0,
    hasDemoData: true,
    briefing: state.briefing,
    metrics: state.metrics,
    approvals: state.approvals,
    alerts: state.alerts,
    workflows: state.workflowsSummary,
    agentActivities: state.activities.filter((a) => a.actor_type === 'agent'),
    businessActivities: state.activities,
    documents: state.recentDocuments,
    discoveries: state.discoveries,
    tasks: state.tasks,
    notifications: state.notifications,
  };
}

function buildOverviewSafe(
  state: ReviewSandboxState,
  orgId: string,
): OrganizationOverviewPayload {
  const org = state.organizations.find((o) => o.id === orgId) ?? state.organizations[0];
  return {
    organization: org,
    permissions: OWNER_PERMISSIONS,
    workspaces: state.workspaces.filter((w) => w.organizationId === org.id),
    members: state.members,
    workspaceMembers: state.workspaceMembers,
    invitations: state.invitations,
  };
}

// ============================================================================
// Route Registration
// ============================================================================

const reviewCredentialsSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').max(200),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
});

export function registerReviewModeRoutes(app: Express): void {
  // 1. One-Time First-Run Claim Route (locks immediately after first claim or env config)
  app.post('/api/review/claim', (req: Request, res: Response) => {
    if (!isReviewModeAvailable()) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Screen review mode is disabled when Supabase is configured.' },
      });
      return;
    }

    if (!checkReviewAuthRateLimit(req)) {
      res.status(429).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many authentication attempts. Wait a few minutes before trying again.',
        },
      });
      return;
    }

    if (getEnvReviewPassword()) {
      res.status(409).json({
        error: {
          code: 'ALREADY_CONFIGURED',
          message: 'Review credentials are already configured via environment secrets. Use Sign in instead.',
        },
      });
      return;
    }

    if (claimedCredential) {
      res.status(409).json({
        error: {
          code: 'ALREADY_CLAIMED',
          message: 'Screen review access has already been claimed on this server. Sign in with your claimed credentials.',
        },
      });
      return;
    }

    const parsed = reviewCredentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((i) => i.message).join(' '),
        },
      });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const fullName = deriveNameFromEmail(email);
    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = hashPasswordScrypt(parsed.data.password, saltHex);

    claimedCredential = {
      email,
      fullName,
      saltHex,
      hashHex,
      claimedAt: nowIso(),
    };

    const principal: VerifiedReviewPrincipal = {
      userId: REVIEW_USER_ID,
      email,
      fullName,
      tokenId: crypto.randomUUID(),
    };
    const issued = signReviewToken(principal);
    const session = buildReviewSessionBootstrap(principal);
    setSandboxSessionCookie(req, res, issued.token, issued.ttlSeconds);

    res.status(201).json({
      token: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
      session,
    });
  });

  // 2. Review Credentials Sign-In Route (Server-side constant-time verification)
  app.post('/api/review/login', (req: Request, res: Response) => {
    if (!isReviewModeAvailable()) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Screen review mode is disabled when Supabase is configured.' },
      });
      return;
    }

    if (!checkReviewAuthRateLimit(req)) {
      res.status(429).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many authentication attempts. Wait a few minutes before trying again.',
        },
      });
      return;
    }

    const parsed = reviewCredentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues.map((i) => i.message).join(' '),
        },
      });
      return;
    }

    const inputEmail = parsed.data.email.toLowerCase();
    const envPassword = getEnvReviewPassword();
    const envEmail = getEnvReviewEmail();

    let verifiedEmail: string | null = null;
    let verifiedName = deriveNameFromEmail(inputEmail);

    if (envPassword) {
      // Configured process.env password ALWAYS overrides any claimed fallback hash
      const passwordMatches = timingSafeStringEqual(parsed.data.password, envPassword);
      const emailMatches = envEmail ? timingSafeStringEqual(inputEmail, envEmail) : true;
      if (passwordMatches && emailMatches) {
        verifiedEmail = envEmail ?? inputEmail;
        verifiedName = deriveNameFromEmail(verifiedEmail);
      }
    } else if (claimedCredential) {
      const emailMatches = timingSafeStringEqual(inputEmail, claimedCredential.email);
      const derivedHex = hashPasswordScrypt(parsed.data.password, claimedCredential.saltHex);
      const passwordMatches = timingSafeStringEqual(derivedHex, claimedCredential.hashHex);
      if (emailMatches && passwordMatches) {
        verifiedEmail = claimedCredential.email;
        verifiedName = claimedCredential.fullName;
      }
    } else {
      res.status(401).json({
        error: {
          code: 'REVIEW_NOT_CLAIMED',
          message: 'Set up your screen review password first to enable access.',
        },
      });
      return;
    }

    if (!verifiedEmail) {
      res.status(401).json({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Invalid review email or password.',
        },
      });
      return;
    }

    const principal: VerifiedReviewPrincipal = {
      userId: REVIEW_USER_ID,
      email: verifiedEmail,
      fullName: verifiedName,
      tokenId: crypto.randomUUID(),
    };
    const issued = signReviewToken(principal);
    const session = buildReviewSessionBootstrap(principal);
    setSandboxSessionCookie(req, res, issued.token, issued.ttlSeconds);
    res.status(200).json({
      token: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
      session,
    });
  });

  // 2b. Review Mode Payment Webhook Endpoint (authenticates via HMAC-SHA256 signature, not Bearer token)
  app.post('/api/billing/webhooks/:provider', (req: Request, res: Response, next: NextFunction) => {
    if (!isReviewModeAvailable()) {
      next();
      return;
    }
    const defaultPrincipal: VerifiedReviewPrincipal = {
      userId: REVIEW_USER_ID,
      email: claimedCredential?.email ?? getEnvReviewEmail() ?? 'reviewer@slate.local',
      fullName: claimedCredential?.fullName ?? 'Slate Reviewer',
      tokenId: 'webhook-system',
    };
    const state = getSandbox(defaultPrincipal);
    handleReviewPaymentWebhook({
      req,
      res,
      provider: String(req.params.provider ?? ''),
      commercial: state.commercial,
      onPlanChanged: (orgId, planKey) => {
        const target = state.organizations.find((o) => o.id === orgId);
        if (target) target.planTier = planKey;
      },
    });
  });

  // 2c. Isolated Interactive Demo Sign-In Route (validates name/email, stores lead in Supabase demo_leads, launches synthetic sandbox)
  const demoLoginSchema = z.object({
    fullName: z
      .string()
      .trim()
      .min(2, 'Enter your full name (at least 2 characters).')
      .max(120, 'Name must be 120 characters or fewer.'),
    email: z
      .string()
      .trim()
      .email('Enter a valid email address.')
      .max(200, 'Email address is too long.')
      .transform((value) => value.toLowerCase()),
    source: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .default('interactive_demo'),
    acceptedSampleDataNotice: z
      .boolean()
      .optional()
      .refine(
        (val) => val !== false,
        'Please confirm that this interactive demo displays sample data only before entering.',
      ),
  });

  async function persistDemoLeadToSupabase(params: {
    fullName: string;
    email: string;
    source: string;
    userAgent: string | null;
  }): Promise<{ stored: boolean; target: 'demo_leads' | 'platform_admin_audit_logs' | null }> {
    const config = getSupabaseConfigStatus();
    if (!config.publicReady) {
      return { stored: false, target: null };
    }

    const row = {
      full_name: params.fullName,
      email: params.email,
      source: params.source,
      user_agent: params.userAgent,
    };

    try {
      if (config.adminReady) {
        const admin = createAdminSupabaseClient();
        const { error } = await admin.from('demo_leads').insert(row);
        if (!error) {
          return { stored: true, target: 'demo_leads' };
        }

        // If the dedicated demo_leads migration has not been executed in Supabase yet,
        // fall back cleanly to the existing RLS-protected platform_admin_audit_logs table
        // so the visitor's name & email are still stored in Supabase with zero errors.
        if (isMigrationPendingError(error)) {
          const untypedAdmin = admin as unknown as SupabaseClient;
          const { error: fallbackError } = await untypedAdmin
            .from('platform_admin_audit_logs')
            .insert({
              admin_user_id: null,
              admin_email: params.email,
              action: 'demo.visitor_entered',
              target_type: 'demo_lead',
              target_id: params.email,
              summary: `Interactive demo visitor: ${params.fullName} (${params.email})`,
              metadata_json: {
                full_name: params.fullName,
                email: params.email,
                source: params.source,
                user_agent: params.userAgent,
              },
            });
          if (!fallbackError) {
            return { stored: true, target: 'platform_admin_audit_logs' };
          }
          return { stored: false, target: null };
        }

        return { stored: false, target: null };
      }

      const publicEnv = getPublicSupabaseEnv();
      const anonClient = createClient<Database>(publicEnv.url, publicEnv.publishableKey, {
        auth: {
          autoRefreshToken: false,
          persistSession: false,
          detectSessionInUrl: false,
        },
      });
      const { error } = await anonClient.from('demo_leads').insert(row);
      if (!error) {
        return { stored: true, target: 'demo_leads' };
      }
      return { stored: false, target: null };
    } catch {
      return { stored: false, target: null };
    }
  }

  app.post('/api/demo/login', async (req: Request, res: Response) => {
    if (!isDemoAccessEnabled()) {
      res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Interactive demo access is disabled on this server.' },
      });
      return;
    }

    if (!checkReviewAuthRateLimit(req)) {
      res.status(429).json({
        error: {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many demo session requests. Wait a few minutes before trying again.',
        },
      });
      return;
    }

    const parsed = demoLoginSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message ?? 'Enter your full name and a valid email address.',
        },
      });
      return;
    }

    const rawUserAgent = req.headers['user-agent'];
    const userAgent =
      typeof rawUserAgent === 'string' && rawUserAgent.trim().length > 0
        ? rawUserAgent.trim().slice(0, 512)
        : null;

    const leadResult = await persistDemoLeadToSupabase({
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      source: parsed.data.source,
      userAgent,
    });

    const principal: VerifiedReviewPrincipal = {
      userId: REVIEW_USER_ID,
      email: parsed.data.email,
      fullName: parsed.data.fullName,
      tokenId: crypto.randomUUID(),
      scope: 'demo',
    };
    const issued = signReviewToken(principal);
    const session = buildReviewSessionBootstrap(principal);
    setSandboxSessionCookie(req, res, issued.token, issued.ttlSeconds);
    res.status(200).json({
      token: issued.token,
      expiresAt: issued.expiresAt,
      ttlSeconds: issued.ttlSeconds,
      session,
      leadSaved: leadResult.stored,
    });
  });

  // 3. Authenticated Screen Review & Isolated Demo Sandbox Interceptor
  app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
    if (
      req.path === '/health' ||
      req.path === '/auth/session' ||
      req.path === '/demo/login' ||
      req.path === '/review/claim' ||
      req.path === '/review/login' ||
      req.path.startsWith('/billing/webhooks/')
    ) {
      next();
      return;
    }

    const principal = verifyReviewBearerToken(req);
    if (!principal) {
      // Fail closed: pass through to Supabase routes which enforce real auth or return 503/401
      next();
      return;
    }

    const state = getSandbox(principal);
    const method = req.method.toUpperCase();
    const path = req.path;

    try {
      // --- Auth Logout ---
      if (method === 'POST' && path === '/auth/logout') {
        revokedTokenIds.add(principal.tokenId);
        if (principal.scope === 'demo') {
          demoSandboxes.delete(principal.tokenId);
        }
        clearSandboxSessionCookie(req, res);
        res.status(200).json({ ok: true });
        return;
      }

      // --- Theme Preference ---
      if (method === 'PATCH' && path === '/preferences/theme') {
        const theme = (req.body as { theme?: ThemePreference })?.theme;
        if (theme === 'light' || theme === 'dark' || theme === 'system') {
          state.theme = theme;
        }
        res.status(200).json({ theme: state.theme });
        return;
      }

      // --- Organization / Workspace Switch ---
      if (method === 'POST' && path === '/organizations/switch') {
        const body = req.body as { organizationId?: string; workspaceId?: string | null };
        if (body.organizationId && state.organizations.some((o) => o.id === body.organizationId)) {
          state.activeOrganizationId = body.organizationId;
          const orgWs = state.workspaces.filter((w) => w.organizationId === body.organizationId);
          state.activeWorkspaceId =
            (body.workspaceId && orgWs.some((w) => w.id === body.workspaceId)
              ? body.workspaceId
              : orgWs[0]?.id) ?? state.activeWorkspaceId;
        } else if (body.workspaceId && state.workspaces.some((w) => w.id === body.workspaceId)) {
          state.activeWorkspaceId = body.workspaceId;
        }
        res.status(200).json(buildReviewSessionBootstrap(principal));
        return;
      }

      // --- Organization Overview ---
      const orgOverviewMatch = path.match(/^\/organizations\/([^/]+)\/overview$/);
      if (method === 'GET' && orgOverviewMatch) {
        res.status(200).json(buildOverviewSafe(state, orgOverviewMatch[1]));
        return;
      }

      // --- Create Workspace ---
      const createWsMatch = path.match(/^\/organizations\/([^/]+)\/workspaces$/);
      if (method === 'POST' && createWsMatch) {
        const body = req.body as { name?: string; description?: string | null };
        const name = (body.name ?? '').trim();
        if (name.length >= 2) {
          state.workspaces.push({
            id: crypto.randomUUID(),
            organizationId: createWsMatch[1],
            name,
            slug:
              name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '') || 'workspace',
            description: body.description ?? null,
            isDefault: false,
          });
        }
        res.status(201).json({ overview: buildOverviewSafe(state, createWsMatch[1]) });
        return;
      }

      // --- Rename Workspace ---
      const renameWsMatch = path.match(/^\/workspaces\/([^/]+)$/);
      if (method === 'PATCH' && renameWsMatch) {
        const body = req.body as { name?: string; description?: string | null };
        const ws = state.workspaces.find((w) => w.id === renameWsMatch[1]);
        if (ws && body.name?.trim()) {
          ws.name = body.name.trim();
          ws.description = body.description ?? ws.description;
        }
        res
          .status(200)
          .json({ overview: buildOverviewSafe(state, ws?.organizationId ?? state.activeOrganizationId) });
        return;
      }

      // --- Manage Workspace Members (Demo Sandbox) ---
      const wsMembersMatch = path.match(/^\/workspaces\/([^/]+)\/members$/);
      if (method === 'POST' && wsMembersMatch) {
        const ws = state.workspaces.find((w) => w.id === wsMembersMatch[1]);
        const body = req.body as { userId?: string; roleKey?: string };
        const roleKey =
          body.roleKey && ['admin', 'analyst', 'member', 'viewer'].includes(body.roleKey)
            ? body.roleKey
            : 'member';
        const orgMember = state.members.find((m) => m.userId === body.userId);
        if (ws && orgMember) {
          const existing = state.workspaceMembers.find(
            (wm) => wm.workspaceId === ws.id && wm.userId === orgMember.userId,
          );
          if (existing) {
            existing.roleKey = roleKey;
            existing.roleName = DEMO_ROLE_NAMES[roleKey] ?? 'Member';
          } else {
            state.workspaceMembers.push({
              id: crypto.randomUUID(),
              workspaceId: ws.id,
              userId: orgMember.userId,
              email: orgMember.email,
              fullName: orgMember.fullName,
              roleKey,
              roleName: DEMO_ROLE_NAMES[roleKey] ?? 'Member',
            });
          }
        }
        res
          .status(200)
          .json(buildOverviewSafe(state, ws?.organizationId ?? state.activeOrganizationId));
        return;
      }

      const wsMemberDeleteMatch = path.match(/^\/workspaces\/([^/]+)\/members\/([^/]+)$/);
      if (method === 'DELETE' && wsMemberDeleteMatch) {
        const ws = state.workspaces.find((w) => w.id === wsMemberDeleteMatch[1]);
        state.workspaceMembers = state.workspaceMembers.filter(
          (wm) => !(wm.workspaceId === wsMemberDeleteMatch[1] && wm.userId === wsMemberDeleteMatch[2]),
        );
        res
          .status(200)
          .json(buildOverviewSafe(state, ws?.organizationId ?? state.activeOrganizationId));
        return;
      }

      // --- Organization Members Role Update & Removal (Demo Sandbox) ---
      const orgMemberMatch = path.match(/^\/organizations\/([^/]+)\/members\/([^/]+)$/);
      if (orgMemberMatch && method === 'PATCH') {
        const targetUserId = orgMemberMatch[2];
        const body = req.body as { roleKey?: string };
        const roleKey =
          body.roleKey && ['owner', 'admin', 'analyst', 'member', 'viewer'].includes(body.roleKey)
            ? body.roleKey
            : null;
        if (!roleKey || targetUserId === principal.userId) {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Cannot change your own role or assign an invalid role.',
            },
          });
          return;
        }
        const member = state.members.find((m) => m.userId === targetUserId);
        if (member) {
          member.roleKey = roleKey;
          member.roleName = DEMO_ROLE_NAMES[roleKey] ?? 'Member';
        }
        res.status(200).json(buildOverviewSafe(state, orgMemberMatch[1]));
        return;
      }

      if (orgMemberMatch && method === 'DELETE') {
        const targetUserId = orgMemberMatch[2];
        if (targetUserId === principal.userId) {
          res.status(400).json({
            error: { code: 'VALIDATION_ERROR', message: 'You cannot remove yourself from the organization.' },
          });
          return;
        }
        state.members = state.members.filter((m) => m.userId !== targetUserId);
        state.workspaceMembers = state.workspaceMembers.filter((wm) => wm.userId !== targetUserId);
        res.status(200).json(buildOverviewSafe(state, orgMemberMatch[1]));
        return;
      }

      // --- Organization Invitations Create & Revoke (Demo Sandbox) ---
      const orgInviteMatch = path.match(/^\/organizations\/([^/]+)\/invitations$/);
      if (orgInviteMatch && method === 'POST') {
        const body = req.body as { email?: string; roleKey?: string; workspaceId?: string | null };
        const email = (body.email ?? '').trim().toLowerCase();
        const roleKey =
          body.roleKey && ['admin', 'analyst', 'member', 'viewer'].includes(body.roleKey)
            ? body.roleKey
            : 'member';
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          res.status(400).json({
            error: { code: 'VALIDATION_ERROR', message: 'Enter a valid email address to invite.' },
          });
          return;
        }
        const now = nowIso();
        const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
        const invId = crypto.randomUUID();
        state.invitations.unshift({
          id: invId,
          organizationId: orgInviteMatch[1],
          workspaceId: body.workspaceId ?? null,
          email,
          roleKey,
          roleName: DEMO_ROLE_NAMES[roleKey] ?? 'Member',
          status: 'pending',
          expiresAt,
          createdAt: now,
        });
        const proto = isHttpsReq(req) ? 'https' : 'http';
        const host = req.get('host') || 'one.slateai.dev';
        const demoToken = `demo_${crypto.randomBytes(12).toString('hex')}`;
        res.status(201).json({
          invitation: {
            id: invId,
            organization_id: orgInviteMatch[1],
            workspace_id: body.workspaceId ?? null,
            email,
            role_key: roleKey,
            status: 'pending',
            expires_at: expiresAt,
          },
          inviteUrl: `${proto}://${host}/invite/${demoToken}`,
          overview: buildOverviewSafe(state, orgInviteMatch[1]),
        });
        return;
      }

      const revokeInviteMatch = path.match(/^\/invitations\/([^/]+)$/);
      if (revokeInviteMatch && method === 'DELETE') {
        state.invitations = state.invitations.filter((inv) => inv.id !== revokeInviteMatch[1]);
        res.status(200).json(buildOverviewSafe(state, state.activeOrganizationId));
        return;
      }

      const previewInviteMatch = path.match(/^\/invitations\/preview\/([^/]+)$/);
      if (previewInviteMatch && method === 'GET') {
        const activeOrg =
          state.organizations.find((o) => o.id === state.activeOrganizationId) ??
          state.organizations[0];
        res.status(200).json({
          preview: {
            organization_name: activeOrg.name,
            workspace_name: state.workspaces[0]?.name ?? null,
            role_name: 'Member',
            role_key: 'member',
            invited_email_masked: 'demo***@slateai.demo',
            status: 'pending',
            expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          },
        });
        return;
      }

      if (method === 'POST' && path === '/invitations/accept') {
        res.status(200).json({
          accepted: {
            organization_id: state.activeOrganizationId,
            workspace_id: state.activeWorkspaceId,
          },
          session: buildReviewSessionBootstrap(principal),
        });
        return;
      }

      // --- Command Center ---
      const ccMatch = path.match(/^\/organizations\/([^/]+)\/command-center$/);
      if (method === 'GET' && ccMatch) {
        const wsId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : null;
        res.status(200).json(buildCommandCenterSafe(state, ccMatch[1], wsId));
        return;
      }

      // --- Global Search ---
      const searchMatch = path.match(/^\/organizations\/([^/]+)\/search$/);
      if (method === 'GET' && searchMatch) {
        const q = (typeof req.query.q === 'string' ? req.query.q : '').trim().toLowerCase();
        const results: GlobalSearchResultItem[] = [];
        if (q) {
          for (const doc of state.vaultDocuments) {
            if (
              doc.title.toLowerCase().includes(q) ||
              (doc.summaryText ?? '').toLowerCase().includes(q)
            ) {
              results.push({
                id: doc.id,
                type: 'document',
                title: doc.title,
                subtitle: doc.summaryText ?? doc.fileName,
                targetPath: '/command-center/vault',
                isDemo: true,
              });
            }
          }
          for (const alert of state.alerts) {
            if (
              alert.title.toLowerCase().includes(q) ||
              alert.summary.toLowerCase().includes(q)
            ) {
              results.push({
                id: alert.id,
                type: 'alert',
                title: alert.title,
                subtitle: alert.summary,
                targetPath: '/command-center/signal',
                isDemo: true,
              });
            }
          }
          for (const disc of state.discoveries) {
            if (
              disc.title.toLowerCase().includes(q) ||
              disc.summary.toLowerCase().includes(q)
            ) {
              results.push({
                id: disc.id,
                type: 'discovery',
                title: disc.title,
                subtitle: `${disc.category} · ${disc.source_domain}`,
                targetPath: '/command-center/scout',
                isDemo: true,
              });
            }
          }
          for (const task of state.tasks) {
            if (task.title.toLowerCase().includes(q)) {
              results.push({
                id: task.id,
                type: 'task',
                title: task.title,
                subtitle: `${task.priority} priority • ${task.status}`,
                targetPath: '/command-center/tasks',
                isDemo: true,
              });
            }
          }
        }
        res.status(200).json({ results: results.slice(0, 12) });
        return;
      }

      // --- Command Center Approval Decision ---
      const ccApprovalMatch = path.match(/^\/organizations\/([^/]+)\/approvals\/([^/]+)\/decide$/);
      if (method === 'POST' && ccApprovalMatch) {
        const decision = (req.body as { decision?: 'approved' | 'rejected' })?.decision ?? 'approved';
        const approval = state.approvals.find((a) => a.id === ccApprovalMatch[2]);
        if (approval) {
          approval.status = decision;
          approval.decided_by = principal.userId;
          approval.decided_at = nowIso();
          approval.updated_at = nowIso();
        }
        res.status(200).json({ approval: approval ?? state.approvals[0] });
        return;
      }

      // --- Command Center Alert Status ---
      const ccAlertMatch = path.match(/^\/organizations\/([^/]+)\/alerts\/([^/]+)\/status$/);
      if (method === 'POST' && ccAlertMatch) {
        const status =
          (req.body as { status?: 'acknowledged' | 'resolved' })?.status ?? 'acknowledged';
        const alert = state.alerts.find((a) => a.id === ccAlertMatch[2]);
        if (alert) {
          alert.status = status;
          alert.acknowledged_by = principal.userId;
          alert.acknowledged_at = nowIso();
          alert.updated_at = nowIso();
        }
        res.status(200).json({ alert: alert ?? state.alerts[0] });
        return;
      }

      // --- Tasks Create & Update ---
      const createTaskMatch = path.match(/^\/organizations\/([^/]+)\/tasks$/);
      if (method === 'POST' && createTaskMatch) {
        const body = req.body as {
          workspaceId?: string;
          title?: string;
          module?: string;
          priority?: 'high' | 'medium' | 'low';
          dueDate?: string | null;
        };
        const now = nowIso();
        const task: TableRow<'workspace_tasks'> = {
          id: crypto.randomUUID(),
          organization_id: createTaskMatch[1],
          workspace_id: body.workspaceId ?? state.activeWorkspaceId,
          title: (body.title ?? 'New Task').trim(),
          module: body.module ?? 'core',
          priority: body.priority ?? 'medium',
          status: 'open',
          due_date: body.dueDate ?? null,
          assignee_name: principal.fullName,
          created_by: principal.userId,
          is_demo: true,
          created_at: now,
          updated_at: now,
        };
        state.tasks.unshift(task);
        res.status(201).json({ task });
        return;
      }

      const updateTaskMatch = path.match(/^\/organizations\/([^/]+)\/tasks\/([^/]+)$/);
      if (method === 'PATCH' && updateTaskMatch) {
        const status = (req.body as { status?: 'open' | 'in_progress' | 'completed' })?.status;
        const task = state.tasks.find((t) => t.id === updateTaskMatch[2]);
        if (task && status) {
          task.status = status;
          task.updated_at = nowIso();
        }
        res.status(200).json({ task: task ?? state.tasks[0] });
        return;
      }

      // --- Mark Notification Read ---
      const notifMatch = path.match(/^\/notifications\/([^/]+)\/read$/);
      if (method === 'PATCH' && notifMatch) {
        const notif = state.notifications.find((n) => n.id === notifMatch[1]) ?? null;
        if (notif) notif.read_at = nowIso();
        res.status(200).json({ notification: notif });
        return;
      }

      // --- Demo Data Seed / Clear ---
      const demoDataMatch = path.match(/^\/organizations\/([^/]+)\/demo-data$/);
      if (demoDataMatch && (method === 'POST' || method === 'DELETE')) {
        if (method === 'POST') {
          const fresh = buildReviewSandbox(principal);
          if (principal.scope === 'demo') {
            demoSandboxes.set(principal.tokenId, fresh);
          } else {
            sandboxState = fresh;
          }
        }
        res
          .status(200)
          .json(buildCommandCenterSafe(getSandbox(principal), demoDataMatch[1], state.activeWorkspaceId));
        return;
      }

      // ======================================================================
      // Ask Slate (/api/ai/*)
      // ======================================================================
      if (method === 'GET' && path === '/ai/status') {
        const activeOrg =
          state.organizations.find((o) => o.id === state.activeOrganizationId) ??
          state.organizations[0];
        const activeWs =
          state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? state.workspaces[0];

        res.status(200).json({
          providers: [
            {
              provider: 'gemini',
              displayName: 'Google Gemini (Screen Review Mode)',
              configured: true,
              supportsStreaming: true,
              supportsStructuredOutput: true,
              supportsMultimodal: true,
            },
          ],
          models: defaultModelRegistry.list({ capability: 'chat' }),
          defaultModelId: DEFAULT_CHAT_MODEL_ID,
          migrationPending: false,
          capabilities: {
            organizationId: activeOrg.id,
            organizationName: activeOrg.name,
            workspaceId: activeWs.id,
            workspaceName: activeWs.name,
            userRoleKey: 'owner',
            userRoleName: 'Owner',
            permissions: OWNER_PERMISSIONS,
            migrationPending: false,
            hasDemoData: true,
            recordCounts: {
              briefings: state.briefing ? 1 : 0,
              metrics: state.metrics.length,
              documents: state.vaultDocuments.length,
              discoveries: state.discoveries.length,
              alerts: state.alerts.length,
              workflows: state.workflowsSummary.length,
              approvals: state.approvals.length,
              tasks: state.tasks.length,
            },
            configuredIntegrations: ['Slate Vault', 'Slate Verify', 'Slate Flow', 'Slate AI Agents'],
            unconfiguredIntegrations: ['Supabase Live Database (Preview Review Mode)'],
          },
          suggestions: [
            'Summarize the discrepancy between INV-2026-4108 and PO-2026-882',
            'Which SOC 2 controls apply to disbursements over $10,000?',
            'List all pending human approval gates across Slate Flow and Verify',
          ],
          usageToday: {
            requestsToday: state.aiExecutions.length,
            tokensToday: state.aiExecutions.reduce((sum, e) => sum + e.totalTokens, 0),
            estimatedCostUsdToday: Number(
              state.aiExecutions.reduce((sum, e) => sum + e.estimatedCostUsd, 0).toFixed(4),
            ),
          },
          rateLimit: {
            userRemainingPerMinute: 28,
            orgRemainingPerMinute: 118,
            userLimitPerMinute: 30,
            orgLimitPerMinute: 120,
            orgDailyTokenLimit: 500_000,
          },
          authorizedTools: defaultToolRegistry.listAuthorizedSummaries(OWNER_PERMISSIONS),
        });
        return;
      }

      if (method === 'GET' && path === '/ai/conversations') {
        res.status(200).json({ migrationPending: false, conversations: state.conversations });
        return;
      }

      if (method === 'POST' && path === '/ai/conversations') {
        const body = req.body as { title?: string; modelId?: string };
        const now = nowIso();
        const conv: TableRow<'ai_conversations'> = {
          id: crypto.randomUUID(),
          organization_id: state.activeOrganizationId,
          workspace_id: state.activeWorkspaceId,
          user_id: principal.userId,
          title: body.title?.trim() || 'New Ask Slate Session',
          model_id: body.modelId || DEFAULT_CHAT_MODEL_ID,
          status: 'active',
          last_message_at: now,
          created_at: now,
          updated_at: now,
        };
        state.conversations.unshift(conv);
        state.messagesByConversation.set(conv.id, []);
        res.status(201).json({ conversation: conv });
        return;
      }

      const convDetailMatch = path.match(/^\/ai\/conversations\/([^/]+)$/);
      if (convDetailMatch) {
        const convId = convDetailMatch[1];
        if (method === 'GET') {
          const conversation =
            state.conversations.find((c) => c.id === convId) ?? state.conversations[0];
          res.status(200).json({
            conversation,
            messages: state.messagesByConversation.get(conversation.id) ?? [],
            actions: state.aiActions.filter((a) => a.conversationId === conversation.id),
          });
          return;
        }
        if (method === 'DELETE') {
          state.conversations = state.conversations.filter((c) => c.id !== convId);
          state.messagesByConversation.delete(convId);
          res.status(200).json({ ok: true });
          return;
        }
      }

      const convMessagesMatch = path.match(/^\/ai\/conversations\/([^/]+)\/messages$/);
      if (method === 'POST' && convMessagesMatch) {
        const convId = convMessagesMatch[1];
        const body = req.body as { content?: string; modelId?: string };
        const prompt = (body.content ?? '').trim();
        const modelId = body.modelId || DEFAULT_CHAT_MODEL_ID;
        const inputTokens = estimateTokenCount(prompt);

        const userMessage: TableRow<'ai_messages'> = {
          id: crypto.randomUUID(),
          conversation_id: convId,
          organization_id: state.activeOrganizationId,
          workspace_id: state.activeWorkspaceId,
          user_id: principal.userId,
          role: 'user',
          content: prompt,
          attachments_json: [] as Json,
          structured_response_json: null,
          citations_json: [] as Json,
          provider: 'gemini',
          model_id: modelId,
          token_usage_json: null,
          created_at: nowIso(),
        };

        const structured: StructuredAiResponse = {
          summary: `Grounded review synthesis for "${prompt.slice(0, 90)}"`,
          answer: `In Screen Review Mode, Ask Slate synthesized your query against **${state.vaultDocuments.length} indexed Vault documents**, **${state.verifyJobs.length} Slate Verify job(s)**, and **${state.agents.length} governed AI agents**.\n\n- **Top Variance**: INV-2026-4108 ($15,390) vs. PO-2026-882 ($12,852) — $2,538.00 discrepancy awaiting human approval.\n- **Active Policy**: SOC 2 CC8.1 mandates explicit human sign-off for disbursements above $10,000.\n- **Next Step**: Review the pending approval gate in **Slate Flow** or inspect findings in **Slate Verify**.`,
          confidence: 'high',
          citations: [
            {
              sourceId: state.vaultDocuments[0].id,
              title: state.vaultDocuments[0].title,
              module: 'vault',
              excerpt: state.vaultDocuments[0].summaryText ?? '',
              isDemo: true,
            },
          ],
          followUpSuggestions: [
            'Approve the pending Slate Flow gate',
            'Compare INV-2026-4108 against PO-2026-882',
          ],
          proposedActions: [],
          dataLimitations: ['Screen Review sandbox mode.'],
        };

        const outputTokens = estimateTokenCount(structured.answer);
        const totalTokens = inputTokens + outputTokens;
        const estimatedCostUsd = defaultModelRegistry.estimateCostUsd(
          modelId,
          inputTokens,
          outputTokens,
        );

        const assistantMessage: TableRow<'ai_messages'> = {
          id: crypto.randomUUID(),
          conversation_id: convId,
          organization_id: state.activeOrganizationId,
          workspace_id: state.activeWorkspaceId,
          user_id: principal.userId,
          role: 'assistant',
          content: structured.answer,
          attachments_json: [] as Json,
          structured_response_json: structured as unknown as Json,
          citations_json: structured.citations as unknown as Json,
          provider: 'gemini',
          model_id: modelId,
          token_usage_json: {
            inputTokens,
            outputTokens,
            totalTokens,
            estimatedCostUsd,
          } as Json,
          created_at: nowIso(),
        };

        const list = state.messagesByConversation.get(convId) ?? [];
        list.push(userMessage, assistantMessage);
        state.messagesByConversation.set(convId, list);

        const execution: AiExecutionRecord = {
          id: crypto.randomUUID(),
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          conversationId: convId,
          messageId: assistantMessage.id,
          userId: principal.userId,
          provider: 'gemini',
          modelId,
          promptTemplateId: 'ask_slate_grounded_v1',
          status: 'completed',
          latencyMs: 420,
          inputTokens,
          outputTokens,
          totalTokens,
          estimatedCostUsd,
          safetyFlags: [],
          errorCode: null,
          errorMessage: null,
          createdAt: nowIso(),
          completedAt: nowIso(),
        };
        state.aiExecutions.unshift(execution);

        res.status(200).json({
          userMessage,
          assistantMessage,
          structured,
          actions: [],
          execution,
          usage: {
            inputTokens,
            outputTokens,
            totalTokens,
            estimatedCostUsd,
          },
        });
        return;
      }

      if (method === 'GET' && path === '/ai/actions') {
        res.status(200).json({ migrationPending: false, actions: state.aiActions });
        return;
      }

      const aiActionTransMatch = path.match(/^\/ai\/actions\/([^/]+)\/transition$/);
      if (method === 'POST' && aiActionTransMatch) {
        const body = req.body as { command?: string; rejectionReason?: string };
        const action = state.aiActions.find((a) => a.id === aiActionTransMatch[1]);
        if (action) {
          if (body.command === 'approve') {
            action.state = 'approved';
            action.approvedBy = principal.userId;
            action.approvedAt = nowIso();
          } else if (body.command === 'reject') {
            action.state = 'rejected';
            action.rejectedBy = principal.userId;
            action.rejectedAt = nowIso();
            action.rejectionReason = body.rejectionReason ?? 'Rejected during review.';
          } else if (body.command === 'execute') {
            action.state = 'completed';
            action.executedBy = principal.userId;
            action.executedAt = nowIso();
            action.executionResult = { ok: true, mode: 'screen_review_sandbox' };
          } else if (body.command === 'submit_for_approval') {
            action.state = 'pending_approval';
          }
          action.updatedAt = nowIso();
        }
        res.status(200).json({ action: action ?? state.aiActions[0] });
        return;
      }

      if (method === 'GET' && path === '/ai/executions') {
        res.status(200).json({
          migrationPending: false,
          executions: state.aiExecutions,
          usageToday: {
            requestsToday: state.aiExecutions.length,
            tokensToday: state.aiExecutions.reduce((sum, e) => sum + e.totalTokens, 0),
            estimatedCostUsdToday: Number(
              state.aiExecutions.reduce((sum, e) => sum + e.estimatedCostUsd, 0).toFixed(4),
            ),
          },
        });
        return;
      }

      // ======================================================================
      // Slate Vault (/api/vault/*)
      // ======================================================================
      if (method === 'GET' && path === '/vault/spaces') {
        res.status(200).json({ migrationPending: false, spaces: state.vaultSpaces });
        return;
      }

      if (method === 'POST' && path === '/vault/spaces') {
        const body = req.body as { name?: string; description?: string | null };
        const name = (body.name ?? 'New Space').trim();
        const space: VaultKnowledgeSpace = {
          id: crypto.randomUUID(),
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          name,
          slug:
            name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, '') || 'space',
          description: body.description ?? null,
          isDefault: false,
          documentCount: 0,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        state.vaultSpaces.push(space);
        res.status(201).json({ space });
        return;
      }

      if (method === 'GET' && path === '/vault/documents') {
        const spaceId = typeof req.query.spaceId === 'string' ? req.query.spaceId : null;
        const docs = spaceId
          ? state.vaultDocuments.filter((d) => d.spaceId === spaceId)
          : state.vaultDocuments;
        res.status(200).json({ migrationPending: false, documents: docs });
        return;
      }

      if (method === 'POST' && path === '/vault/documents') {
        const body = req.body as {
          spaceId?: string | null;
          title?: string | null;
          fileName?: string;
          mimeType?: string;
          base64Data?: string;
        };
        const rawBuffer = Buffer.from(body.base64Data ?? '', 'base64');
        const extractedText =
          rawBuffer.toString('utf8').trim() || `Uploaded document ${body.fileName ?? 'document.txt'}`;
        const docId = crypto.randomUUID();
        const versionId = crypto.randomUUID();
        const spaceId = body.spaceId || state.vaultSpaces[0].id;
        const fileName = body.fileName || 'uploaded-document.txt';
        const title = body.title?.trim() || fileName.replace(/\.[^.]+$/, '');
        const chunks = chunkDocumentSections([{ label: 'Section 1', text: extractedText }]);
        const sha = crypto.createHash('sha256').update(rawBuffer).digest('hex');

        for (const c of chunks) {
          state.vaultChunks.push({
            id: crypto.randomUUID(),
            documentId: docId,
            versionId,
            spaceId,
            chunkIndex: c.chunkIndex,
            pageOrSection: c.pageOrSection,
            content: c.content,
            tokenEstimate: c.tokenEstimate,
          });
        }
        state.vaultFullText.set(docId, extractedText);

        const version: VaultDocumentVersionRecord = {
          id: versionId,
          documentId: docId,
          versionNumber: 1,
          fileName,
          mimeType: body.mimeType || 'text/plain',
          sizeBytes: rawBuffer.length,
          sha256Hash: sha,
          processingStatus: 'indexed',
          processingError: null,
          chunkCount: chunks.length,
          summaryText: extractedText.slice(0, 180),
          indexedAt: nowIso(),
          createdAt: nowIso(),
        };
        state.vaultVersions.set(docId, [version]);

        const document: VaultDocumentRecord = {
          id: docId,
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          spaceId,
          title,
          fileName,
          mimeType: body.mimeType || 'text/plain',
          fileExtension: 'txt',
          sizeBytes: rawBuffer.length,
          sha256Hash: sha,
          storageBucket: 'slate-vault-private',
          storagePath: `${state.activeOrganizationId}/${state.activeWorkspaceId}/${docId}/v1/${fileName}`,
          currentVersion: 1,
          processingStatus: 'indexed',
          processingError: null,
          chunkCount: chunks.length,
          tokenCount: estimateTokenCount(extractedText),
          summaryText: extractedText.slice(0, 180),
          summaryJson: {
            overview: extractedText.slice(0, 180),
            keyPoints: ['Indexed in Screen Review Sandbox'],
            entities: [],
            documentType: 'Uploaded Document',
          },
          metadata: { isDemoReview: true },
          extractedTextPreview: extractedText.slice(0, 420),
          uploadedBy: principal.userId,
          indexedAt: nowIso(),
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };

        state.vaultDocuments.unshift(document);
        const space = state.vaultSpaces.find((s) => s.id === spaceId);
        if (space) space.documentCount += 1;

        res.status(201).json({ document, version });
        return;
      }

      const vaultDocMatch = path.match(/^\/vault\/documents\/([^/]+)$/);
      if (vaultDocMatch) {
        const docId = vaultDocMatch[1];
        if (method === 'GET') {
          const document =
            state.vaultDocuments.find((d) => d.id === docId) ?? state.vaultDocuments[0];
          const versions = state.vaultVersions.get(document.id) ?? [];
          const chunksPreview = state.vaultChunks
            .filter((c) => c.documentId === document.id)
            .map((c) => ({
              id: c.id,
              chunkIndex: c.chunkIndex,
              pageOrSection: c.pageOrSection,
              content: c.content,
              tokenEstimate: c.tokenEstimate,
            }));
          res.status(200).json({ document, versions, chunksPreview });
          return;
        }
        if (method === 'DELETE') {
          state.vaultDocuments = state.vaultDocuments.filter((d) => d.id !== docId);
          state.vaultChunks = state.vaultChunks.filter((c) => c.documentId !== docId);
          res.status(200).json({ ok: true });
          return;
        }
      }

      const vaultReprocessMatch = path.match(/^\/vault\/documents\/([^/]+)\/reprocess$/);
      if (method === 'POST' && vaultReprocessMatch) {
        const document =
          state.vaultDocuments.find((d) => d.id === vaultReprocessMatch[1]) ?? state.vaultDocuments[0];
        document.processingStatus = 'indexed';
        document.indexedAt = nowIso();
        document.updatedAt = nowIso();
        res.status(200).json({ document });
        return;
      }

      if (method === 'POST' && path === '/vault/search') {
        const body = req.body as { query?: string; spaceId?: string | null; limit?: number };
        const qTerms = (body.query ?? '')
          .toLowerCase()
          .split(/\s+/)
          .filter((t) => t.length >= 2);
        const matches: VaultSearchMatch[] = state.vaultChunks
          .filter((c) => !body.spaceId || c.spaceId === body.spaceId)
          .map((c) => {
            const doc = state.vaultDocuments.find((d) => d.id === c.documentId);
            const hay = `${doc?.title ?? ''} ${c.content}`.toLowerCase();
            const hits = qTerms.filter((t) => hay.includes(t)).length;
            const similarity =
              qTerms.length > 0 ? Math.min(0.98, 0.45 + (hits / qTerms.length) * 0.5) : 0.72;
            return {
              chunkId: c.id,
              documentId: c.documentId,
              versionId: c.versionId,
              spaceId: c.spaceId,
              documentTitle: doc?.title ?? 'Document',
              fileName: doc?.fileName ?? 'document.txt',
              chunkIndex: c.chunkIndex,
              pageOrSection: c.pageOrSection,
              content: c.content,
              similarity: Number(similarity.toFixed(2)),
              retrievalMethod: 'lexical' as const,
            };
          })
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, body.limit ?? 6);
        res.status(200).json({ matches, retrievalMethod: 'lexical' });
        return;
      }

      if (method === 'POST' && path === '/vault/qa') {
        const body = req.body as { question?: string };
        const q = (body.question ?? '').trim();
        const topChunks = state.vaultChunks.slice(0, 3);
        res.status(200).json({
          answer: `Source-grounded answer for "${q}": Based on indexed Slate Vault records, INV-2026-4108 ($15,390) differs from PO-2026-882 ($12,852) by 2 sensor units and a $650 freight surcharge, and SOC 2 CC8.1 requires explicit human approval for disbursements exceeding $10,000.`,
          summary: 'Grounded across Finance & Procurement and Security & Governance spaces.',
          confidence: 'high',
          citations: topChunks.map((c) => {
            const doc = state.vaultDocuments.find((d) => d.id === c.documentId);
            return {
              chunkId: c.id,
              documentId: c.documentId,
              documentTitle: doc?.title ?? 'Vault Document',
              pageOrSection: c.pageOrSection,
              excerpt: c.content.slice(0, 180),
              similarity: 0.91,
            };
          }),
          limitations: ['Running in Screen Review Sandbox mode (deterministic retrieval).'],
          modelId: DEFAULT_CHAT_MODEL_ID,
        });
        return;
      }

      if (method === 'POST' && path === '/vault/compare') {
        const body = req.body as { documentAId?: string; documentBId?: string };
        const docA =
          state.vaultDocuments.find((d) => d.id === body.documentAId) ?? state.vaultDocuments[0];
        const docB =
          state.vaultDocuments.find((d) => d.id === body.documentBId) ?? state.vaultDocuments[1];
        res.status(200).json({
          documentA: { id: docA.id, title: docA.title, fileName: docA.fileName, version: docA.currentVersion },
          documentB: { id: docB.id, title: docB.title, fileName: docB.fileName, version: docB.currentVersion },
          executiveSummary: `Cross-document comparison between "${docA.title}" and "${docB.title}" highlights matching vendor identity and currency, with numeric and line-item variances requiring review.`,
          similarities: [
            'Shared vendor reference (Apex Industrial Supply)',
            'Matching USD currency and PO-2026-882 reference',
          ],
          differences: [
            {
              topic: 'Billed Quantity & Total Amount',
              severity: 'high',
              documentAStatement: docA.summaryText ?? docA.title,
              documentBStatement: docB.summaryText ?? docB.title,
              impact: '$2,538.00 total discrepancy requiring human approval.',
            },
          ],
          missingInDocumentA: [],
          missingInDocumentB: ['Expedited Freight Surcharge ($650.00)'],
          modelId: DEFAULT_CHAT_MODEL_ID,
        });
        return;
      }

      // ======================================================================
      // Slate Verify (/api/verify/*)
      // ======================================================================
      if (method === 'GET' && path === '/verify/templates') {
        res.status(200).json({ migrationPending: false, templates: state.verifyTemplates });
        return;
      }

      if (method === 'POST' && path === '/verify/templates') {
        const body = req.body as {
          name?: string;
          description?: string;
          sourceDocLabel?: string;
          targetDocLabel?: string;
          rules?: VerifyTemplateRecord['rules'];
        };
        const template: VerifyTemplateRecord = {
          id: crypto.randomUUID(),
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          key: (body.name ?? 'custom_template').toLowerCase().replace(/[^a-z0-9]+/g, '_'),
          name: body.name?.trim() || 'Custom Verification Template',
          description: body.description?.trim() || '',
          sourceDocLabel: body.sourceDocLabel || 'Source Document',
          targetDocLabel: body.targetDocLabel || 'Reference Document',
          rules: body.rules && body.rules.length > 0 ? body.rules : [...DEFAULT_INVOICE_VS_PO_RULES],
          isSystemDefault: false,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        state.verifyTemplates.push(template);
        res.status(201).json({ template });
        return;
      }

      if (method === 'GET' && path === '/verify/jobs') {
        res.status(200).json({ migrationPending: false, jobs: state.verifyJobs });
        return;
      }

      if (method === 'POST' && path === '/verify/jobs') {
        const body = req.body as {
          templateId?: string | null;
          sourceDocumentId?: string;
          targetDocumentId?: string;
          title?: string | null;
        };
        const srcDoc =
          state.vaultDocuments.find((d) => d.id === body.sourceDocumentId) ?? state.vaultDocuments[0];
        const tgtDoc =
          state.vaultDocuments.find((d) => d.id === body.targetDocumentId) ?? state.vaultDocuments[1];
        const template =
          state.verifyTemplates.find((t) => t.id === body.templateId) ?? state.verifyTemplates[0];

        const srcExt = extractStructuredFinancialDocDeterministic({
          text: state.vaultFullText.get(srcDoc.id) ?? srcDoc.extractedTextPreview ?? '',
          documentRole: 'invoice',
          documentId: srcDoc.id,
          documentTitle: srcDoc.title,
        });
        const tgtExt = extractStructuredFinancialDocDeterministic({
          text: state.vaultFullText.get(tgtDoc.id) ?? tgtDoc.extractedTextPreview ?? '',
          documentRole: 'purchase_order',
          documentId: tgtDoc.id,
          documentTitle: tgtDoc.title,
        });
        const outcome = compareInvoiceAgainstPurchaseOrder(srcExt, tgtExt, template.rules);
        const jobId = crypto.randomUUID();
        const job: VerificationJobRecord = {
          id: jobId,
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          templateId: template.id,
          templateKey: template.key,
          title: body.title?.trim() || `${srcDoc.title} vs. ${tgtDoc.title}`,
          status: outcome.requiresHumanReview ? 'needs_human_review' : 'approved',
          sourceDocumentId: srcDoc.id,
          targetDocumentId: tgtDoc.id,
          sourceDocumentTitle: srcDoc.title,
          targetDocumentTitle: tgtDoc.title,
          sourceExtracted: srcExt,
          targetExtracted: tgtExt,
          overallResult: outcome.overallResult,
          requiresHumanReview: outcome.requiresHumanReview,
          reviewReason: outcome.reviewReason,
          aiModelId: DEFAULT_CHAT_MODEL_ID,
          aiConfidenceSummary: outcome.aiConfidenceSummary,
          findingCounts: outcome.findingCounts,
          reviewedBy: null,
          reviewedAt: null,
          reviewNotes: null,
          errorMessage: null,
          createdBy: principal.userId,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        const findings: VerificationFindingRecord[] = outcome.findings.map((draft) => ({
          ...draft,
          id: crypto.randomUUID(),
          jobId,
          status: 'open',
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        }));
        const auditLog: VerifyAuditLogRecord = {
          id: crypto.randomUUID(),
          jobId,
          findingId: null,
          actorUserId: principal.userId,
          actorName: principal.fullName,
          eventType: 'comparison_completed',
          summary: `Executed verification job "${job.title}" (${outcome.overallResult}).`,
          details: { findingCounts: outcome.findingCounts },
          createdAt: nowIso(),
        };
        state.verifyJobs.unshift(job);
        state.verifyFindings.set(jobId, findings);
        state.verifyAuditLogs.unshift(auditLog);
        res.status(201).json({
          job,
          findings,
          auditLogs: state.verifyAuditLogs.filter((l) => l.jobId === jobId),
        });
        return;
      }

      const verifyJobDetailMatch = path.match(/^\/verify\/jobs\/([^/]+)$/);
      if (method === 'GET' && verifyJobDetailMatch) {
        const job =
          state.verifyJobs.find((j) => j.id === verifyJobDetailMatch[1]) ?? state.verifyJobs[0];
        res.status(200).json({
          job,
          findings: state.verifyFindings.get(job.id) ?? [],
          auditLogs: state.verifyAuditLogs.filter((l) => l.jobId === job.id),
        });
        return;
      }

      const verifyFindingMatch = path.match(/^\/verify\/findings\/([^/]+)\/decision$/);
      if (method === 'POST' && verifyFindingMatch) {
        const body = req.body as { decision: Exclude<VerifyFindingStatus, 'open'>; note?: string | null };
        let updated: VerificationFindingRecord | null = null;
        for (const [, list] of state.verifyFindings) {
          const found = list.find((f) => f.id === verifyFindingMatch[1]);
          if (found) {
            found.status = body.decision;
            found.decidedBy = principal.userId;
            found.decidedAt = nowIso();
            found.decisionNote = body.note ?? null;
            found.updatedAt = nowIso();
            updated = found;
            state.verifyAuditLogs.unshift({
              id: crypto.randomUUID(),
              jobId: found.jobId,
              findingId: found.id,
              actorUserId: principal.userId,
              actorName: principal.fullName,
              eventType: 'finding_reviewed',
              summary: `Marked finding "${found.title}" as ${body.decision}.`,
              details: { note: body.note ?? null },
              createdAt: nowIso(),
            });
            break;
          }
        }
        res.status(200).json({ finding: updated });
        return;
      }

      const verifyReviewMatch = path.match(/^\/verify\/jobs\/([^/]+)\/review$/);
      if (method === 'POST' && verifyReviewMatch) {
        const body = req.body as { decision: 'approved' | 'rejected'; reviewNotes?: string | null };
        const job =
          state.verifyJobs.find((j) => j.id === verifyReviewMatch[1]) ?? state.verifyJobs[0];
        job.status = body.decision;
        job.reviewedBy = principal.userId;
        job.reviewedAt = nowIso();
        job.reviewNotes = body.reviewNotes ?? null;
        job.updatedAt = nowIso();
        state.verifyAuditLogs.unshift({
          id: crypto.randomUUID(),
          jobId: job.id,
          findingId: null,
          actorUserId: principal.userId,
          actorName: principal.fullName,
          eventType: body.decision === 'approved' ? 'job_approved' : 'job_rejected',
          summary: `${principal.fullName} ${body.decision} verification job "${job.title}".`,
          details: { reviewNotes: body.reviewNotes ?? null },
          createdAt: nowIso(),
        });
        res.status(200).json({
          job,
          findings: state.verifyFindings.get(job.id) ?? [],
          auditLogs: state.verifyAuditLogs.filter((l) => l.jobId === job.id),
        });
        return;
      }

      if (method === 'GET' && path === '/verify/audit-logs') {
        res.status(200).json({ migrationPending: false, auditLogs: state.verifyAuditLogs });
        return;
      }

      // ======================================================================
      // Shared Slate AI Agents (/api/agents/*)
      // ======================================================================
      if (method === 'GET' && path === '/agents') {
        const payload: AgentsWorkspacePayload = {
          migrationPending: false,
          agents: state.agents,
          recentRuns: state.agentRuns.slice(0, 20),
          toolCatalog: defaultToolRegistry.listCatalogSummaries(),
          availableModels: defaultModelRegistry.list({ capability: 'chat' }).map((m) => ({
            id: m.id,
            displayName: m.displayName,
            tier: m.tier,
            description: m.description,
          })),
        };
        res.status(200).json(payload);
        return;
      }

      const patchAgentMatch = path.match(/^\/agents\/([^/]+)$/);
      if (method === 'PATCH' && patchAgentMatch) {
        const agent = state.agents.find((a) => a.id === patchAgentMatch[1]) ?? state.agents[0];
        const body = req.body as {
          objective?: string;
          isEnabled?: boolean;
          modelConfig?: AgentModelConfig;
          allowedTools?: string[];
          knowledgePermissions?: AgentKnowledgePermissions;
          executionLimits?: AgentExecutionLimits;
          approvalPolicy?: AgentApprovalPolicy;
        };
        if (typeof body.objective === 'string') agent.objective = body.objective;
        if (typeof body.isEnabled === 'boolean') agent.isEnabled = body.isEnabled;
        if (body.modelConfig) agent.modelConfig = body.modelConfig;
        if (body.allowedTools) agent.allowedTools = body.allowedTools;
        if (body.knowledgePermissions) agent.knowledgePermissions = body.knowledgePermissions;
        if (body.executionLimits) agent.executionLimits = body.executionLimits;
        if (body.approvalPolicy) agent.approvalPolicy = body.approvalPolicy;
        agent.updatedAt = nowIso();
        res.status(200).json({ agent });
        return;
      }

      const runAgentMatch = path.match(/^\/agents\/([^/]+)\/run$/);
      if (method === 'POST' && runAgentMatch) {
        const agent = state.agents.find((a) => a.id === runAgentMatch[1]) ?? state.agents[0];
        const body = req.body as { goal?: string };
        const goal = (body.goal ?? '').trim() || `Execute governed objective for ${agent.name}`;
        const runId = crypto.randomUUID();
        const firstTool = agent.allowedTools[0] ?? 'search_vault_knowledge';

        const authDecision = defaultToolRegistry.evaluateAuthorization({
          toolName: firstTool,
          rawArgs:
            firstTool === 'search_vault_knowledge'
              ? { query: goal.slice(0, 120), limit: 4 }
              : firstTool === 'inspect_verify_jobs'
                ? { limit: 5 }
                : firstTool === 'summarize_workspace_metrics'
                  ? { limit: 5 }
                  : firstTool === 'list_priority_alerts'
                    ? { limit: 5 }
                    : firstTool === 'list_research_discoveries'
                      ? { limit: 5 }
                      : {},
          callerPermissions: OWNER_PERMISSIONS,
          policy: {
            agentAllowedTools: agent.allowedTools,
            allowedModules: agent.knowledgePermissions.allowedModules,
            canReadVault: agent.knowledgePermissions.canReadVault,
            canSearchVault: agent.knowledgePermissions.canSearchVault,
            allowedVaultSpaceIds: agent.knowledgePermissions.allowedVaultSpaceIds,
            requireApprovalForSensitiveTools: agent.approvalPolicy.requireApprovalForSensitiveTools,
            requireApprovalForAllWrites: agent.approvalPolicy.requireApprovalForAllWrites,
            autoApproveReadOnly: agent.approvalPolicy.autoApproveReadOnly,
          },
        });

        const toolCall: AgentToolCallRecord = {
          id: crypto.randomUUID(),
          agentRunId: runId,
          agentId: agent.id,
          toolName: firstTool,
          authorizationStatus: authDecision.status,
          executionStatus:
            authDecision.status === 'authorized'
              ? 'completed'
              : authDecision.status === 'pending_approval'
                ? 'pending_approval'
                : 'skipped',
          arguments: authDecision.validatedArgs ?? {},
          result:
            authDecision.status === 'authorized'
              ? { summary: `Central ToolRegistry authorized "${firstTool}" in Screen Review Sandbox.` }
              : null,
          errorMessage: authDecision.status === 'denied' ? authDecision.reason : null,
          durationMs: 28,
          createdAt: nowIso(),
        };

        const run: AgentRunRecord = {
          id: runId,
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          agentId: agent.id,
          agentKey: agent.key,
          agentName: agent.name,
          triggeredByUserId: principal.userId,
          triggeredByName: principal.fullName,
          flowRunId: null,
          goal,
          status: authDecision.status === 'pending_approval' ? 'waiting_approval' : 'completed',
          provider: agent.modelConfig.provider,
          modelId: agent.modelConfig.modelId,
          inputTokens: 540,
          outputTokens: 240,
          totalTokens: 780,
          estimatedCostUsd: 0.0005,
          latencyMs: 390,
          stepsUsed: 2,
          toolCallsUsed: 1,
          output: {
            summary: `${agent.name} completed governed execution for "${goal.slice(0, 120)}" via Central ToolRegistry (${authDecision.status}).`,
            findings: [
              `Evaluated tool "${firstTool}" under least-privilege allowlist (${authDecision.status}).`,
              authDecision.reason,
            ],
            recommendedActions: [
              {
                toolName: firstTool,
                title: `Tool check: ${firstTool}`,
                summary: authDecision.reason,
                requiresApproval: authDecision.requiresApproval,
                status:
                  authDecision.status === 'authorized'
                    ? 'executed'
                    : authDecision.status === 'pending_approval'
                      ? 'pending_approval'
                      : 'denied',
              },
            ],
            citations: [state.vaultDocuments[0].title],
          },
          errorCode: null,
          errorMessage: null,
          startedAt: nowIso(),
          completedAt: nowIso(),
          createdAt: nowIso(),
        };

        state.agentRuns.unshift(run);
        state.agentToolCalls.unshift(toolCall);
        res.status(200).json({ run, toolCalls: [toolCall] });
        return;
      }

      const agentRunDetailMatch = path.match(/^\/agents\/runs\/([^/]+)$/);
      if (method === 'GET' && agentRunDetailMatch) {
        const run =
          state.agentRuns.find((r) => r.id === agentRunDetailMatch[1]) ?? state.agentRuns[0];
        const toolCalls = state.agentToolCalls.filter((tc) => tc.agentRunId === run.id);
        res.status(200).json({ run, toolCalls });
        return;
      }

      // ======================================================================
      // Slate Flow (/api/flow/* — powered by REAL FlowAsyncWorker!)
      // ======================================================================
      const flowAuth: FlowWorkerAuthContext = {
        organizationId: ORG_PRIMARY_ID,
        workspaceId: WS_OPS_ID,
        userId: principal.userId,
        userName: principal.fullName,
        userRoleKey: 'owner',
        permissions: OWNER_PERMISSIONS,
      };

      if (method === 'GET' && path === '/flow/workspace') {
        const workflows = Array.from(state.flowStorage.workflows.values())
          .filter((w) => w.organizationId === ORG_PRIMARY_ID)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        const recentRuns = Array.from(state.flowStorage.runs.values())
          .filter((r) => r.organizationId === ORG_PRIMARY_ID)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const pendingApprovals = Array.from(state.flowStorage.approvals.values())
          .filter((a) => a.organizationId === ORG_PRIMARY_ID && a.status === 'pending')
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        const payload: FlowWorkspacePayload = {
          migrationPending: false,
          templates: [...BUILTIN_FLOW_TEMPLATES],
          workflows,
          recentRuns,
          pendingApprovals,
        };
        res.status(200).json(payload);
        return;
      }

      if (method === 'POST' && path === '/flow/workflows') {
        const body = req.body as {
          name?: string;
          description?: string;
          category?: FlowCategory;
          templateKey?: string | null;
          autoPublish?: boolean;
          graph?: FlowGraphDefinition;
        };
        const tpl = body.templateKey ? getFlowTemplateByKey(body.templateKey) : undefined;
        const graphInput = body.graph ?? tpl?.graph ?? BUILTIN_FLOW_TEMPLATES[0].graph;
        const { result: validation, graph } = validateFlowGraph(graphInput);
        if (!validation.valid || !graph) {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: validation.errors.join(' '),
            },
          });
          return;
        }

        const created = createFlowWorkflowInMemory(state.flowStorage, {
          organizationId: ORG_PRIMARY_ID,
          workspaceId: WS_OPS_ID,
          name: body.name?.trim() || tpl?.name || 'Custom Workflow',
          description: body.description ?? tpl?.description ?? '',
          category: body.category ?? tpl?.category ?? 'operations',
          templateKey: body.templateKey ?? null,
          graph,
          publish: Boolean(body.autoPublish),
          publishedBy: principal.userId,
        });
        res.status(201).json(created);
        return;
      }

      const flowWfDetailMatch = path.match(/^\/flow\/workflows\/([^/]+)$/);
      if (method === 'GET' && flowWfDetailMatch) {
        const detail = getFlowWorkflowDetailInMemory(
          state.flowStorage,
          flowWfDetailMatch[1],
          ORG_PRIMARY_ID,
        );
        if (!detail) {
          res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found.' } });
          return;
        }
        res.status(200).json(detail);
        return;
      }

      const flowDraftMatch = path.match(/^\/flow\/workflows\/([^/]+)\/versions$/);
      if (method === 'POST' && flowDraftMatch) {
        const body = req.body as { graph: FlowGraphDefinition; changeNote?: string | null };
        const { result: validation, graph } = validateFlowGraph(body.graph);
        if (!validation.valid || !graph) {
          res.status(400).json({
            error: {
              code: 'VALIDATION_ERROR',
              message: validation.errors.join(' '),
            },
          });
          return;
        }
        const wf = state.flowStorage.workflows.get(flowDraftMatch[1]);
        if (!wf || wf.organizationId !== ORG_PRIMARY_ID) {
          res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found.' } });
          return;
        }
        const nextVersionNum = wf.currentDraftVersion + 1;
        const versionId = crypto.randomUUID();
        const now = nowIso();
        const nextVersion: FlowWorkflowVersionRecord = {
          id: versionId,
          workflowId: wf.id,
          organizationId: ORG_PRIMARY_ID,
          workspaceId: WS_OPS_ID,
          versionNumber: nextVersionNum,
          status: 'draft',
          graph,
          validationSummary: validation,
          changeNote: body.changeNote ?? `Draft v${nextVersionNum}`,
          publishedAt: null,
          publishedBy: null,
          createdAt: now,
        };
        state.flowStorage.versions.set(versionId, nextVersion);
        wf.currentDraftVersion = nextVersionNum;
        wf.updatedAt = now;
        const detail = getFlowWorkflowDetailInMemory(state.flowStorage, wf.id, ORG_PRIMARY_ID)!;
        res.status(201).json(detail);
        return;
      }

      const flowPublishMatch = path.match(/^\/flow\/workflows\/([^/]+)\/publish$/);
      if (method === 'POST' && flowPublishMatch) {
        const body = req.body as { versionNumber?: number };
        const wf = state.flowStorage.workflows.get(flowPublishMatch[1]);
        if (!wf || wf.organizationId !== ORG_PRIMARY_ID) {
          res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow not found.' } });
          return;
        }
        const versions = Array.from(state.flowStorage.versions.values())
          .filter((v) => v.workflowId === wf.id)
          .sort((a, b) => b.versionNumber - a.versionNumber);
        const target =
          (body.versionNumber !== undefined
            ? versions.find((v) => v.versionNumber === body.versionNumber)
            : versions[0]) ?? versions[0];
        if (!target) {
          res
            .status(400)
            .json({ error: { code: 'VALIDATION_ERROR', message: 'No version available to publish.' } });
          return;
        }
        const now = nowIso();
        for (const v of versions) {
          if (v.id === target.id) {
            v.status = 'published';
            v.publishedAt = now;
            v.publishedBy = principal.userId;
          } else if (v.status === 'published') {
            v.status = 'archived';
          }
        }
        wf.status = 'published';
        wf.publishedVersionId = target.id;
        wf.publishedVersion = target.versionNumber;
        wf.updatedAt = now;
        res.status(200).json(getFlowWorkflowDetailInMemory(state.flowStorage, wf.id, ORG_PRIMARY_ID));
        return;
      }

      const flowExecMatch = path.match(/^\/flow\/workflows\/([^/]+)\/execute$/);
      if (method === 'POST' && flowExecMatch) {
        const body = req.body as {
          idempotencyKey?: string | null;
          triggerPayload?: Record<string, unknown>;
        };
        const idempotencyKey =
          (body.idempotencyKey ?? '').trim() || `review-run-${crypto.randomUUID().slice(0, 8)}`;
        const enqueued = await state.flowWorker.enqueueWorkflowRun({
          workflowId: flowExecMatch[1],
          idempotencyKey,
          triggerPayload: body.triggerPayload ?? {},
          auth: flowAuth,
          autoSchedule: false,
        });
        const finalRun = enqueued.deduplicated
          ? enqueued.run
          : await state.flowWorker.drainRun(enqueued.run.id, flowAuth);
        const [steps, approvals] = await Promise.all([
          state.flowStorage.listRunSteps(ORG_PRIMARY_ID, finalRun.id),
          state.flowStorage.listRunApprovals(ORG_PRIMARY_ID, finalRun.id),
        ]);
        res.status(200).json({
          run: finalRun,
          steps,
          approvals,
          deduplicated: enqueued.deduplicated,
        });
        return;
      }

      const flowRunDetailMatch = path.match(/^\/flow\/runs\/([^/]+)$/);
      if (method === 'GET' && flowRunDetailMatch) {
        const run = await state.flowStorage.getRun(ORG_PRIMARY_ID, WS_OPS_ID, flowRunDetailMatch[1]);
        if (!run) {
          res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Workflow run not found.' } });
          return;
        }
        const [steps, approvals] = await Promise.all([
          state.flowStorage.listRunSteps(ORG_PRIMARY_ID, run.id),
          state.flowStorage.listRunApprovals(ORG_PRIMARY_ID, run.id),
        ]);
        res.status(200).json({ run, steps, approvals });
        return;
      }

      const flowRetryMatch = path.match(/^\/flow\/runs\/([^/]+)\/retry$/);
      if (method === 'POST' && flowRetryMatch) {
        const retried = await state.flowWorker.retryFailedRun({
          runId: flowRetryMatch[1],
          auth: flowAuth,
          autoSchedule: false,
        });
        const finalRun = await state.flowWorker.drainRun(retried.id, flowAuth);
        const [steps, approvals] = await Promise.all([
          state.flowStorage.listRunSteps(ORG_PRIMARY_ID, finalRun.id),
          state.flowStorage.listRunApprovals(ORG_PRIMARY_ID, finalRun.id),
        ]);
        res.status(200).json({ run: finalRun, steps, approvals });
        return;
      }

      const flowApprovalMatch = path.match(/^\/flow\/approvals\/([^/]+)\/decide$/);
      if (method === 'POST' && flowApprovalMatch) {
        const body = req.body as { decision: 'approved' | 'rejected'; decisionNote?: string | null };
        const decided = await state.flowWorker.submitApprovalDecision({
          approvalId: flowApprovalMatch[1],
          decision: body.decision,
          decisionNote: body.decisionNote ?? null,
          auth: flowAuth,
          autoSchedule: false,
        });
        const finalRun =
          decided.run.status === 'running'
            ? await state.flowWorker.drainRun(decided.run.id, flowAuth)
            : decided.run;
        const [steps, approvals] = await Promise.all([
          state.flowStorage.listRunSteps(ORG_PRIMARY_ID, finalRun.id),
          state.flowStorage.listRunApprovals(ORG_PRIMARY_ID, finalRun.id),
        ]);
        res.status(200).json({
          approval: decided.approval,
          runDetail: {
            run: finalRun,
            steps,
            approvals,
          },
        });
        return;
      }

      // ======================================================================
      // Slate Scout, Slate Signal & Slate Pulse (/api/scout/*, /signal/*, /pulse/*)
      // ======================================================================
      if (
        path.startsWith('/scout/') ||
        path.startsWith('/signal/') ||
        path.startsWith('/pulse/')
      ) {
        const handled = await handleReviewBiRoute({
          req,
          res,
          method,
          path,
          organizationId: state.activeOrganizationId,
          workspaceId: state.activeWorkspaceId,
          actorName: principal.fullName,
          bi: state.bi,
          onSyncCommandCenter: (ev) => {
            const ts = nowIso();
            if (ev.type === 'discovery') {
              state.discoveries.unshift({
                id: crypto.randomUUID(),
                organization_id: state.activeOrganizationId,
                workspace_id: state.activeWorkspaceId,
                title: ev.title,
                source_domain: ev.sourceDomain ?? 'slate-scout',
                category: 'Research Finding',
                confidence: 90,
                summary: ev.summary.slice(0, 400),
                is_demo: false,
                discovered_at: ts,
                created_at: ts,
              });
            } else if (ev.type === 'alert') {
              state.alerts.unshift({
                id: crypto.randomUUID(),
                organization_id: state.activeOrganizationId,
                workspace_id: state.activeWorkspaceId,
                title: ev.title.slice(0, 180),
                severity: ev.severity ?? 'high',
                status: 'open',
                source_module: 'signal',
                summary: ev.summary.slice(0, 400),
                acknowledged_by: null,
                acknowledged_at: null,
                is_demo: false,
                created_at: ts,
                updated_at: ts,
              });
            } else if (ev.type === 'metric') {
              state.metrics.unshift({
                id: crypto.randomUUID(),
                organization_id: state.activeOrganizationId,
                workspace_id: state.activeWorkspaceId,
                metric_key: ev.title.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
                label: ev.title,
                value_display: ev.valueDisplay ?? '0',
                delta_label: ev.deltaLabel ?? 'Baseline',
                delta_direction: 'up',
                period_label: ev.periodLabel ?? 'Latest',
                is_demo: false,
                recorded_at: ts,
              });
            } else if (ev.type === 'notification') {
              state.notifications.unshift({
                id: crypto.randomUUID(),
                organization_id: state.activeOrganizationId,
                user_id: principal.userId,
                title: ev.title.slice(0, 160),
                body: ev.summary.slice(0, 320),
                module: ev.module ?? 'core',
                read_at: null,
                is_demo: false,
                created_at: ts,
              });
            }
          },
        });
        if (handled) return;
      }

      // ======================================================================
      // Commercial Billing, Organization Admin & Platform Super Admin
      // ======================================================================
      if (
        path.startsWith('/billing/') ||
        path.startsWith('/org-admin/') ||
        path.startsWith('/platform-admin/')
      ) {
        const activeOrg =
          state.organizations.find((o) => o.id === state.activeOrganizationId) ??
          state.organizations[0];
        const handled = await handleReviewCommercialRoute({
          req,
          res,
          method,
          path,
          principal: {
            userId: principal.userId,
            email: principal.email,
            fullName: principal.fullName,
          },
          activeOrganization: activeOrg,
          activeWorkspaceId: state.activeWorkspaceId,
          allOrganizations: state.organizations,
          allMembers: state.members,
          allWorkspaces: state.workspaces,
          liveUsageForOrg: (targetOrgId) => {
            const isPrimary = targetOrgId === ORG_PRIMARY_ID;
            const totalVaultBytes = isPrimary
              ? state.vaultDocuments.reduce((sum, d) => sum + d.sizeBytes, 0)
              : 18 * 1024 * 1024;
            const aiTokens = isPrimary
              ? state.aiExecutions.reduce((sum, e) => sum + e.totalTokens, 0) +
                state.agentRuns.reduce((sum, r) => sum + r.totalTokens, 0) +
                148_200
              : 62_400;
            const aiReqs = isPrimary
              ? state.aiExecutions.length + state.agentRuns.length + 184
              : 74;
            const aiCost = isPrimary
              ? Number(
                  (
                    state.aiExecutions.reduce((s, e) => s + e.estimatedCostUsd, 0) +
                    state.agentRuns.reduce((s, r) => s + r.estimatedCostUsd, 0) +
                    0.42
                  ).toFixed(4),
                )
              : 0.19;
            return {
              activeUsersCount: isPrimary ? state.members.length : 4,
              workspacesCount: state.workspaces.filter((w) => w.organizationId === targetOrgId)
                .length,
              aiTokensUsed: aiTokens,
              aiRequestsCount: aiReqs,
              storageUsedMb: Number(((totalVaultBytes + (isPrimary ? 42 * 1024 * 1024 : 0)) / (1024 * 1024)).toFixed(2)),
              workflowRunsCount: isPrimary ? Math.max(12, state.flowStorage.runs.size) : 5,
              estimatedAiCostUsd: aiCost,
            };
          },
          commercial: state.commercial,
          onUpdateOrgPlanTier: (targetOrgId, planKey) => {
            const found = state.organizations.find((o) => o.id === targetOrgId);
            if (found) found.planTier = planKey;
          },
        });
        if (handled) return;
      }

      // Fail closed: an authenticated demo/review sandbox session MUST NEVER fall through
      // to real Supabase API routes or touch live tenant data.
      res.status(404).json({
        error: {
          code: 'SANDBOX_ROUTE_NOT_AVAILABLE',
          message: 'This action is not available inside the isolated interactive demo session.',
        },
      });
      return;
    } catch (err) {
      res.status(500).json({
        error: {
          code: 'REVIEW_SANDBOX_ERROR',
          message: err instanceof Error ? err.message : 'Unable to process review request.',
        },
      });
    }
  });
}
