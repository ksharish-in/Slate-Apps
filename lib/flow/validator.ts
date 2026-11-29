/**
 * Strict Structured Workflow Graph Validator & Safe Condition Evaluator.
 *
 * Security invariants:
 * - Zero arbitrary user-provided JavaScript execution (no eval, Function, vm, or expression parsers).
 * - Explicit node types ('trigger' | 'action' | 'condition' | 'approval') with strict Zod configs.
 * - Rejects unknown/forbidden code fields (`script`, `code`, `eval`, `function`, `js`, `expression`).
 * - Enforces acyclic directed graph (DAG) with exactly 1 trigger node and valid branch handles.
 * - Safe dot-path property resolution blocking prototype pollution keys.
 */

import { z } from 'zod';
import type {
  FlowConditionConfig,
  FlowGraphDefinition,
  FlowGraphValidationResult,
  FlowNode,
} from './types';

const FORBIDDEN_CODE_KEYS = new Set([
  'script',
  'code',
  'js',
  'javascript',
  'eval',
  'function',
  'fn',
  'expression',
  'customcode',
  '__proto__',
  'constructor',
  'prototype',
]);

const nodeIdSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, 'Node ID must be alphanumeric with underscores or hyphens.');

const positionSchema = z
  .object({
    x: z.number().finite().min(-2000).max(5000),
    y: z.number().finite().min(-2000).max(5000),
  })
  .strict();

const triggerConfigSchema = z
  .object({
    triggerKind: z.enum(['manual_trigger', 'document_uploaded_trigger']),
    description: z.string().trim().max(300).optional(),
  })
  .strict();

const actionConfigSchema = z
  .object({
    actionKind: z.enum([
      'vault_ingest_check',
      'verify_invoice_vs_po',
      'run_ai_agent',
      'execute_authorized_tool',
      'process_approved_document',
      'create_workspace_task',
      'escalate_rejected_document',
    ]),
    agentKey: z.string().trim().min(2).max(80).optional(),
    agentGoalTemplate: z.string().trim().min(3).max(600).optional(),
    toolName: z.string().trim().min(2).max(80).optional(),
    toolArgs: z.record(z.string(), z.unknown()).optional(),
    taskTitleTemplate: z.string().trim().min(2).max(200).optional(),
    taskPriority: z.enum(['high', 'medium', 'low']).optional(),
    disposition: z
      .enum(['approved_for_payment', 'processed_and_archived', 'escalated_rejected'])
      .optional(),
    requiresPriorApproval: z.boolean().optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    retryDelayMs: z.number().int().min(0).max(60_000).optional(),
  })
  .strict();

const conditionConfigSchema = z
  .object({
    fieldPath: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[a-zA-Z][a-zA-Z0-9_.]*$/, 'Condition fieldPath must be a safe dotted identifier.'),
    operator: z.enum([
      'equals',
      'not_equals',
      'gt',
      'gte',
      'lt',
      'lte',
      'contains',
      'exists',
      'is_true',
      'is_false',
    ]),
    expectedValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  })
  .strict();

const approvalConfigSchema = z
  .object({
    title: z.string().trim().min(3).max(180),
    summaryTemplate: z.string().trim().min(5).max(800),
    requiredPermission: z.enum(['verify.decide', 'flow.manage', 'org.manage']).default('verify.decide'),
  })
  .strict();

const edgeSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    source: nodeIdSchema,
    target: nodeIdSchema,
    conditionHandle: z.enum(['default', 'true', 'false', 'approved', 'rejected']).default('default'),
    label: z.string().trim().max(80).optional(),
  })
  .strict();

function containsForbiddenCodeKeys(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = containsForbiddenCodeKeys(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_CODE_KEYS.has(key.toLowerCase())) {
      return key;
    }
    const nested = containsForbiddenCodeKeys(val, depth + 1);
    if (nested) return nested;
  }
  return null;
}

