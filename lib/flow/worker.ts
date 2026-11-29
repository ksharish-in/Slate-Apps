/**
 * Reliable Asynchronous Step-by-Step Workflow Worker Engine (Server-Only).
 *
 * Architecture guarantees:
 * 1. Retrieves authorized jobs scoped strictly by tenant (`organizationId`, `workspaceId`).
 * 2. Validates workflow + published version ownership before EVERY step.
 * 3. Executes ONE step at a time and persists step state transitions cleanly.
 * 4. Retries transient step failures up to `maxAttempts` with backoff, and supports manual retry of failed runs.
 * 5. Enforces idempotency at BOTH run level (`(organizationId, workflowId, idempotencyKey)`) and step level
 *    (already-completed steps are never re-executed on resume or retry).
 * 6. Stops cleanly at Approval Gates (`waiting_approval`), creates an audited approval record, and
 *    NEVER executes downstream nodes before an authorized human decision.
 * 7. Resumes cleanly along the exact matching branch (`approved` or `rejected`) upon authorized decision.
 * 8. Records structured errors cleanly without crashing the Node process.
 */

import crypto from 'node:crypto';
import { AiCoreError } from '../ai/errors';
import type {
  FlowActionConfig,
  FlowApprovalConfig,
  FlowApprovalRecord,
  FlowConditionConfig,
  FlowGraphDefinition,
  FlowNode,
  FlowRunRecord,
  FlowRunStepRecord,
  FlowTriggerKind,
  FlowWorkflowRecord,
  FlowWorkflowVersionRecord,
} from './types';
import {
  evaluateStructuredCondition,
  interpolateSafeTemplate,
  validateFlowGraph,
} from './validator';

export interface FlowWorkerAuthContext {
  organizationId: string;
  workspaceId: string;
  userId: string;
  userName: string;
  userRoleKey: string;
  permissions: ReadonlyArray<string>;
}

export interface FlowActionExecutionOutput {
  contextPatch?: Record<string, unknown>;
  output: Record<string, unknown>;
}

export interface FlowActionRunner {
  executeAction(params: {
    node: FlowNode;
    config: FlowActionConfig;
    run: FlowRunRecord;
    step: FlowRunStepRecord;
    context: Record<string, unknown>;
    auth: FlowWorkerAuthContext;
  }): Promise<FlowActionExecutionOutput>;
}

export interface FlowStorageAdapter {
  getWorkflow(organizationId: string, workspaceId: string, workflowId: string): Promise<FlowWorkflowRecord | null>;
  getWorkflowVersion(
    organizationId: string,
    workspaceId: string,
    versionId: string,
  ): Promise<FlowWorkflowVersionRecord | null>;
  findRunByIdempotencyKey(
    organizationId: string,
    workflowId: string,
    idempotencyKey: string,
  ): Promise<FlowRunRecord | null>;
  createRun(input: {
    workflowId: string;
    workflowVersionId: string;
    organizationId: string;
    workspaceId: string;
    idempotencyKey: string;
    triggerType: FlowTriggerKind;
    triggerPayload: Record<string, unknown>;
    context: Record<string, unknown>;
    currentNodeId: string;
    triggeredBy: string;
    triggeredByName: string;
    maxRetries: number;
  }): Promise<FlowRunRecord>;
  getRun(organizationId: string, workspaceId: string, runId: string): Promise<FlowRunRecord | null>;
  updateRun(
    organizationId: string,
    runId: string,
    patch: Partial<{
      context: Record<string, unknown>;
      status: FlowRunRecord['status'];
      currentNodeId: string | null;
      pendingApprovalId: string | null;
      attemptCount: number;
      errorMessage: string | null;
      startedAt: string | null;
      completedAt: string | null;
    }>,
  ): Promise<FlowRunRecord>;
  listRunSteps(organizationId: string, runId: string): Promise<FlowRunStepRecord[]>;
  getRunStepByNode(
    organizationId: string,
    runId: string,
    nodeId: string,
  ): Promise<FlowRunStepRecord | null>;
  upsertRunStep(input: {
    runId: string;
    workflowId: string;
    organizationId: string;
    workspaceId: string;
    nodeId: string;
    nodeType: FlowNode['type'];
    nodeLabel: string;
    sequenceNumber: number;
    status: FlowRunStepRecord['status'];
    attemptCount: number;
    maxAttempts: number;
    idempotencyToken: string;
    input: Record<string, unknown>;
    output?: Record<string, unknown> | null;
    branchTaken?: string | null;
    errorMessage?: string | null;
    nextRetryAt?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }): Promise<FlowRunStepRecord>;
  createApproval(input: {
    runId: string;
    stepId: string;
    workflowId: string;
    organizationId: string;
    workspaceId: string;
    nodeId: string;
    title: string;
    summary: string;
    requiredPermission: string;
    requestedBy: string | null;
    requestedByName: string;
  }): Promise<FlowApprovalRecord>;
  getApproval(
    organizationId: string,
    workspaceId: string,
    approvalId: string,
  ): Promise<FlowApprovalRecord | null>;
  listRunApprovals(organizationId: string, runId: string): Promise<FlowApprovalRecord[]>;
  updateApprovalDecision(params: {
    organizationId: string;
    approvalId: string;
    decision: 'approved' | 'rejected';
    decidedBy: string;
    decidedByName: string;
    decisionNote: string | null;
  }): Promise<FlowApprovalRecord>;
}

