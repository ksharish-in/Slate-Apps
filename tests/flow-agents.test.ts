/**
 * Automated Verification Suite for Slate Flow & the Shared Slate AI Agents Framework.
 *
 * Covers:
 * 1. Structured workflow graph validation (DAG cycle check, code-injection rejection, safe condition evaluator)
 * 2. End-to-End Document Upload -> Verify -> Human Approval Gate -> Authorized Post-Approval Processing
 * 3. Rejection branch routing & unauthorized approver blocking
 * 4. Step retries (transient recovery, exhausted failure, and manual retry without replaying completed steps)
 * 5. Duplicate execution prevention (run-level idempotency key & step-level replay prevention)
 * 6. Shared Slate AI Agents (all 7 initial agents, central tool authorization layer, limits & approval policies)
 * 7. Migration 0010 & 0011 RLS/idempotency constraints & Express fail-closed route security
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INITIAL_SLATE_AGENTS } from '../lib/agents/catalog';
import { buildAgentPolicyContext, executeGovernedAgentRun } from '../lib/agents/executor';
import type { AgentRecord } from '../lib/agents/types';
import { defaultModelRegistry } from '../lib/ai/models';
import { createDefaultToolRegistry, type ToolExecutionContext } from '../lib/ai/tools';
import { BUILTIN_FLOW_TEMPLATES, FLAGSHIP_DOCUMENT_WORKFLOW_KEY, getFlowTemplateByKey } from '../lib/flow/templates';
import type { FlowGraphDefinition } from '../lib/flow/types';
import { evaluateStructuredCondition, validateFlowGraph } from '../lib/flow/validator';
import {
  FlowAsyncWorker,
  InMemoryFlowStorageAdapter,
  type FlowActionRunner,
  type FlowWorkerAuthContext,
} from '../lib/flow/worker';
import { createApiApp } from '../server/app';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG_ID = '22222222-2222-4222-8222-222222222222';
const WS_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const APPROVER_ID = '55555555-5555-4555-8555-555555555555';

const memberAuth: FlowWorkerAuthContext = {
  organizationId: ORG_ID,
  workspaceId: WS_ID,
  userId: USER_ID,
  userName: 'Alex Operator',
  userRoleKey: 'member',
  permissions: ['org.read', 'vault.read', 'verify.read', 'flow.read', 'flow.run'],
};

const approverAuth: FlowWorkerAuthContext = {
  organizationId: ORG_ID,
  workspaceId: WS_ID,
  userId: APPROVER_ID,
  userName: 'Jordan Controller',
  userRoleKey: 'analyst',
  permissions: ['org.read', 'vault.read', 'verify.read', 'verify.decide', 'flow.read', 'flow.run', 'flow.manage'],
};

function seedPublishedWorkflow(
  storage: InMemoryFlowStorageAdapter,
  graph: FlowGraphDefinition,
  workflowId = 'wf-flagship-1',
) {
  const versionId = `${workflowId}-v1`;
  const now = new Date().toISOString();
  const validation = validateFlowGraph(graph).result;

  storage.workflows.set(workflowId, {
    id: workflowId,
    organizationId: ORG_ID,
    workspaceId: WS_ID,
    key: 'doc-verify-approve-process',
    name: 'Document Upload -> Verify -> Approval -> Process',
    description: 'Flagship governed document workflow',
    category: 'document_processing',
    status: 'published',
    currentDraftVersion: 1,
    publishedVersion: 1,
    publishedVersionId: versionId,
    templateKey: FLAGSHIP_DOCUMENT_WORKFLOW_KEY,
    createdAt: now,
    updatedAt: now,
  });

  storage.versions.set(versionId, {
    id: versionId,
    workflowId,
    organizationId: ORG_ID,
    workspaceId: WS_ID,
    versionNumber: 1,
    status: 'published',
    graph,
    validationSummary: validation,
    changeNote: 'Initial published version',
    publishedAt: now,
    publishedBy: APPROVER_ID,
    createdAt: now,
  });

  return { workflowId, versionId };
}

describe('Slate Flow — Structured Graph Validation & Safe Condition Evaluator', () => {
  it('validates all built-in workflow templates as acyclic DAGs', () => {
    expect(BUILTIN_FLOW_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      const { result, graph } = validateFlowGraph(tpl.graph);
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
      expect(graph).not.toBeNull();
      expect(result.hasApprovalGate).toBe(true);
    }
  });

  it('rejects cyclic graphs, arbitrary JavaScript/code fields, and malformed edges', () => {
    const cyclicGraph: FlowGraphDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: 't1', type: 'trigger', label: 'Start', position: { x: 0, y: 0 }, config: { triggerKind: 'manual_trigger' } },
        { id: 'a1', type: 'action', label: 'Step 1', position: { x: 200, y: 0 }, config: { actionKind: 'create_workspace_task' } },
        { id: 'a2', type: 'action', label: 'Step 2', position: { x: 400, y: 0 }, config: { actionKind: 'create_workspace_task' } },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'a1', conditionHandle: 'default' },
        { id: 'e2', source: 'a1', target: 'a2', conditionHandle: 'default' },
        { id: 'e3', source: 'a2', target: 'a1', conditionHandle: 'default' },
      ],
    };
    const cyclicRes = validateFlowGraph(cyclicGraph);
    expect(cyclicRes.result.valid).toBe(false);
    expect(cyclicRes.result.errors.some((e) => /cycle/i.test(e))).toBe(true);

    // Reject arbitrary JS/code injection fields
    const codeInjected = {
      schemaVersion: 1,
      nodes: [
        {
          id: 't1',
          type: 'trigger',
          label: 'Start',
          position: { x: 0, y: 0 },
          config: { triggerKind: 'manual_trigger', script: 'process.exit(1)' },
        },
      ],
      edges: [],
    };
    const codeRes = validateFlowGraph(codeInjected);
    expect(codeRes.result.valid).toBe(false);
    expect(codeRes.result.errors[0]).toMatch(/arbitrary code field/i);
  });

  it('evaluates structured conditions safely and blocks prototype traversal', () => {
    const ctx = {
      verify: {
        requiresHumanReview: true,
        varianceAmount: 1450.5,
        overallResult: 'discrepancies_found',
      },
    };
    expect(
      evaluateStructuredCondition({ fieldPath: 'verify.requiresHumanReview', operator: 'is_true' }, ctx).matched,
    ).toBe(true);
    expect(
      evaluateStructuredCondition({ fieldPath: 'verify.varianceAmount', operator: 'gt', expectedValue: 1000 }, ctx).matched,
    ).toBe(true);
    expect(
      evaluateStructuredCondition({ fieldPath: 'verify.overallResult', operator: 'contains', expectedValue: 'discrepancies' }, ctx).matched,
    ).toBe(true);
    // Prototype pollution path must safely return undefined / false
    expect(
      evaluateStructuredCondition({ fieldPath: '__proto__.toString', operator: 'exists' }, ctx).matched,
    ).toBe(false);
  });
});

describe('Slate Flow — End-to-End Document -> Verify -> Approval Gate -> Authorized Processing', () => {
  it('pauses at the approval gate, blocks unauthorized approvers, and processes ONLY after authorized approval', async () => {
    const storage = new InMemoryFlowStorageAdapter();
    const flagship = getFlowTemplateByKey(FLAGSHIP_DOCUMENT_WORKFLOW_KEY)!;
    const { workflowId } = seedPublishedWorkflow(storage, flagship.graph);

    const executedActions: string[] = [];
    const runner: FlowActionRunner = {
      async executeAction({ node, config }) {
        executedActions.push(node.id);
        if (config.actionKind === 'vault_ingest_check') {
          return {
            contextPatch: { vault: { ready: true, sourceDocumentTitle: 'Invoice #INV-4410' } },
            output: { ready: true },
          };
        }
        if (config.actionKind === 'verify_invoice_vs_po') {
          return {
            contextPatch: {
              verify: {
                verifyJobId: 'verify-job-900',
                overallResult: 'discrepancies_found',
                requiresHumanReview: true,
                openForReviewCount: 2,
              },
            },
            output: { verifyJobId: 'verify-job-900', openForReviewCount: 2 },
          };
        }
        if (config.actionKind === 'process_approved_document') {
          return {
            contextPatch: { processed: { disposition: 'approved_for_payment' } },
            output: { disposition: 'approved_for_payment', ledgerPosted: true },
          };
        }
        return { output: { escalated: true } };
      },
    };

    const worker = new FlowAsyncWorker(storage, runner);

    // 1. Trigger document upload workflow
    const { run: initialRun, deduplicated } = await worker.enqueueWorkflowRun({
      workflowId,
      idempotencyKey: 'doc-inv-4410-po-882',
      triggerPayload: {
        sourceDocumentTitle: 'Invoice #INV-4410',
        targetDocumentTitle: 'PO #882',
      },
      auth: memberAuth,
      autoSchedule: false,
    });
    expect(deduplicated).toBe(false);

    // 2. Drain worker until it stops at the Approval Gate
    const pausedRun = await worker.drainRun(initialRun.id, memberAuth);
    expect(pausedRun.status).toBe('waiting_approval');
    expect(pausedRun.pendingApprovalId).toBeTruthy();

    // Verify pre-approval actions ran, and post-approval processing NEVER ran yet!
    expect(executedActions).toEqual(['action_vault_check', 'action_verify_docs']);
    expect(executedActions).not.toContain('action_process_approved');

    // 3. Unauthorized user (missing verify.decide) CANNOT approve the gate
    await expect(
      worker.submitApprovalDecision({
        approvalId: pausedRun.pendingApprovalId!,
        decision: 'approved',
        auth: memberAuth,
        autoSchedule: false,
      }),
    ).rejects.toMatchObject({ code: 'ACTION_FORBIDDEN' });

    // Confirm processing STILL has not executed
    expect(executedActions).not.toContain('action_process_approved');

    // 4. Authorized reviewer submits approval -> worker resumes cleanly
    const { approval, run: resumedRun } = await worker.submitApprovalDecision({
      approvalId: pausedRun.pendingApprovalId!,
      decision: 'approved',
      decisionNote: 'Verified variance approved by Finance Controller.',
      auth: approverAuth,
      autoSchedule: false,
    });
    expect(approval.status).toBe('approved');
    expect(resumedRun.status).toBe('running');

    const completedRun = await worker.drainRun(resumedRun.id, approverAuth);
    expect(completedRun.status).toBe('completed');

    // Verify step-level idempotency: earlier steps were NOT re-run; only process_approved_document ran!
    expect(executedActions).toEqual([
      'action_vault_check',
      'action_verify_docs',
      'action_process_approved',
    ]);

    const steps = await storage.listRunSteps(ORG_ID, completedRun.id);
    expect(steps.map((s) => `${s.nodeId}:${s.status}`)).toEqual([
      'trigger_doc_upload:completed',
      'action_vault_check:completed',
      'action_verify_docs:completed',
      'cond_needs_review:completed',
      'approval_finance_gate:completed',
      'action_process_approved:completed',
    ]);
  });

  it('routes to the rejected escalation branch and never executes approved processing on rejection', async () => {
    const storage = new InMemoryFlowStorageAdapter();
    const flagship = getFlowTemplateByKey(FLAGSHIP_DOCUMENT_WORKFLOW_KEY)!;
    const { workflowId } = seedPublishedWorkflow(storage, flagship.graph, 'wf-reject-1');

    const executed: string[] = [];
    const runner: FlowActionRunner = {
      async executeAction({ node, config }) {
        executed.push(node.id);
        if (config.actionKind === 'verify_invoice_vs_po') {
          return {
            contextPatch: { verify: { requiresHumanReview: true, overallResult: 'discrepancies_found' } },
            output: { discrepancies: 3 },
          };
        }
        return { output: { nodeId: node.id } };
      },
    };

    const worker = new FlowAsyncWorker(storage, runner);
    const { run } = await worker.enqueueWorkflowRun({
      workflowId,
      idempotencyKey: 'doc-reject-test-1',
      triggerPayload: { sourceDocumentTitle: 'Disputed Invoice #999' },
      auth: memberAuth,
      autoSchedule: false,
    });

    const paused = await worker.drainRun(run.id, memberAuth);
    expect(paused.status).toBe('waiting_approval');

    const { run: resumed } = await worker.submitApprovalDecision({
      approvalId: paused.pendingApprovalId!,
      decision: 'rejected',
      decisionNote: 'Unit price mismatch exceeds tolerance.',
      auth: approverAuth,
      autoSchedule: false,
    });

    const finished = await worker.drainRun(resumed.id, approverAuth);
    expect(finished.status).toBe('completed');
    expect(executed).toContain('action_escalate_rejected');
    expect(executed).not.toContain('action_process_approved');
  });
});

describe('Slate Flow — Retries, Failure Recording & Duplicate Execution Prevention', () => {
  it('automatically retries transient step failures and recovers without replaying earlier steps', async () => {
    const storage = new InMemoryFlowStorageAdapter();
    const graph: FlowGraphDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: 't1', type: 'trigger', label: 'Start', position: { x: 0, y: 0 }, config: { triggerKind: 'manual_trigger' } },
        { id: 'a1', type: 'action', label: 'Step 1 Stable', position: { x: 200, y: 0 }, config: { actionKind: 'vault_ingest_check', maxAttempts: 2, retryDelayMs: 0 } },
        { id: 'a2', type: 'action', label: 'Step 2 Flaky', position: { x: 400, y: 0 }, config: { actionKind: 'create_workspace_task', maxAttempts: 3, retryDelayMs: 0 } },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'a1', conditionHandle: 'default' },
        { id: 'e2', source: 'a1', target: 'a2', conditionHandle: 'default' },
      ],
    };
    const { workflowId } = seedPublishedWorkflow(storage, graph, 'wf-retry-auto');

    let step1Calls = 0;
    let step2Calls = 0;
    const runner: FlowActionRunner = {
      async executeAction({ node }) {
        if (node.id === 'a1') {
          step1Calls += 1;
          return { output: { ok: true } };
        }
        step2Calls += 1;
        if (step2Calls === 1) {
          throw new Error('Transient upstream timeout');
        }
        return { output: { recoveredOnAttempt: step2Calls } };
      },
    };

    const worker = new FlowAsyncWorker(storage, runner);
    const { run } = await worker.enqueueWorkflowRun({
      workflowId,
      idempotencyKey: 'retry-transient-1',
      triggerPayload: {},
      auth: memberAuth,
      autoSchedule: false,
    });

    const completed = await worker.drainRun(run.id, memberAuth);
    expect(completed.status).toBe('completed');
    expect(step1Calls).toBe(1);
    expect(step2Calls).toBe(2);

    const step2 = await storage.getRunStepByNode(ORG_ID, completed.id, 'a2');
    expect(step2?.attemptCount).toBe(2);
    expect(step2?.status).toBe('completed');
  });

  it('records terminal failure after exhausting retries and allows manual retry from the failed step', async () => {
    const storage = new InMemoryFlowStorageAdapter();
    const graph: FlowGraphDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: 't1', type: 'trigger', label: 'Start', position: { x: 0, y: 0 }, config: { triggerKind: 'manual_trigger' } },
        { id: 'a1', type: 'action', label: 'Pre-step', position: { x: 200, y: 0 }, config: { actionKind: 'vault_ingest_check', maxAttempts: 1, retryDelayMs: 0 } },
        { id: 'a2', type: 'action', label: 'External Action', position: { x: 400, y: 0 }, config: { actionKind: 'create_workspace_task', maxAttempts: 2, retryDelayMs: 0 } },
      ],
      edges: [
        { id: 'e1', source: 't1', target: 'a1', conditionHandle: 'default' },
        { id: 'e2', source: 'a1', target: 'a2', conditionHandle: 'default' },
      ],
    };
    const { workflowId } = seedPublishedWorkflow(storage, graph, 'wf-retry-manual');

    let shouldFail = true;
    let preStepCalls = 0;
    const runner: FlowActionRunner = {
      async executeAction({ node }) {
        if (node.id === 'a1') {
          preStepCalls += 1;
          return { output: { pre: true } };
        }
        if (shouldFail) {
          throw new Error('Service unavailable');
        }
        return { output: { recoveredAfterManualRetry: true } };
      },
    };

    const worker = new FlowAsyncWorker(storage, runner);
    const { run } = await worker.enqueueWorkflowRun({
      workflowId,
      idempotencyKey: 'retry-manual-1',
      triggerPayload: {},
      auth: memberAuth,
      autoSchedule: false,
    });

    const failedRun = await worker.drainRun(run.id, memberAuth);
    expect(failedRun.status).toBe('failed');
    expect(failedRun.errorMessage).toContain('Service unavailable');
    expect(preStepCalls).toBe(1);

    // Fix fault and trigger manual retry
    shouldFail = false;
    const retried = await worker.retryFailedRun({
      runId: failedRun.id,
      auth: memberAuth,
      autoSchedule: false,
    });
    expect(retried.attemptCount).toBe(2);

    const recovered = await worker.drainRun(retried.id, memberAuth);
    expect(recovered.status).toBe('completed');
    // Step 1 must NOT have been replayed during manual retry!
    expect(preStepCalls).toBe(1);
  });

  it('prevents duplicate executions when the same idempotency key is submitted twice & blocks cross-tenant access', async () => {
    const storage = new InMemoryFlowStorageAdapter();
    const graph: FlowGraphDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: 't1', type: 'trigger', label: 'Start', position: { x: 0, y: 0 }, config: { triggerKind: 'manual_trigger' } },
        { id: 'a1', type: 'action', label: 'Run Once', position: { x: 200, y: 0 }, config: { actionKind: 'create_workspace_task', maxAttempts: 1, retryDelayMs: 0 } },
      ],
      edges: [{ id: 'e1', source: 't1', target: 'a1', conditionHandle: 'default' }],
    };
    const { workflowId } = seedPublishedWorkflow(storage, graph, 'wf-idempotent');

    let execCount = 0;
    const runner: FlowActionRunner = {
      async executeAction() {
        execCount += 1;
        return { output: { execCount } };
      },
    };

    const worker = new FlowAsyncWorker(storage, runner);

    const first = await worker.enqueueWorkflowRun({
      workflowId,
      idempotencyKey: 'unique-invoice-batch-001',
      triggerPayload: {},
      auth: memberAuth,
      autoSchedule: false,
    });
    expect(first.deduplicated).toBe(false);
    await worker.drainRun(first.run.id, memberAuth);

    const second = await worker.enqueueWorkflowRun({
      workflowId,
      idempotencyKey: 'unique-invoice-batch-001',
      triggerPayload: {},
      auth: memberAuth,
      autoSchedule: false,
    });
    expect(second.deduplicated).toBe(true);
    expect(second.run.id).toBe(first.run.id);
    expect(execCount).toBe(1);

    // Cross-tenant isolation check
    await expect(
      worker.enqueueWorkflowRun({
        workflowId,
        idempotencyKey: 'cross-tenant-attempt',
        triggerPayload: {},
        auth: { ...memberAuth, organizationId: OTHER_ORG_ID },
        autoSchedule: false,
      }),
    ).rejects.toThrow(/not found/i);
  });
});

describe('Shared Slate AI Agents Framework & Central Tool Authorization Layer', () => {
  it('defines all 7 required initial agents with valid Gemini models, tools, limits, and policies', () => {
    const keys = INITIAL_SLATE_AGENTS.map((a) => a.key);
    expect(keys).toEqual([
      'research_agent',
      'knowledge_agent',
      'operations_agent',
      'finance_agent',
      'verification_agent',
      'reporting_agent',
      'monitoring_agent',
    ]);

    const registry = createDefaultToolRegistry();
    for (const spec of INITIAL_SLATE_AGENTS) {
      expect(spec.objective.length).toBeGreaterThanOrEqual(20);
      expect(() => defaultModelRegistry.get(spec.modelConfig.modelId)).not.toThrow();
      expect(spec.allowedTools.length).toBeGreaterThan(0);
      for (const toolName of spec.allowedTools) {
        expect(registry.has(toolName)).toBe(true);
      }
      expect(spec.executionLimits.maxStepsPerRun).toBeGreaterThan(0);
      expect(spec.executionLimits.maxToolCallsPerRun).toBeGreaterThan(0);
      expect(spec.executionLimits.maxTokensPerRun).toBeGreaterThanOrEqual(1000);
      expect(spec.approvalPolicy.requireApprovalForSensitiveTools).toBe(true);
    }
  });

  it('enforces tool allowlist, caller RBAC, Vault knowledge scope, and sensitive-action approval gates', async () => {
    const registry = createDefaultToolRegistry();
    const reportingSpec = INITIAL_SLATE_AGENTS.find((a) => a.key === 'reporting_agent')!;
    const reportingAgent: AgentRecord = {
      id: 'agent-reporting-1',
      organizationId: ORG_ID,
      workspaceId: WS_ID,
      ...reportingSpec,
      isEnabled: true,
      isSystemDefault: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const policy = buildAgentPolicyContext(reportingAgent);

    // 1. Tool outside agent allowlist -> strictly DENIED
    const deniedTool = registry.evaluateAuthorization({
      toolName: 'triage_priority_alert',
      rawArgs: { alertId: ORG_ID, status: 'resolved' },
      callerPermissions: ['signal.triage', 'pulse.read', 'pulse.manage'],
      policy,
    });
    expect(deniedTool.status).toBe('denied');
    expect(deniedTool.reason).toMatch(/not permitted/i);

    // 2. Vault search denied for agent with canSearchVault=false
    const deniedVault = registry.evaluateAuthorization({
      toolName: 'search_vault_knowledge',
      rawArgs: { query: 'invoices' },
      callerPermissions: ['vault.read'],
      policy: {
        ...policy,
        agentAllowedTools: ['search_vault_knowledge'],
        allowedModules: ['vault'],
      },
    });
    expect(deniedVault.status).toBe('denied');
    expect(deniedVault.reason).toMatch(/search Slate Vault/i);

    // 3. Caller missing requiredPermission -> DENIED
    const missingPerm = registry.evaluateAuthorization({
      toolName: 'publish_briefing_note',
      rawArgs: { headline: 'Weekly Digest', summary: 'Summary of Q4 KPIs and risk signals.' },
      callerPermissions: ['pulse.read'], // missing pulse.manage
      policy,
    });
    expect(missingPerm.status).toBe('denied');
    expect(missingPerm.reason).toMatch(/pulse\.manage/i);

    // 4. Sensitive write tool WITHOUT verified human approval -> gated in pending_approval
    const gated = registry.evaluateAuthorization({
      toolName: 'publish_briefing_note',
      rawArgs: { headline: 'Weekly Digest', summary: 'Summary of Q4 KPIs and risk signals.' },
      callerPermissions: ['pulse.read', 'pulse.manage'],
      policy,
    });
    expect(gated.status).toBe('pending_approval');
    expect(gated.requiresApproval).toBe(true);

    // 5. Same sensitive tool WITH server-verified explicit approval -> AUTHORIZED
    const approved = registry.evaluateAuthorization({
      toolName: 'publish_briefing_note',
      rawArgs: { headline: 'Weekly Digest', summary: 'Summary of Q4 KPIs and risk signals.' },
      callerPermissions: ['pulse.read', 'pulse.manage'],
      policy: { ...policy, explicitApprovalVerified: true, approvedByUserId: APPROVER_ID },
    });
    expect(approved.status).toBe('authorized');
    expect(approved.authorized).toBe(true);
  });

  it('enforces execution limits (maxRunsPerHour) and logs tool authorization outcomes during governed runs', async () => {
    const financeSpec = INITIAL_SLATE_AGENTS.find((a) => a.key === 'finance_agent')!;
    const financeAgent: AgentRecord = {
      id: 'agent-finance-1',
      organizationId: ORG_ID,
      workspaceId: WS_ID,
      ...financeSpec,
      isEnabled: true,
      isSystemDefault: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const dummyCtx = {
      supabase: null as unknown as ToolExecutionContext['supabase'],
      organizationId: ORG_ID,
      workspaceId: WS_ID,
      userId: APPROVER_ID,
      userName: 'Jordan Controller',
      userRoleKey: 'analyst',
      permissions: ['verify.read', 'verify.decide', 'flow.run', 'pulse.read'],
    };

    // Hourly cap exceeded -> status limit_exceeded
    const limited = await executeGovernedAgentRun({
      agent: financeAgent,
      goal: 'Review Q4 vendor variances',
      ctx: dummyCtx,
      ephemeral: true,
      recentRunsLastHourOverride: financeAgent.executionLimits.maxRunsPerHour,
    });
    expect(limited.run.status).toBe('limit_exceeded');
    expect(limited.run.errorCode).toBe('RATE_LIMITED');

    // Attempt sensitive tool + disallowed tool in governed run -> neither executes directly!
    const governed = await executeGovernedAgentRun({
      agent: financeAgent,
      goal: 'Process invoice and triage alert',
      ctx: dummyCtx,
      ephemeral: true,
      recentRunsLastHourOverride: 0,
      requestedToolCalls: [
        {
          toolName: 'record_processed_document',
          title: 'Post Invoice #4410',
          summary: 'Authorize AP ledger posting',
          arguments: {
            documentTitle: 'Invoice #4410',
            disposition: 'approved_for_payment',
            summary: 'Ready for payment posting',
          },
        },
        {
          toolName: 'triage_priority_alert',
          title: 'Disallowed alert mutation',
          summary: 'Attempt out-of-scope alert change',
          arguments: { alertId: ORG_ID, status: 'resolved' },
        },
      ],
    });

    expect(governed.run.status).toBe('waiting_approval');
    expect(governed.toolCalls).toHaveLength(2);
    expect(governed.toolCalls[0].authorizationStatus).toBe('pending_approval');
    expect(governed.toolCalls[0].executionStatus).toBe('pending_approval');
    expect(governed.toolCalls[1].authorizationStatus).toBe('denied');
    expect(governed.toolCalls[1].executionStatus).toBe('skipped');
  });
});

describe('Migrations 0010 & 0011 RLS Audit & Express API Fail-Closed Security', () => {
  let baseUrl = '';
  let server: ReturnType<ReturnType<typeof createApiApp>['listen']> | null = null;

  beforeAll(async () => {
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server!.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  it('enables RLS and enforces DB-level idempotency constraints in Migrations 0010 and 0011', () => {
    const mig10 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261129001000_slate_agents_tables.sql'),
      'utf8',
    );
    const mig11 = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/20261129001100_slate_flow_tables.sql'),
      'utf8',
    );

    for (const table of ['ai_agents', 'ai_agent_runs', 'ai_agent_tool_calls']) {
      expect(mig10).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }
    for (const table of [
      'flow_workflows',
      'flow_workflow_versions',
      'flow_runs',
      'flow_run_steps',
      'flow_approvals',
    ]) {
      expect(mig11).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }
    expect(mig11).toContain('UNIQUE (organization_id, workflow_id, idempotency_key)');
    expect(mig11).toContain('UNIQUE (run_id, node_id)');
    expect(mig11).toContain("public.has_org_permission(organization_id, 'verify.decide')");
  });

  it('blocks unauthenticated/unconfigured access to /api/agents and /api/flow endpoints (fail-closed)', async () => {
    const resAgents = await fetch(`${baseUrl}/api/agents`);
    expect([401, 503]).toContain(resAgents.status);

    const resFlow = await fetch(`${baseUrl}/api/flow/workspace`);
    expect([401, 503]).toContain(resFlow.status);

    const resExec = await fetch(`${baseUrl}/api/flow/workflows/${ORG_ID}/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Slate-Requested-With': 'fetch' },
      body: JSON.stringify({ triggerPayload: {} }),
    });
    expect([401, 503]).toContain(resExec.status);
  });
});
