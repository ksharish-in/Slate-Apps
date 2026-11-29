/**
 * Slate Flow Enterprise Workspace.
 *
 * Unifies:
 * - Workflow Templates (including flagship Document Upload -> Verify -> Approval -> Process)
 * - Visual Node-Based Workflow Editor with Versioning & Publishing
 * - Idempotent Workflow Execution & Step-by-Step Retry Inspector
 * - Human Approval Gate Queue (gated by `verify.decide` / `org.manage`)
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  GitCommitHorizontal,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  UploadCloud,
  X,
  XCircle,
} from 'lucide-react';
import type {
  FlowGraphDefinition,
  FlowRunDetailPayload,
  FlowTemplateDefinition,
  FlowWorkflowDetailPayload,
  FlowWorkspacePayload,
} from '../../../lib/flow/types';
import type { VaultDocumentRecord } from '../../../lib/vault/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { formatRelativeTime } from '../widgets/CommandCenterWidgets';
import { FlowCanvasEditor } from './FlowCanvasEditor';

function runStatusTone(status: string): string {
  switch (status) {
    case 'completed':
    case 'published':
    case 'approved':
      return 'text-[#4B6E10] dark:text-[#86BC25]';
    case 'waiting_approval':
    case 'retrying':
    case 'running':
    case 'pending':
      return 'text-amber-700 dark:text-amber-400';
    case 'failed':
    case 'rejected':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-zinc-500 dark:text-zinc-400';
  }
}

export function SlateFlowWorkspace({
  organizationName,
  workspaceName,
  permissions,
  onWorkspaceMutated,
}: {
  organizationName: string;
  workspaceName: string;
  permissions: ReadonlyArray<string>;
  onWorkspaceMutated?: () => Promise<void>;
}) {
  const canManage = permissions.includes('flow.manage') || permissions.includes('org.manage');
  const canRun = permissions.includes('flow.run') || canManage;
  const canDecide = permissions.includes('verify.decide') || permissions.includes('org.manage');

  const [workspace, setWorkspace] = useState<FlowWorkspacePayload | null>(null);
  const [vaultDocs, setVaultDocs] = useState<VaultDocumentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'workflows' | 'editor' | 'runs' | 'approvals'>(
    'workflows',
  );

  // Selected workflow & draft graph
  const [workflowDetail, setWorkflowDetail] = useState<FlowWorkflowDetailPayload | null>(null);
  const [draftGraph, setDraftGraph] = useState<FlowGraphDefinition | null>(null);
  const [changeNote, setChangeNote] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [creatingFromTemplateKey, setCreatingFromTemplateKey] = useState<string | null>(null);

  // Blank creation form
  const [newWfName, setNewWfName] = useState('');
  const [newWfDesc, setNewWfDesc] = useState('');
  const [creatingBlank, setCreatingBlank] = useState(false);

  // Execution launch state
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [sourceDocId, setSourceDocId] = useState('');
  const [targetDocId, setTargetDocId] = useState('');
  const [docTitleFallback, setDocTitleFallback] = useState('Vendor Invoice #INV-2026-4410');
  const [executing, setExecuting] = useState(false);

  // Selected run detail
  const [runDetail, setRunDetail] = useState<FlowRunDetailPayload | null>(null);
  const [retryingRunId, setRetryingRunId] = useState<string | null>(null);

  // Approval decision state
  const [decisionNote, setDecisionNote] = useState('');
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [flowData, docsData] = await Promise.all([
        slateApi.getFlowWorkspace(),
        permissions.includes('vault.read')
          ? slateApi.listVaultDocuments().catch(() => ({ documents: [] as VaultDocumentRecord[] }))
          : Promise.resolve({ documents: [] as VaultDocumentRecord[] }),
      ]);
      setWorkspace(flowData);
      setVaultDocs(docsData.documents ?? []);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate Flow.');
    } finally {
      setLoading(false);
    }
  }, [permissions]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const handleOpenWorkflow = async (workflowId: string) => {
    setError(null);
    setNotice(null);
    try {
      const detail = await slateApi.getFlowWorkflowDetail(workflowId);
      setWorkflowDetail(detail);
      setDraftGraph(detail.latestVersion?.graph ?? null);
      setActiveTab('editor');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to open workflow.');
    }
  };

  const handleCreateFromTemplate = async (template: FlowTemplateDefinition) => {
    if (!canManage) return;
    setCreatingFromTemplateKey(template.key);
    setError(null);
    setNotice(null);
    try {
      const detail = await slateApi.createFlowWorkflow({
        name: template.name,
        description: template.description,
        category: template.category,
        templateKey: template.key,
        autoPublish: true,
      });
      setWorkflowDetail(detail);
      setDraftGraph(detail.latestVersion?.graph ?? null);
      setNotice(`Created and published "${detail.workflow.name}" (v1). Ready to execute.`);
      setActiveTab('editor');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create workflow from template.');
    } finally {
      setCreatingFromTemplateKey(null);
    }
  };

  const handleCreateBlank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || newWfName.trim().length < 2) return;
    setCreatingBlank(true);
    setError(null);
    setNotice(null);
    try {
      const detail = await slateApi.createFlowWorkflow({
        name: newWfName.trim(),
        description: newWfDesc.trim(),
        category: 'operations',
        autoPublish: false,
      });
      setNewWfName('');
      setNewWfDesc('');
      setWorkflowDetail(detail);
      setDraftGraph(detail.latestVersion?.graph ?? null);
      setNotice(`Created draft workflow "${detail.workflow.name}".`);
      setActiveTab('editor');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create workflow.');
    } finally {
      setCreatingBlank(false);
    }
  };

  const handleSaveVersion = async () => {
    if (!workflowDetail || !draftGraph || !canManage) return;
    setSavingDraft(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await slateApi.saveFlowDraftVersion(workflowDetail.workflow.id, {
        graph: draftGraph,
        changeNote: changeNote.trim() || null,
      });
      setWorkflowDetail(updated);
      setDraftGraph(updated.latestVersion?.graph ?? draftGraph);
      setChangeNote('');
      setNotice(`Saved draft version v${updated.workflow.currentDraftVersion}.`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to save workflow version.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handlePublish = async () => {
    if (!workflowDetail || !canManage) return;
    setPublishing(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await slateApi.publishFlowVersion(workflowDetail.workflow.id);
      setWorkflowDetail(updated);
      setNotice(`Published version v${updated.workflow.publishedVersion} for execution.`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to publish workflow.');
    } finally {
      setPublishing(false);
    }
  };

  const handleExecute = async (workflowId: string) => {
    if (!canRun) return;
    setExecuting(true);
    setError(null);
    setNotice(null);
    try {
      const sourceDoc = vaultDocs.find((d) => d.id === sourceDocId);
      const targetDoc = vaultDocs.find((d) => d.id === targetDocId);

      const triggerPayload: Record<string, unknown> = {
        sourceDocumentId: sourceDoc?.id ?? null,
        targetDocumentId: targetDoc?.id ?? null,
        sourceDocumentTitle:
          (sourceDoc?.title ?? docTitleFallback.trim()) || 'Uploaded Document',
        targetDocumentTitle: targetDoc?.title ?? 'Purchase Order Reference',
        referenceCode: sourceDoc?.fileName ?? 'INV-2026-4410',
        requireApprovalAlways: true,
      };

      const res = await slateApi.executeFlowWorkflow(workflowId, {
        idempotencyKey: idempotencyKey.trim() || null,
        triggerPayload,
      });

      setRunDetail({ run: res.run, steps: res.steps, approvals: res.approvals });
      setActiveTab('runs');
      setNotice(
        res.deduplicated
          ? `Idempotency key "${res.run.idempotencyKey}" matched an existing run — duplicate execution prevented.`
          : res.run.status === 'waiting_approval'
            ? 'Workflow paused cleanly at the Human Approval Gate. Post-approval processing is blocked until an authorized decision is submitted.'
            : `Workflow run finished with status: ${res.run.status}.`,
      );
      await loadWorkspace();
      if (onWorkspaceMutated) await onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to execute workflow.');
    } finally {
      setExecuting(false);
    }
  };

  const handleInspectRun = async (runId: string) => {
    setError(null);
    try {
      const detail = await slateApi.getFlowRunDetail(runId);
      setRunDetail(detail);
      setActiveTab('runs');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to inspect workflow run.');
    }
  };

  const handleRetryRun = async (runId: string) => {
    if (!canRun) return;
    setRetryingRunId(runId);
    setError(null);
    setNotice(null);
    try {
      const detail = await slateApi.retryFlowRun(runId);
      setRunDetail(detail);
      setNotice(`Retried failed run from failed step (status: ${detail.run.status}).`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to retry run.');
    } finally {
      setRetryingRunId(null);
    }
  };

  const handleDecideApproval = async (approvalId: string, decision: 'approved' | 'rejected') => {
    if (!canDecide) return;
    setDecidingApprovalId(approvalId);
    setError(null);
    setNotice(null);
    try {
      const res = await slateApi.decideFlowApproval(approvalId, {
        decision,
        decisionNote: decisionNote.trim() || null,
      });
      setDecisionNote('');
      setRunDetail(res.runDetail);
      setNotice(
        decision === 'approved'
          ? 'Approval recorded. Worker resumed and completed authorized post-approval processing.'
          : 'Rejection recorded. Worker routed execution to the rejected escalation branch.',
      );
      setActiveTab('runs');
      await loadWorkspace();
      if (onWorkspaceMutated) await onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to record approval decision.');
    } finally {
      setDecidingApprovalId(null);
    }
  };

  const pendingApprovalsCount = (workspace?.pendingApprovals ?? []).filter(
    (a) => a.status === 'pending',
  ).length;

  return (
    <div className="space-y-6">
      {/* Header + Tabs */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            {organizationName} / {workspaceName} / Slate Flow
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Slate Flow
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Structured, versioned node workflows with asynchronous step execution, idempotency, retries, and authorized human approval gates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            {(
              [
                ['workflows', 'Workflows & Templates'],
                ['editor', 'Visual Editor'],
                ['runs', 'Executions & Retries'],
                ['approvals', `Approval Gates (${pendingApprovalsCount})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === key
                    ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadWorkspace()}
            disabled={loading}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {workspace?.migrationPending && (
        <FeedbackBanner
          variant="info"
          message="Apply migration 20261129001100_slate_flow_tables.sql in Supabase to enable persistent Slate Flow workflows, version snapshots, runs, and approval gates."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {notice && <FeedbackBanner variant="success" message={notice} />}

      {/* Tab 1: Workflows & Templates */}
      {activeTab === 'workflows' && (
        <div className="space-y-6">
          {/* Templates Grid */}
          <div className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Governed Workflow Templates
            </h2>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {(workspace?.templates ?? []).map((tpl) => (
                <div
                  key={tpl.key}
                  className="flex flex-col justify-between rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] uppercase text-[#4B6E10] dark:text-[#86BC25]">
                        {tpl.featured ? 'Flagship Pipeline' : tpl.category.replace('_', ' ')}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                        {tpl.graph.nodes.length} nodes
                      </span>
                    </div>
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      {tpl.name}
                    </h3>
                    <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                      {tpl.description}
                    </p>
                  </div>

                  <div className="mt-4 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                    <button
                      type="button"
                      disabled={!canManage || creatingFromTemplateKey === tpl.key}
                      onClick={() => void handleCreateFromTemplate(tpl)}
                      className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
                    >
                      {creatingFromTemplateKey === tpl.key ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <UploadCloud className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Create &amp; Publish Workflow</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Create Custom Blank Workflow */}
          {canManage && (
            <form
              onSubmit={handleCreateBlank}
              className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[200px] flex-1 space-y-1">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    New Custom Workflow Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newWfName}
                    onChange={(e) => setNewWfName(e.target.value)}
                    placeholder="Quarterly Vendor Compliance Review"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div className="min-w-[220px] flex-1 space-y-1">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Description
                  </label>
                  <input
                    type="text"
                    value={newWfDesc}
                    onChange={(e) => setNewWfDesc(e.target.value)}
                    placeholder="Structured steps with approval sign-off"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={creatingBlank}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#0C0E12] px-4 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-800 dark:text-[#86BC25] whitespace-nowrap shrink-0"
                >
                  {creatingBlank ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Create Draft</span>
                </button>
              </div>
            </form>
          )}

          {/* Workspace Workflows Table */}
          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Workspace Workflows ({workspace?.workflows.length ?? 0})
              </h2>
            </div>

            {(workspace?.workflows ?? []).length === 0 ? (
              <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                No workflows created yet. Provision the flagship Document Upload → Verify → Approval → Process pipeline above to get started.
              </div>
            ) : (
              <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {(workspace?.workflows ?? []).map((wf) => (
                  <div
                    key={wf.id}
                    className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                        {wf.name}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                        {wf.description || wf.category}
                      </p>
                    </div>
                    <div className="flex items-center gap-4 font-mono text-xs tabular-nums">
                      <span className={`uppercase ${runStatusTone(wf.status)}`}>{wf.status}</span>
                      <span className="text-zinc-500">
                        Draft v{wf.currentDraftVersion}
                        {wf.publishedVersion ? ` · Live v${wf.publishedVersion}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleOpenWorkflow(wf.id)}
                        className="rounded border border-zinc-300 px-3 py-1.5 font-sans text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
                      >
                        Open Editor
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Visual Node Editor, Versioning, Publishing & Trigger Runner */}
      {activeTab === 'editor' && (
        <div className="space-y-5">
          {!workflowDetail || !draftGraph ? (
            <div className="rounded-lg border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400">
              Select a workflow from the Workflows &amp; Templates tab to edit nodes, manage versions, and execute runs.
            </div>
          ) : (
            <>
              {/* Workflow Control Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                      {workflowDetail.workflow.name}
                    </h2>
                    <span
                      className={`font-mono text-xs uppercase ${runStatusTone(
                        workflowDetail.workflow.status,
                      )}`}
                    >
                      · {workflowDetail.workflow.status}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                    Draft v{workflowDetail.workflow.currentDraftVersion}
                    {workflowDetail.workflow.publishedVersion
                      ? ` · Published v${workflowDetail.workflow.publishedVersion}`
                      : ' · Not yet published'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Version Switcher */}
                  <select
                    value={workflowDetail.latestVersion?.versionNumber ?? 1}
                    onChange={(e) => {
                      const ver = workflowDetail.versions.find(
                        (v) => v.versionNumber === Number(e.target.value),
                      );
                      if (ver) setDraftGraph(ver.graph);
                    }}
                    className="h-9 rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                  >
                    {workflowDetail.versions.map((v) => (
                      <option key={v.id} value={v.versionNumber}>
                        v{v.versionNumber} ({v.status})
                      </option>
                    ))}
                  </select>

                  {canManage && (
                    <>
                      <input
                        type="text"
                        value={changeNote}
                        onChange={(e) => setChangeNote(e.target.value)}
                        placeholder="Version note..."
                        className="h-9 w-40 rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                      <button
                        type="button"
                        disabled={savingDraft}
                        onClick={() => void handleSaveVersion()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 whitespace-nowrap shrink-0"
                      >
                        {savingDraft ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Save className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Save Version</span>
                      </button>

                      <button
                        type="button"
                        disabled={publishing}
                        onClick={() => void handlePublish()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#0C0E12] px-3.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-800 dark:text-[#86BC25] whitespace-nowrap shrink-0"
                      >
                        {publishing ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Publish</span>
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Visual Node Graph Canvas */}
              <FlowCanvasEditor
                graph={draftGraph}
                readOnly={!canManage}
                onChange={setDraftGraph}
              />

              {/* Execute Published Workflow Panel (with Vault Invoice/PO & Idempotency Key) */}
              <div className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Execute Published Workflow
                    </h3>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Select indexed Slate Vault documents (optional) and an idempotency key to prevent duplicate runs.
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-500">
                    Runs immutable live snapshot
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Source Document (Vault Invoice)
                    </label>
                    <select
                      value={sourceDocId}
                      onChange={(e) => setSourceDocId(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="">Use reference payload</option>
                      {vaultDocs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} ({d.processingStatus})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Target Document (Vault PO)
                    </label>
                    <select
                      value={targetDocId}
                      onChange={(e) => setTargetDocId(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    >
                      <option value="">Use reference payload</option>
                      {vaultDocs.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} ({d.processingStatus})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Reference Document Title
                    </label>
                    <input
                      type="text"
                      value={docTitleFallback}
                      onChange={(e) => setDocTitleFallback(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Idempotency Key (Optional)
                    </label>
                    <input
                      type="text"
                      value={idempotencyKey}
                      onChange={(e) => setIdempotencyKey(e.target.value)}
                      placeholder="inv-2026-4410-v1"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={
                      !canRun ||
                      executing ||
                      workflowDetail.workflow.status !== 'published'
                    }
                    onClick={() => void handleExecute(workflowDetail.workflow.id)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {executing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Run Published Workflow</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 3: Executions & Retries */}
      {activeTab === 'runs' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Runs List */}
          <div className="lg:col-span-5 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Execution History ({workspace?.recentRuns.length ?? 0})
              </h2>
            </div>

            {(workspace?.recentRuns ?? []).length === 0 ? (
              <div className="p-6 text-xs text-zinc-500 dark:text-zinc-400">
                No workflow executions yet. Publish and run a workflow to inspect step traces.
              </div>
            ) : (
              <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {(workspace?.recentRuns ?? []).map((run) => {
                  const selected = runDetail?.run.id === run.id;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => void handleInspectRun(run.id)}
                      className={`w-full px-4 py-3 text-left transition-colors ${
                        selected
                          ? 'bg-zinc-100 dark:bg-zinc-900'
                          : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {run.workflowName ?? 'Workflow Run'}
                        </span>
                        <span
                          className={`font-mono text-[11px] uppercase shrink-0 ${runStatusTone(
                            run.status,
                          )}`}
                        >
                          {run.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="mt-1 truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        Key: {run.idempotencyKey}
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                        Attempt #{run.attemptCount} · {formatRelativeTime(run.createdAt)}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Step-by-Step Execution Detail */}
          <div className="lg:col-span-7 space-y-4">
            {runDetail ? (
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      {runDetail.run.workflowName ?? 'Workflow Execution'}
                    </h3>
                    <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      Idempotency Key: {runDetail.run.idempotencyKey}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`font-mono text-xs font-semibold uppercase ${runStatusTone(
                        runDetail.run.status,
                      )}`}
                    >
                      {runDetail.run.status.replace(/_/g, ' ')}
                    </span>
                    {runDetail.run.status === 'failed' && canRun && (
                      <button
                        type="button"
                        disabled={retryingRunId === runDetail.run.id}
                        onClick={() => void handleRetryRun(runDetail.run.id)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {retryingRunId === runDetail.run.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Retry Failed Run</span>
                      </button>
                    )}
                  </div>
                </div>

                {runDetail.run.errorMessage && (
                  <div className="px-5 pt-4">
                    <FeedbackBanner variant="error" message={runDetail.run.errorMessage} />
                  </div>
                )}

                {/* Pending Approval Gate Action Banner */}
                {runDetail.approvals
                  .filter((a) => a.status === 'pending')
                  .map((approval) => (
                    <div
                      key={approval.id}
                      className="mx-5 mt-4 rounded-md border border-amber-300 bg-amber-50 p-4 space-y-3 dark:border-amber-900/60 dark:bg-amber-950/30"
                    >
                      <div className="flex items-start gap-2.5">
                        <ShieldCheck
                          className="mt-0.5 h-4 w-4 text-amber-700 dark:text-amber-400 shrink-0"
                          aria-hidden="true"
                        />
                        <div className="space-y-1">
                          <p className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                            Paused at Approval Gate: {approval.title}
                          </p>
                          <p className="text-xs text-zinc-700 dark:text-zinc-300">
                            {approval.summary}
                          </p>
                        </div>
                      </div>

                      {canDecide ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={decisionNote}
                            onChange={(e) => setDecisionNote(e.target.value)}
                            placeholder="Decision audit note (optional)"
                            className="h-8 flex-1 min-w-[180px] rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                          />
                          <button
                            type="button"
                            disabled={decidingApprovalId === approval.id}
                            onClick={() => void handleDecideApproval(approval.id, 'approved')}
                            className="inline-flex h-8 items-center gap-1 rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Approve &amp; Resume</span>
                          </button>
                          <button
                            type="button"
                            disabled={decidingApprovalId === approval.id}
                            onClick={() => void handleDecideApproval(approval.id, 'rejected')}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:bg-zinc-950 dark:text-red-400 whitespace-nowrap shrink-0"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Reject &amp; Escalate</span>
                          </button>
                        </div>
                      ) : (
                        <p className="text-xs text-amber-800 dark:text-amber-300">
                          Requires <code className="font-mono">{approval.requiredPermission}</code>{' '}
                          permission to approve or reject.
                        </p>
                      )}
                    </div>
                  ))}

                {/* Ordered Step Trace */}
                <div className="divide-y divide-zinc-200 p-5 dark:divide-zinc-800">
                  {runDetail.steps.map((step) => (
                    <div key={step.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {step.status === 'completed' ? (
                            <CheckCircle2 className="h-4 w-4 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                          ) : step.status === 'failed' ? (
                            <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden="true" />
                          ) : step.status === 'waiting_approval' ? (
                            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                          ) : (
                            <Clock className="h-4 w-4 text-zinc-400" aria-hidden="true" />
                          )}
                          <span className="font-mono text-xs text-zinc-400 tabular-nums">
                            #{step.sequenceNumber}
                          </span>
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {step.nodeLabel}
                          </span>
                          <span className="font-mono text-[10px] uppercase text-zinc-500">
                            {step.nodeType}
                          </span>
                        </div>

                        <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                          {step.branchTaken && (
                            <span className="text-zinc-500">branch: {step.branchTaken}</span>
                          )}
                          <span className="text-zinc-500">
                            attempts: {step.attemptCount}/{step.maxAttempts}
                          </span>
                          <span className={`uppercase ${runStatusTone(step.status)}`}>
                            {step.status.replace(/_/g, ' ')}
                          </span>
                        </div>
                      </div>

                      {step.errorMessage && (
                        <p className="text-xs text-red-700 dark:text-red-400">
                          {step.errorMessage}
                        </p>
                      )}

                      {step.output && (
                        <pre className="overflow-x-auto rounded bg-zinc-50 p-2.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
                          {JSON.stringify(step.output, null, 2)}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400">
                Select a workflow run on the left to inspect its step-by-step execution trace, retries, and approval decisions.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 4: Approval Gates Queue */}
      {activeTab === 'approvals' && (
        <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
              Workflow Approval Gates ({workspace?.pendingApprovals.length ?? 0})
            </h2>
          </div>

          {(workspace?.pendingApprovals ?? []).length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
              No workflow approval gates have been triggered yet.
            </div>
          ) : (
            <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {(workspace?.pendingApprovals ?? []).map((item) => (
                <div key={item.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                        {item.title}
                      </p>
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">{item.summary}</p>
                      <p className="font-mono text-[11px] text-zinc-500">
                        {item.workflowName ?? 'Workflow'} · Requested by {item.requestedByName} ·
                        Required permission: {item.requiredPermission}
                      </p>
                    </div>
                    <span className={`font-mono text-xs uppercase ${runStatusTone(item.status)}`}>
                      {item.status}
                    </span>
                  </div>

                  {item.status === 'pending' && canDecide && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={decisionNote}
                        onChange={(e) => setDecisionNote(e.target.value)}
                        placeholder="Add review note..."
                        className="h-8 flex-1 min-w-[200px] rounded-md border border-zinc-300 bg-white px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                      />
                      <button
                        type="button"
                        disabled={decidingApprovalId === item.id}
                        onClick={() => void handleDecideApproval(item.id, 'approved')}
                        className="inline-flex h-8 items-center gap-1 rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Approve &amp; Resume</span>
                      </button>
                      <button
                        type="button"
                        disabled={decidingApprovalId === item.id}
                        onClick={() => void handleDecideApproval(item.id, 'rejected')}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-red-300 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:bg-zinc-950 dark:text-red-400 whitespace-nowrap shrink-0"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reject</span>
                      </button>
                    </div>
                  )}

                  {item.status !== 'pending' && item.decidedByName && (
                    <p className="font-mono text-[11px] text-zinc-500">
                      Decided by {item.decidedByName}
                      {item.decisionNote ? ` · Note: "${item.decisionNote}"` : ''}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