export class FlowAsyncWorker {
  private readonly inFlightRuns = new Set<string>();
  private readonly activeRunPromises = new Map<string, Promise<FlowRunRecord>>();

  constructor(
    private readonly storage: FlowStorageAdapter,
    private readonly actionRunner: FlowActionRunner,
  ) {}

  /**
   * Starts a workflow run against a published version with strict idempotency deduplication.
   * If a run already exists for (organizationId, workflowId, idempotencyKey), returns it without re-running.
   */
  async enqueueWorkflowRun(params: {
    workflowId: string;
    idempotencyKey: string;
    triggerPayload: Record<string, unknown>;
    auth: FlowWorkerAuthContext;
    autoSchedule?: boolean;
  }): Promise<{ run: FlowRunRecord; deduplicated: boolean }> {
    const { auth, workflowId } = params;
    const cleanKey = params.idempotencyKey.trim();
    if (cleanKey.length < 3 || cleanKey.length > 160) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Idempotency key must be between 3 and 160 characters.',
        publicMessage: 'Provide a valid idempotency key (3–160 characters).',
      });
    }

    // 1. Validate workflow ownership & published status
    const workflow = await this.storage.getWorkflow(auth.organizationId, auth.workspaceId, workflowId);
    if (!workflow) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Workflow not found in active workspace.',
        publicMessage: 'The selected workflow was not found in this workspace.',
      });
    }
    if (!workflow.publishedVersionId || workflow.status !== 'published') {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Workflow must be published before execution.',
        publicMessage: 'Publish a valid workflow version before executing runs.',
      });
    }

    // 2. Duplicate execution prevention (idempotency check)
    const existing = await this.storage.findRunByIdempotencyKey(
      auth.organizationId,
      workflow.id,
      cleanKey,
    );
    if (existing) {
      return { run: existing, deduplicated: true };
    }

    // 3. Validate published version ownership & graph integrity
    const version = await this.storage.getWorkflowVersion(
      auth.organizationId,
      auth.workspaceId,
      workflow.publishedVersionId,
    );
    if (!version || version.workflowId !== workflow.id) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Published workflow version not found or mismatched ownership.',
      });
    }

    const { result: validation, graph } = validateFlowGraph(version.graph);
    if (!validation.valid || !graph || !validation.triggerNodeId) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: `Published workflow graph is invalid: ${validation.errors.join(' ')}`,
      });
    }

    const triggerNode = graph.nodes.find((n) => n.id === validation.triggerNodeId)!;
    const triggerKind: FlowTriggerKind =
      triggerNode.type === 'trigger' && 'triggerKind' in triggerNode.config
        ? triggerNode.config.triggerKind
        : 'manual_trigger';

    const initialContext: Record<string, unknown> = {
      trigger: { ...params.triggerPayload },
      approval: { approved: false, status: 'not_requested' },
      steps: {},
    };

    const run = await this.storage.createRun({
      workflowId: workflow.id,
      workflowVersionId: version.id,
      organizationId: auth.organizationId,
      workspaceId: auth.workspaceId,
      idempotencyKey: cleanKey,
      triggerType: triggerKind,
      triggerPayload: params.triggerPayload,
      context: initialContext,
      currentNodeId: triggerNode.id,
      triggeredBy: auth.userId,
      triggeredByName: auth.userName,
      maxRetries: 3,
    });

    if (params.autoSchedule !== false) {
      this.scheduleAsyncProcessing(run.id, auth);
    }

    return { run, deduplicated: false };
  }

  /**
   * Schedules asynchronous background step-by-step execution without blocking the HTTP request.
   */
  scheduleAsyncProcessing(runId: string, auth: FlowWorkerAuthContext): void {
    if (this.inFlightRuns.has(runId)) return;
    setImmediate(() => {
      void this.drainRun(runId, auth);
    });
  }

  /**
   * Processes steps one at a time until the run finishes (`completed`), pauses (`waiting_approval`),
   * or terminates (`failed` / `cancelled`). Safe against concurrent execution on the same runId.
   */
  async drainRun(runId: string, auth: FlowWorkerAuthContext): Promise<FlowRunRecord> {
    const existingPromise = this.activeRunPromises.get(runId);
    if (existingPromise) {
      return existingPromise;
    }

    const promise = (async () => {
      this.inFlightRuns.add(runId);
      try {
        let safetyCounter = 0;
        const maxTransitions = 80;
        let currentRun = await this.storage.getRun(auth.organizationId, auth.workspaceId, runId);
        if (!currentRun) {
          throw new AiCoreError({
            code: 'VALIDATION_ERROR',
            message: 'Workflow run not found or unauthorized.',
          });
        }

        while (
          (currentRun.status === 'queued' || currentRun.status === 'running') &&
          currentRun.currentNodeId &&
          safetyCounter < maxTransitions
        ) {
          safetyCounter += 1;
          currentRun = await this.executeNextStep(runId, auth);
        }

        return currentRun;
      } finally {
        this.inFlightRuns.delete(runId);
        this.activeRunPromises.delete(runId);
      }
    })();

    this.activeRunPromises.set(runId, promise);
    return promise;
  }

  /**
   * Executes ONE step atomically, validates ownership, handles step-level idempotency,
   * retries on failure, pauses on approval gates, and advances `currentNodeId`.
   */
  async executeNextStep(runId: string, auth: FlowWorkerAuthContext): Promise<FlowRunRecord> {
    const run = await this.storage.getRun(auth.organizationId, auth.workspaceId, runId);
    if (!run) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Workflow run not found in active workspace.',
      });
    }

    if (run.status !== 'queued' && run.status !== 'running') {
      return run;
    }

    // Validate workflow & version ownership on EVERY step
    const workflow = await this.storage.getWorkflow(
      auth.organizationId,
      auth.workspaceId,
      run.workflowId,
    );
    const version = await this.storage.getWorkflowVersion(
      auth.organizationId,
      auth.workspaceId,
      run.workflowVersionId,
    );

    if (
      !workflow ||
      !version ||
      workflow.organizationId !== run.organizationId ||
      workflow.workspaceId !== run.workspaceId ||
      version.workflowId !== workflow.id
    ) {
      return this.storage.updateRun(auth.organizationId, run.id, {
        status: 'failed',
        errorMessage: 'Workflow ownership validation failed before step execution.',
        completedAt: new Date().toISOString(),
      });
    }

    const graph = version.graph as FlowGraphDefinition;
    const nodeId = run.currentNodeId;
    if (!nodeId) {
      return this.storage.updateRun(auth.organizationId, run.id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
      });
    }

    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node) {
      return this.storage.updateRun(auth.organizationId, run.id, {
        status: 'failed',
        errorMessage: `Workflow node "${nodeId}" not found in version ${version.versionNumber}.`,
        completedAt: new Date().toISOString(),
      });
    }

    // Mark run running if queued
    let activeRun = run;
    if (activeRun.status === 'queued') {
      activeRun = await this.storage.updateRun(auth.organizationId, run.id, {
        status: 'running',
        startedAt: activeRun.startedAt ?? new Date().toISOString(),
        errorMessage: null,
      });
    }

    const existingSteps = await this.storage.listRunSteps(auth.organizationId, run.id);
    const existingStep = existingSteps.find((s) => s.nodeId === node.id) ?? null;

    // Step-level idempotency: never re-execute an already-completed step!
    if (existingStep && existingStep.status === 'completed') {
      const nextNodeId = resolveNextNodeId(graph, node.id, existingStep.branchTaken ?? 'default');
      if (!nextNodeId) {
        return this.storage.updateRun(auth.organizationId, run.id, {
          status: 'completed',
          currentNodeId: null,
          completedAt: new Date().toISOString(),
        });
      }
      return this.storage.updateRun(auth.organizationId, run.id, {
        currentNodeId: nextNodeId,
      });
    }

    const maxAttempts =
      node.type === 'action' && 'maxAttempts' in node.config && node.config.maxAttempts
        ? node.config.maxAttempts
        : 1;
    const retryDelayMs =
      node.type === 'action' && 'retryDelayMs' in node.config && node.config.retryDelayMs !== undefined
        ? node.config.retryDelayMs
        : 20;

    const sequenceNumber = existingStep ? existingStep.sequenceNumber : existingSteps.length + 1;
    const attemptCount = (existingStep?.attemptCount ?? 0) + 1;
    const stepToken = `${run.id}:${node.id}`;
    const stepStartedAt = existingStep?.startedAt ?? new Date().toISOString();

    let step = await this.storage.upsertRunStep({
      runId: run.id,
      workflowId: workflow.id,
      organizationId: auth.organizationId,
      workspaceId: auth.workspaceId,
      nodeId: node.id,
      nodeType: node.type,
      nodeLabel: node.label,
      sequenceNumber,
      status: 'running',
      attemptCount,
      maxAttempts,
      idempotencyToken: stepToken,
      input: {
        nodeConfig: node.config,
        contextSnapshot: activeRun.context,
      },
      startedAt: stepStartedAt,
      errorMessage: null,
    });

    try {
      // ----------------------------------------------------------------------
      // Case 1: Trigger Node
      // ----------------------------------------------------------------------
      if (node.type === 'trigger') {
        const output = {
          triggeredAt: new Date().toISOString(),
          payload: activeRun.triggerPayload,
        };
        await this.storage.upsertRunStep({
          ...stepToUpsert(step),
          status: 'completed',
          output,
          branchTaken: 'default',
          completedAt: new Date().toISOString(),
        });

        const nextContext = mergeStepOutput(activeRun.context, node.id, output);
        const nextNodeId = resolveNextNodeId(graph, node.id, 'default');
        return this.advanceRun(auth.organizationId, activeRun.id, nextContext, nextNodeId);
      }

      // ----------------------------------------------------------------------
      // Case 2: Condition Node (Safe Structured Evaluator — Zero JS Eval)
      // ----------------------------------------------------------------------
      if (node.type === 'condition') {
        const cfg = node.config as FlowConditionConfig;
        const evalRes = evaluateStructuredCondition(cfg, activeRun.context);
        const branch = evalRes.matched ? 'true' : 'false';
        const output = {
          fieldPath: cfg.fieldPath,
          operator: cfg.operator,
          expectedValue: cfg.expectedValue ?? null,
          actualValue: evalRes.actualValue ?? null,
          matched: evalRes.matched,
          branchTaken: branch,
        };

        await this.storage.upsertRunStep({
          ...stepToUpsert(step),
          status: 'completed',
          output,
          branchTaken: branch,
          completedAt: new Date().toISOString(),
        });

        const nextContext = mergeStepOutput(activeRun.context, node.id, output);
        const nextNodeId = resolveNextNodeId(graph, node.id, branch);
        return this.advanceRun(auth.organizationId, activeRun.id, nextContext, nextNodeId);
      }

      // ----------------------------------------------------------------------
      // Case 3: Approval Gate Node — STOP cleanly & await authorized decision
      // ----------------------------------------------------------------------
      if (node.type === 'approval') {
        const cfg = node.config as FlowApprovalConfig;
        const title = interpolateSafeTemplate(cfg.title, activeRun.context).slice(0, 220);
        const summary = interpolateSafeTemplate(cfg.summaryTemplate, activeRun.context).slice(0, 800);

        step = await this.storage.upsertRunStep({
          ...stepToUpsert(step),
          status: 'waiting_approval',
          output: {
            approvalRequested: true,
            requiredPermission: cfg.requiredPermission,
            title,
          },
        });

        const approval = await this.storage.createApproval({
          runId: activeRun.id,
          stepId: step.id,
          workflowId: workflow.id,
          organizationId: auth.organizationId,
          workspaceId: auth.workspaceId,
          nodeId: node.id,
          title: title || `Approval required: ${node.label}`,
          summary: summary || 'Human approval is required before workflow processing can continue.',
          requiredPermission: cfg.requiredPermission,
          requestedBy: activeRun.triggeredBy,
          requestedByName: activeRun.triggeredByName,
        });

        const nextContext = {
          ...activeRun.context,
          approval: {
            approvalId: approval.id,
            status: 'pending',
            approved: false,
            requiredPermission: cfg.requiredPermission,
          },
        };

        return this.storage.updateRun(auth.organizationId, activeRun.id, {
          status: 'waiting_approval',
          currentNodeId: node.id,
          pendingApprovalId: approval.id,
          context: nextContext,
        });
      }

      // ----------------------------------------------------------------------
      // Case 4: Action Node (Governed Execution with Approval Guard + Retries)
      // ----------------------------------------------------------------------
      const actionConfig = node.config as FlowActionConfig;

      // Hard enforcement: post-approval processing actions CANNOT run without verified prior approval!
      if (actionConfig.requiresPriorApproval) {
        const approvalState = activeRun.context.approval as
          | { approved?: boolean; decidedBy?: string }
          | undefined;
        if (!approvalState?.approved || !approvalState?.decidedBy) {
          throw new AiCoreError({
            code: 'ACTION_FORBIDDEN',
            message: `Action "${node.label}" requires verified human approval before execution.`,
          });
        }
      }

      const actionResult = await this.actionRunner.executeAction({
        node,
        config: actionConfig,
        run: activeRun,
        step,
        context: activeRun.context,
        auth,
      });

      await this.storage.upsertRunStep({
        ...stepToUpsert(step),
        status: 'completed',
        output: actionResult.output,
        branchTaken: 'default',
        errorMessage: null,
        completedAt: new Date().toISOString(),
      });

      let nextContext = mergeStepOutput(activeRun.context, node.id, actionResult.output);
      if (actionResult.contextPatch) {
        nextContext = { ...nextContext, ...actionResult.contextPatch };
      }

      const nextNodeId = resolveNextNodeId(graph, node.id, 'default');
      return this.advanceRun(auth.organizationId, activeRun.id, nextContext, nextNodeId);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Step execution failed.';
      const isNonRetryable =
        err instanceof AiCoreError &&
        (err.code === 'ACTION_FORBIDDEN' || err.code === 'VALIDATION_ERROR');

      if (!isNonRetryable && attemptCount < maxAttempts) {
        const backoffMs = Math.min(2000, retryDelayMs * attemptCount);
        const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
        await this.storage.upsertRunStep({
          ...stepToUpsert(step),
          status: 'retrying',
          errorMessage,
          nextRetryAt,
        });

        if (backoffMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
        }

        // Keep run running on the same nodeId so the next loop iteration retries cleanly
        return this.storage.updateRun(auth.organizationId, activeRun.id, {
          status: 'running',
          currentNodeId: node.id,
          errorMessage: `Retrying "${node.label}" (attempt ${attemptCount}/${maxAttempts}): ${errorMessage}`,
        });
      }

      await this.storage.upsertRunStep({
        ...stepToUpsert(step),
        status: 'failed',
        errorMessage,
        completedAt: new Date().toISOString(),
      });

      return this.storage.updateRun(auth.organizationId, activeRun.id, {
        status: 'failed',
        currentNodeId: node.id,
        errorMessage: `Step "${node.label}" failed after ${attemptCount} attempt(s): ${errorMessage}`,
        completedAt: new Date().toISOString(),
      });
    }
  }

  /**
   * Records an authorized human decision at an Approval Gate and resumes workflow execution
   * strictly along the `approved` or `rejected` branch.
   */
  async submitApprovalDecision(params: {
    approvalId: string;
    decision: 'approved' | 'rejected';
    decisionNote?: string | null;
    auth: FlowWorkerAuthContext;
    autoSchedule?: boolean;
  }): Promise<{ approval: FlowApprovalRecord; run: FlowRunRecord }> {
    const { auth, approvalId, decision } = params;
    const approval = await this.storage.getApproval(
      auth.organizationId,
      auth.workspaceId,
      approvalId,
    );
    if (!approval) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Approval gate record not found in active workspace.',
        publicMessage: 'Workflow approval request was not found.',
      });
    }

    if (approval.status !== 'pending') {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: `Approval "${approval.id}" has already been decided (${approval.status}).`,
        publicMessage: `This approval gate was already ${approval.status}.`,
      });
    }

    // Server-side RBAC check against the approval gate's requiredPermission
    const requiredPerm = approval.requiredPermission || 'verify.decide';
    if (!auth.permissions.includes(requiredPerm) && !auth.permissions.includes('org.manage')) {
      throw new AiCoreError({
        code: 'ACTION_FORBIDDEN',
        message: `Caller lacks required approval permission "${requiredPerm}".`,
        publicMessage: `Your role does not have permission ("${requiredPerm}") to decide this approval gate.`,
      });
    }

    const run = await this.storage.getRun(auth.organizationId, auth.workspaceId, approval.runId);
    if (!run || run.status !== 'waiting_approval') {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Associated workflow run is not waiting for approval.',
      });
    }

    const version = await this.storage.getWorkflowVersion(
      auth.organizationId,
      auth.workspaceId,
      run.workflowVersionId,
    );
    if (!version) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Workflow version snapshot not found.',
      });
    }

    const updatedApproval = await this.storage.updateApprovalDecision({
      organizationId: auth.organizationId,
      approvalId: approval.id,
      decision,
      decidedBy: auth.userId,
      decidedByName: auth.userName,
      decisionNote: params.decisionNote ?? null,
    });

    const step = await this.storage.getRunStepByNode(
      auth.organizationId,
      run.id,
      approval.nodeId,
    );
    if (step) {
      await this.storage.upsertRunStep({
        ...stepToUpsert(step),
        status: 'completed',
        branchTaken: decision,
        output: {
          approvalId: updatedApproval.id,
          decision,
          decidedBy: auth.userId,
          decidedByName: auth.userName,
          decisionNote: updatedApproval.decisionNote,
          decidedAt: updatedApproval.decidedAt,
        },
        completedAt: new Date().toISOString(),
      });
    }

    const nextContext: Record<string, unknown> = {
      ...run.context,
      approval: {
        approvalId: updatedApproval.id,
        status: decision,
        approved: decision === 'approved',
        decidedBy: auth.userId,
        decidedByName: auth.userName,
        decisionNote: updatedApproval.decisionNote,
        decidedAt: updatedApproval.decidedAt,
      },
    };

    const nextNodeId = resolveNextNodeId(version.graph, approval.nodeId, decision);
    let updatedRun: FlowRunRecord;

    if (!nextNodeId) {
      updatedRun = await this.storage.updateRun(auth.organizationId, run.id, {
        status: 'completed',
        currentNodeId: null,
        pendingApprovalId: null,
        context: nextContext,
        completedAt: new Date().toISOString(),
      });
    } else {
      updatedRun = await this.storage.updateRun(auth.organizationId, run.id, {
        status: 'running',
        currentNodeId: nextNodeId,
        pendingApprovalId: null,
        context: nextContext,
      });

      if (params.autoSchedule !== false) {
        this.scheduleAsyncProcessing(updatedRun.id, auth);
      }
    }

    return { approval: updatedApproval, run: updatedRun };
  }

  /**
   * Manually retries a failed workflow run from the failed step without re-running completed steps.
   */
  async retryFailedRun(params: {
    runId: string;
    auth: FlowWorkerAuthContext;
    autoSchedule?: boolean;
  }): Promise<FlowRunRecord> {
    const { auth, runId } = params;
    const run = await this.storage.getRun(auth.organizationId, auth.workspaceId, runId);
    if (!run) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Workflow run not found.',
      });
    }
    if (run.status !== 'failed') {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: `Only failed runs can be retried (current status: ${run.status}).`,
        publicMessage: 'Only failed workflow runs can be retried.',
      });
    }
    if (!run.currentNodeId) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Failed run has no resumable step node.',
      });
    }

    const failedStep = await this.storage.getRunStepByNode(
      auth.organizationId,
      run.id,
      run.currentNodeId,
    );
    if (failedStep) {
      await this.storage.upsertRunStep({
        ...stepToUpsert(failedStep),
        status: 'pending',
        attemptCount: 0,
        errorMessage: null,
        completedAt: null,
      });
    }

    const resumed = await this.storage.updateRun(auth.organizationId, run.id, {
      status: 'running',
      attemptCount: run.attemptCount + 1,
      errorMessage: null,
      completedAt: null,
    });

    if (params.autoSchedule !== false) {
      this.scheduleAsyncProcessing(resumed.id, auth);
    }

    return resumed;
  }

  private async advanceRun(
    organizationId: string,
    runId: string,
    nextContext: Record<string, unknown>,
    nextNodeId: string | null,
  ): Promise<FlowRunRecord> {
    if (!nextNodeId) {
      return this.storage.updateRun(organizationId, runId, {
        context: nextContext,
        status: 'completed',
        currentNodeId: null,
        completedAt: new Date().toISOString(),
      });
    }

    return this.storage.updateRun(organizationId, runId, {
      context: nextContext,
      status: 'running',
      currentNodeId: nextNodeId,
    });
  }
}

