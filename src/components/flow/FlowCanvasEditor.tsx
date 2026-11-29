/**
 * Interactive Visual Node-Based Workflow Editor for Slate Flow.
 *
 * Features:
 * - Explicit node palette: Trigger, Action, Condition, Approval Gate (zero arbitrary JS)
 * - Draggable node positioning on an SVG + HTML canvas
 * - Curved directional connectors with branch handles (`default`, `true`, `false`, `approved`, `rejected`)
 * - Live structured graph validation (`validateFlowGraph`)
 * - Node configuration inspector & edge connection manager
 */

import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Link2,
  PlayCircle,
  Plus,
  ShieldAlert,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  FlowActionConfig,
  FlowActionKind,
  FlowApprovalConfig,
  FlowConditionConfig,
  FlowConditionOperator,
  FlowEdgeConditionHandle,
  FlowGraphDefinition,
  FlowNode,
  FlowNodeType,
  FlowTriggerConfig,
} from '../../../lib/flow/types';
import { validateFlowGraph } from '../../../lib/flow/validator';

const NODE_WIDTH = 204;
const NODE_HEIGHT = 78;

function nodeAccentStyles(type: FlowNodeType, selected: boolean): string {
  const ring = selected ? 'ring-2 ring-[#86BC25]' : '';
  switch (type) {
    case 'trigger':
      return `border-emerald-500/70 bg-white dark:bg-[#14191F] ${ring}`;
    case 'action':
      return `border-zinc-300 dark:border-zinc-700 bg-white dark:bg-[#14191F] ${ring}`;
    case 'condition':
      return `border-amber-500/70 bg-white dark:bg-[#14191F] ${ring}`;
    case 'approval':
      return `border-[#86BC25] bg-white dark:bg-[#14191F] ${ring}`;
  }
}

function NodeIcon({ type }: { type: FlowNodeType }) {
  switch (type) {
    case 'trigger':
      return <PlayCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" aria-hidden="true" />;
    case 'action':
      return <Zap className="h-4 w-4 text-zinc-600 dark:text-zinc-300 shrink-0" aria-hidden="true" />;
    case 'condition':
      return <GitBranch className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />;
    case 'approval':
      return <ShieldAlert className="h-4 w-4 text-[#4B6E10] dark:text-[#86BC25] shrink-0" aria-hidden="true" />;
  }
}