export function validateFlowGraph(rawGraph: unknown): {
  result: FlowGraphValidationResult;
  graph: FlowGraphDefinition | null;
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!rawGraph || typeof rawGraph !== 'object' || Array.isArray(rawGraph)) {
    return {
      graph: null,
      result: {
        valid: false,
        errors: ['Workflow definition must be a structured JSON object.'],
        warnings: [],
        nodeCount: 0,
        edgeCount: 0,
        triggerNodeId: null,
        hasApprovalGate: false,
      },
    };
  }

  // Block any arbitrary script/code fields anywhere in the payload
  const forbiddenKey = containsForbiddenCodeKeys(rawGraph);
  if (forbiddenKey) {
    return {
      graph: null,
      result: {
        valid: false,
        errors: [
          `Disallowed arbitrary code field "${forbiddenKey}" detected. Slate Flow only permits structured declarative node definitions.`,
        ],
        warnings: [],
        nodeCount: 0,
        edgeCount: 0,
        triggerNodeId: null,
        hasApprovalGate: false,
      },
    };
  }

  const candidate = rawGraph as Record<string, unknown>;
  if (candidate.schemaVersion !== 1) {
    errors.push('Workflow graph must specify schemaVersion: 1.');
  }

  const rawNodes = Array.isArray(candidate.nodes) ? candidate.nodes : null;
  const rawEdges = Array.isArray(candidate.edges) ? candidate.edges : null;

  if (!rawNodes || rawNodes.length === 0) {
    errors.push('Workflow must contain at least one node.');
  } else if (rawNodes.length > 40) {
    errors.push('Workflow exceeds maximum limit of 40 nodes.');
  }

  if (!rawEdges) {
    errors.push('Workflow must provide an edges array.');
  } else if (rawEdges.length > 80) {
    errors.push('Workflow exceeds maximum limit of 80 edges.');
  }

  const parsedNodes: FlowNode[] = [];
  const nodeMap = new Map<string, FlowNode>();

  if (rawNodes) {
    for (let i = 0; i < rawNodes.length; i++) {
      const rn = rawNodes[i] as Record<string, unknown>;
      if (!rn || typeof rn !== 'object') {
        errors.push(`Node at index ${i} is invalid.`);
        continue;
      }

      const idParsed = nodeIdSchema.safeParse(rn.id);
      if (!idParsed.success) {
        errors.push(`Node at index ${i}: invalid ID.`);
        continue;
      }
      const nodeId = idParsed.data;
      if (nodeMap.has(nodeId)) {
        errors.push(`Duplicate node ID "${nodeId}".`);
        continue;
      }

      const posParsed = positionSchema.safeParse(rn.position);
      if (!posParsed.success) {
        errors.push(`Node "${nodeId}": invalid x/y position.`);
        continue;
      }

      const label = typeof rn.label === 'string' ? rn.label.trim() : '';
      if (label.length < 2 || label.length > 100) {
        errors.push(`Node "${nodeId}": label must be 2–100 characters.`);
        continue;
      }

      const type = rn.type;
      if (type !== 'trigger' && type !== 'action' && type !== 'condition' && type !== 'approval') {
        errors.push(
          `Node "${nodeId}": unsupported node type "${String(type)}". Allowed types: trigger, action, condition, approval.`,
        );
        continue;
      }

      const configSchema =
        type === 'trigger'
          ? triggerConfigSchema
          : type === 'action'
            ? actionConfigSchema
            : type === 'condition'
              ? conditionConfigSchema
              : approvalConfigSchema;

      const configParsed = configSchema.safeParse(rn.config);
      if (!configParsed.success) {
        const msg = configParsed.error.issues
          .map((iss) => `${iss.path.join('.') || 'config'}: ${iss.message}`)
          .join('; ');
        errors.push(`Node "${nodeId}" (${type}) invalid config: ${msg}`);
        continue;
      }

      const node: FlowNode = {
        id: nodeId,
        type,
        label,
        description:
          typeof rn.description === 'string' ? rn.description.trim().slice(0, 260) : undefined,
        position: posParsed.data,
        config: configParsed.data,
      };
      parsedNodes.push(node);
      nodeMap.set(nodeId, node);
    }
  }

  // Trigger cardinality check
  const triggers = parsedNodes.filter((n) => n.type === 'trigger');
  if (triggers.length === 0) {
    errors.push('Workflow must include exactly one Trigger node.');
  } else if (triggers.length > 1) {
    errors.push(`Workflow has ${triggers.length} Trigger nodes; exactly one Trigger node is permitted.`);
  }

  const parsedEdges: FlowGraphDefinition['edges'] = [];
  const edgePairKeys = new Set<string>();
  const outgoing = new Map<string, FlowGraphDefinition['edges']>();
  const incomingCount = new Map<string, number>();

  for (const n of parsedNodes) {
    outgoing.set(n.id, []);
    incomingCount.set(n.id, 0);
  }

  if (rawEdges) {
    for (let i = 0; i < rawEdges.length; i++) {
      const parsed = edgeSchema.safeParse(rawEdges[i]);
      if (!parsed.success) {
        errors.push(`Edge at index ${i} is malformed.`);
        continue;
      }
      const edge = parsed.data;
      if (!nodeMap.has(edge.source)) {
        errors.push(`Edge "${edge.id}" references missing source node "${edge.source}".`);
        continue;
      }
      if (!nodeMap.has(edge.target)) {
        errors.push(`Edge "${edge.id}" references missing target node "${edge.target}".`);
        continue;
      }
      if (edge.source === edge.target) {
        errors.push(`Edge "${edge.id}" creates an illegal self-loop on node "${edge.source}".`);
        continue;
      }

      const targetNode = nodeMap.get(edge.target)!;
      if (targetNode.type === 'trigger') {
        errors.push(`Trigger node "${targetNode.id}" cannot have incoming connections.`);
        continue;
      }

      const sourceNode = nodeMap.get(edge.source)!;
      if (sourceNode.type === 'condition' && !['true', 'false'].includes(edge.conditionHandle)) {
        errors.push(
          `Condition node "${sourceNode.id}" outgoing edge "${edge.id}" must use handle "true" or "false".`,
        );
        continue;
      }
      if (sourceNode.type === 'approval' && !['approved', 'rejected'].includes(edge.conditionHandle)) {
        errors.push(
          `Approval node "${sourceNode.id}" outgoing edge "${edge.id}" must use handle "approved" or "rejected".`,
        );
        continue;
      }
      if (
        (sourceNode.type === 'trigger' || sourceNode.type === 'action') &&
        edge.conditionHandle !== 'default'
      ) {
        errors.push(
          `Node "${sourceNode.id}" (${sourceNode.type}) outgoing edge "${edge.id}" must use handle "default".`,
        );
        continue;
      }

      const dedupKey = `${edge.source}->${edge.target}:${edge.conditionHandle}`;
      if (edgePairKeys.has(dedupKey)) {
        errors.push(`Duplicate connection from "${edge.source}" to "${edge.target}".`);
        continue;
      }
      edgePairKeys.add(dedupKey);
      parsedEdges.push(edge);
      outgoing.get(edge.source)!.push(edge);
      incomingCount.set(edge.target, (incomingCount.get(edge.target) ?? 0) + 1);
    }
  }

  // Condition & Approval branching checks
  for (const node of parsedNodes) {
    const outs = outgoing.get(node.id) ?? [];
    if (node.type === 'condition') {
      const handles = new Set(outs.map((e) => e.conditionHandle));
      if (!handles.has('true') && !handles.has('false')) {
        errors.push(`Condition node "${node.label}" must connect at least a "true" or "false" branch.`);
      }
    }
    if (node.type === 'approval') {
      const handles = new Set(outs.map((e) => e.conditionHandle));
      if (!handles.has('approved')) {
        warnings.push(`Approval node "${node.label}" has no downstream "approved" branch.`);
      }
    }
  }

  // Cycle Detection (3-color DFS)
  const color = new Map<string, 0 | 1 | 2>();
  for (const n of parsedNodes) color.set(n.id, 0);
  let hasCycle = false;

  function dfs(nodeId: string): void {
    color.set(nodeId, 1);
    for (const edge of outgoing.get(nodeId) ?? []) {
      const nextColor = color.get(edge.target) ?? 0;
      if (nextColor === 1) {
        hasCycle = true;
        return;
      }
      if (nextColor === 0) {
        dfs(edge.target);
        if (hasCycle) return;
      }
    }
    color.set(nodeId, 2);
  }

  for (const n of parsedNodes) {
    if ((color.get(n.id) ?? 0) === 0) {
      dfs(n.id);
      if (hasCycle) break;
    }
  }
  if (hasCycle) {
    errors.push('Workflow graph contains a cycle. Slate Flow requires an acyclic directed graph (DAG).');
  }

  // Reachability check from trigger node
  const triggerNodeId = triggers.length === 1 ? triggers[0].id : null;
  if (triggerNodeId && errors.length === 0) {
    const visited = new Set<string>();
    const queue = [triggerNodeId];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current)) continue;
      visited.add(current);
      for (const edge of outgoing.get(current) ?? []) {
        if (!visited.has(edge.target)) queue.push(edge.target);
      }
    }
    const unreachable = parsedNodes.filter((n) => !visited.has(n.id));
    if (unreachable.length > 0) {
      warnings.push(
        `Unreachable node(s) from trigger: ${unreachable.map((n) => n.label).join(', ')}.`,
      );
    }
  }

  const hasApprovalGate = parsedNodes.some((n) => n.type === 'approval');
  const valid = errors.length === 0;

  return {
    graph: valid
      ? {
          schemaVersion: 1,
          nodes: parsedNodes,
          edges: parsedEdges,
        }
      : null,
    result: {
      valid,
      errors,
      warnings,
      nodeCount: parsedNodes.length,
      edgeCount: parsedEdges.length,
      triggerNodeId,
      hasApprovalGate,
    },
  };
}