function resolveNextNodeId(
  graph: FlowGraphDefinition,
  sourceNodeId: string,
  branch: string,
): string | null {
  const exact = graph.edges.find(
    (e) => e.source === sourceNodeId && e.conditionHandle === branch,
  );
  if (exact) return exact.target;
  if (branch === 'default') {
    const fallback = graph.edges.find((e) => e.source === sourceNodeId);
    return fallback?.target ?? null;
  }
  return null;
}

function mergeStepOutput(
  context: Record<string, unknown>,
  nodeId: string,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const prevSteps =
    context.steps && typeof context.steps === 'object' && !Array.isArray(context.steps)
      ? (context.steps as Record<string, unknown>)
      : {};
  return {
    ...context,
    steps: {
      ...prevSteps,
      [nodeId]: output,
    },
  };
}

function stepToUpsert(step: FlowRunStepRecord) {
  return {
    runId: step.runId,
    workflowId: step.workflowId,
    organizationId: step.organizationId,
    workspaceId: step.workspaceId,
    nodeId: step.nodeId,
    nodeType: step.nodeType,
    nodeLabel: step.nodeLabel,
    sequenceNumber: step.sequenceNumber,
    status: step.status,
    attemptCount: step.attemptCount,
    maxAttempts: step.maxAttempts,
    idempotencyToken: step.idempotencyToken,
    input: step.input,
    output: step.output,
    branchTaken: step.branchTaken,
    errorMessage: step.errorMessage,
    nextRetryAt: step.nextRetryAt,
    startedAt: step.startedAt,
    completedAt: step.completedAt,
  };
}