export function FlowCanvasEditor({
  graph,
  readOnly,
  onChange,
}: {
  graph: FlowGraphDefinition;
  readOnly: boolean;
  onChange: (next: FlowGraphDefinition) => void;
}) {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(graph.nodes[0]?.id ?? null);
  const [connectTargetId, setConnectTargetId] = useState<string>('');
  const [connectHandle, setConnectHandle] = useState<FlowEdgeConditionHandle>('default');

  const dragRef = useRef<{
    nodeId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const validation = useMemo(() => validateFlowGraph(graph).result, [graph]);
  const selectedNode = graph.nodes.find((n) => n.id === selectedNodeId) ?? null;

  const canvasWidth = useMemo(() => {
    const maxX = graph.nodes.reduce((acc, n) => Math.max(acc, n.position.x), 900);
    return Math.max(1180, maxX + NODE_WIDTH + 120);
  }, [graph.nodes]);

  const canvasHeight = useMemo(() => {
    const maxY = graph.nodes.reduce((acc, n) => Math.max(acc, n.position.y), 320);
    return Math.max(380, maxY + NODE_HEIGHT + 100);
  }, [graph.nodes]);

  const handlePointerDownNode = (e: React.PointerEvent, node: FlowNode) => {
    e.stopPropagation();
    setSelectedNodeId(node.id);
    if (readOnly) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      nodeId: node.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: node.position.x,
      origY: node.position.y,
    };
  };

  const handlePointerMoveNode = (e: React.PointerEvent) => {
    if (!dragRef.current || readOnly) return;
    const { nodeId, startClientX, startClientY, origX, origY } = dragRef.current;
    const nextX = Math.max(16, Math.round(origX + (e.clientX - startClientX)));
    const nextY = Math.max(16, Math.round(origY + (e.clientY - startClientY)));
    onChange({
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === nodeId ? { ...n, position: { x: nextX, y: nextY } } : n,
      ),
    });
  };

  const handlePointerUpNode = () => {
    dragRef.current = null;
  };

  const handleAddNode = (type: FlowNodeType) => {
    if (readOnly) return;
    const suffix = `${Date.now().toString(36).slice(-4)}`;
    const id = `${type}_${suffix}`;
    const maxX = graph.nodes.reduce((acc, n) => Math.max(acc, n.position.x), 40);
    const pos = { x: Math.min(maxX + 220, 1400), y: 120 + (graph.nodes.length % 3) * 70 };

    let newNode: FlowNode;
    if (type === 'trigger') {
      newNode = {
        id,
        type: 'trigger',
        label: 'Document Trigger',
        position: pos,
        config: { triggerKind: 'document_uploaded_trigger' },
      };
    } else if (type === 'condition') {
      newNode = {
        id,
        type: 'condition',
        label: 'Condition Check',
        position: pos,
        config: {
          fieldPath: 'verify.requiresHumanReview',
          operator: 'is_true',
        },
      };
    } else if (type === 'approval') {
      newNode = {
        id,
        type: 'approval',
        label: 'Human Approval Gate',
        position: pos,
        config: {
          title: 'Authorize workflow continuation',
          summaryTemplate: 'Review verification outputs before downstream processing executes.',
          requiredPermission: 'verify.decide',
        },
      };
    } else {
      newNode = {
        id,
        type: 'action',
        label: 'Workspace Task Action',
        position: pos,
        config: {
          actionKind: 'create_workspace_task',
          taskTitleTemplate: 'Follow up on Slate Flow run',
          taskPriority: 'medium',
          maxAttempts: 3,
        },
      };
    }

    onChange({ ...graph, nodes: [...graph.nodes, newNode] });
    setSelectedNodeId(newNode.id);
  };

  const handleDeleteNode = (nodeId: string) => {
    if (readOnly) return;
    const nextNodes = graph.nodes.filter((n) => n.id !== nodeId);
    const nextEdges = graph.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    onChange({ ...graph, nodes: nextNodes, edges: nextEdges });
    setSelectedNodeId(nextNodes[0]?.id ?? null);
  };

  const handleUpdateSelectedNode = (updater: (node: FlowNode) => FlowNode) => {
    if (readOnly || !selectedNode) return;
    onChange({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === selectedNode.id ? updater(n) : n)),
    });
  };

  const handleAddEdge = () => {
    if (readOnly || !selectedNode || !connectTargetId || selectedNode.id === connectTargetId) return;
    const handle: FlowEdgeConditionHandle =
      selectedNode.type === 'condition'
        ? connectHandle === 'true' || connectHandle === 'false'
          ? connectHandle
          : 'true'
        : selectedNode.type === 'approval'
          ? connectHandle === 'approved' || connectHandle === 'rejected'
            ? connectHandle
            : 'approved'
          : 'default';

    const newEdge = {
      id: `edge_${Date.now().toString(36).slice(-5)}`,
      source: selectedNode.id,
      target: connectTargetId,
      conditionHandle: handle,
      label: handle === 'default' ? undefined : handle,
    };
    onChange({ ...graph, edges: [...graph.edges, newEdge] });
    setConnectTargetId('');
  };

  const handleDeleteEdge = (edgeId: string) => {
    if (readOnly) return;
    onChange({ ...graph, edges: graph.edges.filter((e) => e.id !== edgeId) });
  };

  const outgoingEdges = selectedNode
    ? graph.edges.filter((e) => e.source === selectedNode.id)
    : [];

  return (
    <div className="space-y-4">
      {/* Node Palette & Live Validation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#13161B]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400 mr-1">
            Add Node:
          </span>
          {(
            [
              ['trigger', 'Trigger'],
              ['action', 'Action'],
              ['condition', 'Condition'],
              ['approval', 'Approval Gate'],
            ] as const
          ).map(([type, label]) => (
            <button
              key={type}
              type="button"
              disabled={readOnly}
              onClick={() => handleAddNode(type)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-2.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          {validation.valid ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-[#4B6E10] dark:text-[#86BC25]">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              Valid DAG ({validation.nodeCount} nodes, {validation.edgeCount} connections)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-400">
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              {validation.errors.length} validation error(s)
            </span>
          )}
        </div>
      </div>

      {!validation.valid && (
        <div className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          <ul className="list-disc pl-4 space-y-1">
            {validation.errors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Main Editor Grid: Interactive Canvas + Node Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Scrollable Interactive Node Graph Canvas */}
        <div className="xl:col-span-8 overflow-auto rounded-lg border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-[#0D1014]">
          <div
            className="relative select-none"
            style={{
              width: `${canvasWidth}px`,
              height: `${canvasHeight}px`,
              backgroundImage:
                'radial-gradient(circle, rgba(161,161,170,0.22) 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          >
            {/* SVG Directional Edges Layer */}
            <svg
              className="pointer-events-none absolute inset-0"
              width={canvasWidth}
              height={canvasHeight}
            >
              <defs>
                <marker
                  id="slate-flow-arrow"
                  markerWidth="8"
                  markerHeight="8"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" fill="#71717A" />
                </marker>
                <marker
                  id="slate-flow-arrow-approved"
                  markerWidth="8"
                  markerHeight="8"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" fill="#86BC25" />
                </marker>
                <marker
                  id="slate-flow-arrow-rejected"
                  markerWidth="8"
                  markerHeight="8"
                  refX="7"
                  refY="4"
                  orient="auto"
                >
                  <path d="M 0 0 L 8 4 L 0 8 z" fill="#DC2626" />
                </marker>
              </defs>

              {graph.edges.map((edge) => {
                const src = graph.nodes.find((n) => n.id === edge.source);
                const dst = graph.nodes.find((n) => n.id === edge.target);
                if (!src || !dst) return null;

                const x1 = src.position.x + NODE_WIDTH;
                const y1 = src.position.y + NODE_HEIGHT / 2;
                const x2 = dst.position.x;
                const y2 = dst.position.y + NODE_HEIGHT / 2;
                const dx = Math.max(40, Math.abs(x2 - x1) * 0.45);
                const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

                const stroke =
                  edge.conditionHandle === 'approved' || edge.conditionHandle === 'true'
                    ? '#86BC25'
                    : edge.conditionHandle === 'rejected'
                      ? '#DC2626'
                      : '#71717A';

                const marker =
                  edge.conditionHandle === 'approved' || edge.conditionHandle === 'true'
                    ? 'url(#slate-flow-arrow-approved)'
                    : edge.conditionHandle === 'rejected'
                      ? 'url(#slate-flow-arrow-rejected)'
                      : 'url(#slate-flow-arrow)';

                const midX = (x1 + x2) / 2;
                const midY = (y1 + y2) / 2 - 8;

                return (
                  <g key={edge.id}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={stroke}
                      strokeWidth={2}
                      markerEnd={marker}
                    />
                    {(edge.label || edge.conditionHandle !== 'default') && (
                      <text
                        x={midX}
                        y={midY}
                        textAnchor="middle"
                        className="fill-zinc-600 dark:fill-zinc-300 font-mono text-[10px]"
                      >
                        {edge.label || edge.conditionHandle}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Interactive Nodes Layer */}
            {graph.nodes.map((node) => {
              const selected = node.id === selectedNodeId;
              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  onPointerDown={(e) => handlePointerDownNode(e, node)}
                  onPointerMove={handlePointerMoveNode}
                  onPointerUp={handlePointerUpNode}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelectedNodeId(node.id);
                  }}
                  style={{
                    left: `${node.position.x}px`,
                    top: `${node.position.y}px`,
                    width: `${NODE_WIDTH}px`,
                    minHeight: `${NODE_HEIGHT}px`,
                  }}
                  className={`absolute rounded-lg border px-3 py-2.5 text-left transition-shadow ${
                    readOnly ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
                  } ${nodeAccentStyles(node.type, selected)}`}
                >
                  <div className="flex items-center gap-2">
                    <NodeIcon type={node.type} />
                    <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                      {node.type}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                    {node.label}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                    {node.type === 'action' && 'actionKind' in node.config
                      ? node.config.actionKind
                      : node.type === 'condition' && 'fieldPath' in node.config
                        ? `${node.config.fieldPath} (${node.config.operator})`
                        : node.type === 'approval' && 'requiredPermission' in node.config
                          ? `Gate: ${node.config.requiredPermission}`
                          : 'triggerKind' in node.config
                            ? node.config.triggerKind
                            : node.id}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Node Inspector & Edge Builder */}
        <div className="xl:col-span-4 rounded-lg border border-zinc-200 bg-white p-4 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
          {selectedNode ? (
            <>
              <div className="flex items-center justify-between border-b border-zinc-200 pb-3 dark:border-zinc-800">
                <div className="flex items-center gap-2 min-w-0">
                  <NodeIcon type={selectedNode.type} />
                  <h3 className="truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Node Inspector
                  </h3>
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => handleDeleteNode(selectedNode.id)}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                )}
              </div>

              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Label
                  </label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={selectedNode.label}
                    onChange={(e) =>
                      handleUpdateSelectedNode((n) => ({ ...n, label: e.target.value }))
                    }
                    className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                {/* Type-specific structured config */}
                {selectedNode.type === 'trigger' && (
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Trigger Type
                    </label>
                    <select
                      disabled={readOnly}
                      value={(selectedNode.config as FlowTriggerConfig).triggerKind}
                      onChange={(e) =>
                        handleUpdateSelectedNode((n) => ({
                          ...n,
                          config: {
                            ...(n.config as FlowTriggerConfig),
                            triggerKind: e.target.value as FlowTriggerConfig['triggerKind'],
                          },
                        }))
                      }
                      className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="document_uploaded_trigger">Document Uploaded Trigger</option>
                      <option value="manual_trigger">Manual Trigger</option>
                    </select>
                  </div>
                )}

                {selectedNode.type === 'action' && (
                  <>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Structured Action Kind
                      </label>
                      <select
                        disabled={readOnly}
                        value={(selectedNode.config as FlowActionConfig).actionKind}
                        onChange={(e) =>
                          handleUpdateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...(n.config as FlowActionConfig),
                              actionKind: e.target.value as FlowActionKind,
                            },
                          }))
                        }
                        className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="vault_ingest_check">Vault Document Readiness Check</option>
                        <option value="verify_invoice_vs_po">Verify Invoice vs. Purchase Order</option>
                        <option value="run_ai_agent">Invoke Governed AI Agent</option>
                        <option value="process_approved_document">Process Approved Document (AP)</option>
                        <option value="escalate_rejected_document">Escalate Rejected Document</option>
                        <option value="create_workspace_task">Create Workspace Task</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                          Max Retries
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          disabled={readOnly}
                          value={(selectedNode.config as FlowActionConfig).maxAttempts ?? 3}
                          onChange={(e) =>
                            handleUpdateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...(n.config as FlowActionConfig),
                                maxAttempts: Number(e.target.value),
                              },
                            }))
                          }
                          className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </div>
                      <label className="mt-5 inline-flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={Boolean(
                            (selectedNode.config as FlowActionConfig).requiresPriorApproval,
                          )}
                          onChange={(e) =>
                            handleUpdateSelectedNode((n) => ({
                              ...n,
                              config: {
                                ...(n.config as FlowActionConfig),
                                requiresPriorApproval: e.target.checked,
                              },
                            }))
                          }
                          className="accent-[#86BC25]"
                        />
                        Require prior approval
                      </label>
                    </div>
                  </>
                )}

                {selectedNode.type === 'condition' && (
                  <>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Context Field Path (No JS Eval)
                      </label>
                      <input
                        type="text"
                        disabled={readOnly}
                        value={(selectedNode.config as FlowConditionConfig).fieldPath}
                        onChange={(e) =>
                          handleUpdateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...(n.config as FlowConditionConfig),
                              fieldPath: e.target.value,
                            },
                          }))
                        }
                        placeholder="verify.requiresHumanReview"
                        className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Comparator Operator
                      </label>
                      <select
                        disabled={readOnly}
                        value={(selectedNode.config as FlowConditionConfig).operator}
                        onChange={(e) =>
                          handleUpdateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...(n.config as FlowConditionConfig),
                              operator: e.target.value as FlowConditionOperator,
                            },
                          }))
                        }
                        className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="is_true">is_true</option>
                        <option value="is_false">is_false</option>
                        <option value="exists">exists</option>
                        <option value="equals">equals</option>
                        <option value="not_equals">not_equals</option>
                        <option value="gt">gt (&gt;)</option>
                        <option value="gte">gte (&gt;=)</option>
                        <option value="lt">lt (&lt;)</option>
                        <option value="contains">contains</option>
                      </select>
                    </div>
                  </>
                )}

                {selectedNode.type === 'approval' && (
                  <>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Approval Gate Title
                      </label>
                      <input
                        type="text"
                        disabled={readOnly}
                        value={(selectedNode.config as FlowApprovalConfig).title}
                        onChange={(e) =>
                          handleUpdateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...(n.config as FlowApprovalConfig),
                              title: e.target.value,
                            },
                          }))
                        }
                        className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Required Approver Permission
                      </label>
                      <select
                        disabled={readOnly}
                        value={(selectedNode.config as FlowApprovalConfig).requiredPermission}
                        onChange={(e) =>
                          handleUpdateSelectedNode((n) => ({
                            ...n,
                            config: {
                              ...(n.config as FlowApprovalConfig),
                              requiredPermission: e.target
                                .value as FlowApprovalConfig['requiredPermission'],
                            },
                          }))
                        }
                        className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="verify.decide">verify.decide</option>
                        <option value="flow.manage">flow.manage</option>
                        <option value="org.manage">org.manage</option>
                      </select>
                    </div>
                  </>
                )}

                {/* Outgoing Connections Manager */}
                <div className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Outgoing Connections ({outgoingEdges.length})
                  </p>
                  {outgoingEdges.map((edge) => {
                    const target = graph.nodes.find((n) => n.id === edge.target);
                    return (
                      <div
                        key={edge.id}
                        className="flex items-center justify-between gap-2 rounded border border-zinc-200 px-2.5 py-1.5 text-xs dark:border-zinc-800"
                      >
                        <span className="truncate">
                          <span className="font-mono text-[10px] uppercase text-zinc-500">
                            [{edge.conditionHandle}]
                          </span>{' '}
                          {target?.label ?? edge.target}
                        </span>
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => handleDeleteEdge(edge.id)}
                            className="text-red-600 hover:underline text-[11px]"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {!readOnly && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <select
                        value={connectTargetId}
                        onChange={(e) => setConnectTargetId(e.target.value)}
                        className="h-8 flex-1 min-w-[110px] rounded-md border border-zinc-300 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <option value="">Connect to node...</option>
                        {graph.nodes
                          .filter((n) => n.id !== selectedNode.id && n.type !== 'trigger')
                          .map((n) => (
                            <option key={n.id} value={n.id}>
                              {n.label}
                            </option>
                          ))}
                      </select>

                      {(selectedNode.type === 'condition' || selectedNode.type === 'approval') && (
                        <select
                          value={connectHandle}
                          onChange={(e) =>
                            setConnectHandle(e.target.value as FlowEdgeConditionHandle)
                          }
                          className="h-8 w-24 rounded-md border border-zinc-300 bg-white px-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                        >
                          {selectedNode.type === 'condition' ? (
                            <>
                              <option value="true">true</option>
                              <option value="false">false</option>
                            </>
                          ) : (
                            <>
                              <option value="approved">approved</option>
                              <option value="rejected">rejected</option>
                            </>
                          )}
                        </select>
                      )}

                      <button
                        type="button"
                        disabled={!connectTargetId}
                        onClick={handleAddEdge}
                        className="inline-flex h-8 items-center rounded-md bg-[#0C0E12] px-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-800 dark:text-[#86BC25] whitespace-nowrap shrink-0"
                      >
                        Connect
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Click any node on the canvas to inspect its configuration and connections.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