/**
 * Safe dot-path reader over workflow execution context.
 * Strictly blocks prototype traversal keys (`__proto__`, `constructor`, `prototype`).
 */
export function resolveContextPath(context: Record<string, unknown>, fieldPath: string): unknown {
  const parts = fieldPath.split('.').filter(Boolean);
  let current: unknown = context;
  for (const part of parts) {
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') {
      return undefined;
    }
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/**
 * Safe, deterministic, code-free condition evaluator.
 */
export function evaluateStructuredCondition(
  config: FlowConditionConfig,
  context: Record<string, unknown>,
): { matched: boolean; actualValue: unknown } {
  const actual = resolveContextPath(context, config.fieldPath);
  const expected = config.expectedValue;

  switch (config.operator) {
    case 'exists':
      return { matched: actual !== undefined && actual !== null && actual !== '', actualValue: actual };
    case 'is_true':
      return { matched: actual === true || actual === 'true', actualValue: actual };
    case 'is_false':
      return { matched: actual === false || actual === 'false' || !actual, actualValue: actual };
    case 'equals':
      return { matched: actual === expected, actualValue: actual };
    case 'not_equals':
      return { matched: actual !== expected, actualValue: actual };
    case 'gt':
      return {
        matched: typeof actual === 'number' && typeof expected === 'number' && actual > expected,
        actualValue: actual,
      };
    case 'gte':
      return {
        matched: typeof actual === 'number' && typeof expected === 'number' && actual >= expected,
        actualValue: actual,
      };
    case 'lt':
      return {
        matched: typeof actual === 'number' && typeof expected === 'number' && actual < expected,
        actualValue: actual,
      };
    case 'lte':
      return {
        matched: typeof actual === 'number' && typeof expected === 'number' && actual <= expected,
        actualValue: actual,
      };
    case 'contains':
      if (typeof actual === 'string' && typeof expected === 'string') {
        return { matched: actual.toLowerCase().includes(expected.toLowerCase()), actualValue: actual };
      }
      if (Array.isArray(actual)) {
        return { matched: actual.includes(expected), actualValue: actual };
      }
      return { matched: false, actualValue: actual };
    default:
      return { matched: false, actualValue: actual };
  }
}

/**
 * Safe lightweight template interpolation (`{{trigger.documentTitle}}`) without eval.
 */
export function interpolateSafeTemplate(
  template: string,
  context: Record<string, unknown>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*\}\}/g, (_match, pathKey: string) => {
    const val = resolveContextPath(context, pathKey);
    if (val === null || val === undefined) return '';
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return String(val);
    }
    return JSON.stringify(val);
  });
}