/**
 * Deterministic In-Memory Storage Adapter for automated tests of FlowAsyncWorker
 * (exercises the exact same worker, idempotency, retry, approval, and ownership logic).
 */
export class InMemoryFlowStorageAdapter implements FlowStorageAdapter {
  public workflows = new Map<string, FlowWorkflowRecord>();
  public versions = new Map<string, FlowWorkflowVersionRecord>();
  public runs = new Map<string, FlowRunRecord>();
  public steps = new Map<string, FlowRunStepRecord>();
  public approvals = new Map<string, FlowApprovalRecord>();

  async getWorkflow(organizationId: string, workspaceId: string, workflowId: string) {
    const wf = this.workflows.get(workflowId);
    if (!wf || wf.organizationId !== organizationId || wf.workspaceId !== workspaceId) return null;
    return wf;
  }

  async getWorkflowVersion(organizationId: string, workspaceId: string, versionId: string) {
    const v = this.versions.get(versionId);
    if (!v || v.organizationId !== organizationId || v.workspaceId !== workspaceId) return null;
    return v;
  }

  async findRunByIdempotencyKey(organizationId: string, workflowId: string, idempotencyKey: string) {
    for (const run of this.runs.values()) {
      if (
        run.organizationId === organizationId &&
        run.workflowId === workflowId &&
        run.idempotencyKey === idempotencyKey
      ) {
        return run;
      }
    }
    return null;
  }

  async createRun(input: Parameters<FlowStorageAdapter['createRun']>[0]): Promise<FlowRunRecord> {
    const now = new Date().toISOString();
    const record: FlowRunRecord = {
      id: crypto.randomUUID(),
      workflowId: input.workflowId,
      workflowVersionId: input.workflowVersionId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      idempotencyKey: input.idempotencyKey,
      triggerType: input.triggerType,
      triggerPayload: input.triggerPayload,
      context: input.context,
      status: 'queued',
      currentNodeId: input.currentNodeId,
      pendingApprovalId: null,
      attemptCount: 1,
      maxRetries: input.maxRetries,
      errorMessage: null,
      startedAt: null,
      completedAt: null,
      triggeredBy: input.triggeredBy,
      triggeredByName: input.triggeredByName,
      createdAt: now,
      updatedAt: now,
    };
    this.runs.set(record.id, record);
    return record;
  }

  async getRun(organizationId: string, workspaceId: string, runId: string) {
    const r = this.runs.get(runId);
    if (!r || r.organizationId !== organizationId || r.workspaceId !== workspaceId) return null;
    return r;
  }

  async updateRun(
    organizationId: string,
    runId: string,
    patch: Parameters<FlowStorageAdapter['updateRun']>[2],
  ): Promise<FlowRunRecord> {
    const existing = this.runs.get(runId);
    if (!existing || existing.organizationId !== organizationId) {
      throw new Error('Run not found');
    }
    const updated: FlowRunRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.runs.set(runId, updated);
    return updated;
  }

  async listRunSteps(organizationId: string, runId: string): Promise<FlowRunStepRecord[]> {
    return Array.from(this.steps.values())
      .filter((s) => s.organizationId === organizationId && s.runId === runId)
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  }

  async getRunStepByNode(organizationId: string, runId: string, nodeId: string) {
    return (
      Array.from(this.steps.values()).find(
        (s) => s.organizationId === organizationId && s.runId === runId && s.nodeId === nodeId,
      ) ?? null
    );
  }

  async upsertRunStep(
    input: Parameters<FlowStorageAdapter['upsertRunStep']>[0],
  ): Promise<FlowRunStepRecord> {
    const key = `${input.runId}:${input.nodeId}`;
    const existing = this.steps.get(key);
    const now = new Date().toISOString();
    const record: FlowRunStepRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      runId: input.runId,
      workflowId: input.workflowId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      nodeId: input.nodeId,
      nodeType: input.nodeType,
      nodeLabel: input.nodeLabel,
      sequenceNumber: input.sequenceNumber,
      status: input.status,
      attemptCount: input.attemptCount,
      maxAttempts: input.maxAttempts,
      idempotencyToken: input.idempotencyToken,
      input: input.input,
      output: input.output ?? null,
      branchTaken: input.branchTaken ?? null,
      errorMessage: input.errorMessage ?? null,
      nextRetryAt: input.nextRetryAt ?? null,
      startedAt: input.startedAt ?? existing?.startedAt ?? null,
      completedAt: input.completedAt ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.steps.set(key, record);
    return record;
  }

  async createApproval(
    input: Parameters<FlowStorageAdapter['createApproval']>[0],
  ): Promise<FlowApprovalRecord> {
    const now = new Date().toISOString();
    const record: FlowApprovalRecord = {
      id: crypto.randomUUID(),
      runId: input.runId,
      stepId: input.stepId,
      workflowId: input.workflowId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      nodeId: input.nodeId,
      title: input.title,
      summary: input.summary,
      requiredPermission: input.requiredPermission,
      status: 'pending',
      requestedBy: input.requestedBy,
      requestedByName: input.requestedByName,
      decidedBy: null,
      decidedByName: null,
      decisionNote: null,
      decidedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.approvals.set(record.id, record);
    return record;
  }

  async getApproval(organizationId: string, workspaceId: string, approvalId: string) {
    const a = this.approvals.get(approvalId);
    if (!a || a.organizationId !== organizationId || a.workspaceId !== workspaceId) return null;
    return a;
  }

  async listRunApprovals(organizationId: string, runId: string) {
    return Array.from(this.approvals.values()).filter(
      (a) => a.organizationId === organizationId && a.runId === runId,
    );
  }

  async updateApprovalDecision(params: {
    organizationId: string;
    approvalId: string;
    decision: 'approved' | 'rejected';
    decidedBy: string;
    decidedByName: string;
    decisionNote: string | null;
  }): Promise<FlowApprovalRecord> {
    const existing = this.approvals.get(params.approvalId);
    if (!existing || existing.organizationId !== params.organizationId) {
      throw new Error('Approval not found');
    }
    const updated: FlowApprovalRecord = {
      ...existing,
      status: params.decision,
      decidedBy: params.decidedBy,
      decidedByName: params.decidedByName,
      decisionNote: params.decisionNote,
      decidedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.approvals.set(params.approvalId, updated);
    return updated;
  }
}
