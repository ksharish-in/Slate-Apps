/**
 * Shared Slate AI Agents Governance & Execution Workspace.
 *
 * Manages the 7 initial governed agents (Research, Knowledge, Operations, Finance,
 * Verification, Reporting, Monitoring):
 * - Objective, Gemini model configuration, authorized tool allowlists, knowledge
 *   permissions, execution limits, and approval policies.
 * - Live governed execution runner with central tool authorization & token usage audit logs.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sliders,
  XCircle,
} from 'lucide-react';
import type {
  AgentModuleScope,
  AgentRecord,
  AgentRunRecord,
  AgentThinkingLevel,
  AgentToolCallRecord,
  AgentsWorkspacePayload,
} from '../../../lib/agents/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { formatRelativeTime } from '../widgets/CommandCenterWidgets';

const ALL_MODULES: AgentModuleScope[] = [
  'core',
  'vault',
  'scout',
  'signal',
  'pulse',
  'flow',
  'verify',
];

function formatCost(cost: number): string {
  if (!cost || cost <= 0) return '$0.0000';
  return `$${cost.toFixed(4)}`;
}

function statusTextTone(status: string): string {
  switch (status) {
    case 'completed':
    case 'authorized':
      return 'text-[#4B6E10] dark:text-[#86BC25]';
    case 'waiting_approval':
    case 'pending_approval':
    case 'running':
      return 'text-amber-700 dark:text-amber-400';
    case 'failed':
    case 'denied':
    case 'limit_exceeded':
      return 'text-red-700 dark:text-red-400';
    default:
      return 'text-zinc-500 dark:text-zinc-400';
  }
}

export function AiAgentsWorkspace({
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

  const [data, setData] = useState<AgentsWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'run' | 'policy' | 'history'>('run');

  // Run panel state
  const [goal, setGoal] = useState('');
  const [running, setRunning] = useState(false);
  const [selectedRunDetail, setSelectedRunDetail] = useState<{
    run: AgentRunRecord;
    toolCalls: AgentToolCallRecord[];
  } | null>(null);
  const [loadingRunId, setLoadingRunId] = useState<string | null>(null);

  // Policy draft state
  const [draftObjective, setDraftObjective] = useState('');
  const [draftEnabled, setDraftEnabled] = useState(true);
  const [draftModelId, setDraftModelId] = useState('gemini-4-hydrogen');
  const [draftThinking, setDraftThinking] = useState<AgentThinkingLevel>('MEDIUM');
  const [draftTools, setDraftTools] = useState<string[]>([]);
  const [draftModules, setDraftModules] = useState<AgentModuleScope[]>([]);
  const [draftCanReadVault, setDraftCanReadVault] = useState(false);
  const [draftCanSearchVault, setDraftCanSearchVault] = useState(false);
  const [draftMaxSteps, setDraftMaxSteps] = useState(4);
  const [draftMaxToolCalls, setDraftMaxToolCalls] = useState(3);
  const [draftMaxTokens, setDraftMaxTokens] = useState(12000);
  const [draftMaxRunsHour, setDraftMaxRunsHour] = useState(30);
  const [draftReqSensitive, setDraftReqSensitive] = useState(true);
  const [draftReqAllWrites, setDraftReqAllWrites] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);

  const hydrateDraft = useCallback((agent: AgentRecord) => {
    setDraftObjective(agent.objective);
    setDraftEnabled(agent.isEnabled);
    setDraftModelId(agent.modelConfig.modelId);
    setDraftThinking(agent.modelConfig.thinkingLevel);
    setDraftTools([...agent.allowedTools]);
    setDraftModules([...agent.knowledgePermissions.allowedModules]);
    setDraftCanReadVault(agent.knowledgePermissions.canReadVault);
    setDraftCanSearchVault(agent.knowledgePermissions.canSearchVault);
    setDraftMaxSteps(agent.executionLimits.maxStepsPerRun);
    setDraftMaxToolCalls(agent.executionLimits.maxToolCallsPerRun);
    setDraftMaxTokens(agent.executionLimits.maxTokensPerRun);
    setDraftMaxRunsHour(agent.executionLimits.maxRunsPerHour);
    setDraftReqSensitive(agent.approvalPolicy.requireApprovalForSensitiveTools);
    setDraftReqAllWrites(agent.approvalPolicy.requireApprovalForAllWrites);
  }, []);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await slateApi.getAgentsWorkspace();
      setData(payload);
      if (payload.agents.length > 0) {
        const chosen =
          payload.agents.find((a) => a.id === selectedAgentId) ?? payload.agents[0];
        setSelectedAgentId(chosen.id);
        hydrateDraft(chosen);
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load AI Agents.');
    } finally {
      setLoading(false);
    }
  }, [hydrateDraft, selectedAgentId]);

  useEffect(() => {
    void loadWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedAgent =
    data?.agents.find((a) => a.id === selectedAgentId) ?? data?.agents[0] ?? null;

  const handleSelectAgent = (agent: AgentRecord) => {
    setSelectedAgentId(agent.id);
    hydrateDraft(agent);
    setNotice(null);
    setError(null);
  };

  const handleRunAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAgent || goal.trim().length < 4) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await slateApi.runAgent(selectedAgent.id, { goal: goal.trim() });
      setSelectedRunDetail(res);
      setNotice(
        res.run.status === 'waiting_approval'
          ? `${selectedAgent.name} completed analysis and flagged sensitive tool action(s) for approval.`
          : `${selectedAgent.name} completed execution (${res.run.totalTokens} tokens, ${res.run.latencyMs}ms).`,
      );
      setGoal('');
      await loadWorkspace();
      if (onWorkspaceMutated) await onWorkspaceMutated();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Agent execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAgent || !canManage) return;
    setSavingPolicy(true);
    setError(null);
    setNotice(null);
    try {
      const { agent: updated } = await slateApi.updateAgentConfig(selectedAgent.id, {
        objective: draftObjective.trim(),
        isEnabled: draftEnabled,
        modelConfig: {
          provider: 'gemini',
          modelId: draftModelId,
          thinkingLevel: draftThinking,
          maxOutputTokensHint: selectedAgent.modelConfig.maxOutputTokensHint,
        },
        allowedTools: draftTools,
        knowledgePermissions: {
          allowedModules: draftModules,
          canReadVault: draftCanReadVault,
          canSearchVault: draftCanSearchVault,
          allowedVaultSpaceIds: selectedAgent.knowledgePermissions.allowedVaultSpaceIds,
        },
        executionLimits: {
          maxStepsPerRun: draftMaxSteps,
          maxToolCallsPerRun: draftMaxToolCalls,
          maxTokensPerRun: draftMaxTokens,
          maxRunsPerHour: draftMaxRunsHour,
          timeoutMs: selectedAgent.executionLimits.timeoutMs,
        },
        approvalPolicy: {
          requireApprovalForSensitiveTools: draftReqSensitive,
          requireApprovalForAllWrites: draftReqAllWrites,
          autoApproveReadOnly: true,
          requiredApproverPermission: selectedAgent.approvalPolicy.requiredApproverPermission,
        },
      });
      hydrateDraft(updated);
      setNotice(`Saved governance policy for ${updated.name}.`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to save agent policy.');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleInspectRun = async (runId: string) => {
    setLoadingRunId(runId);
    setError(null);
    try {
      const detail = await slateApi.getAgentRunDetail(runId);
      setSelectedRunDetail(detail);
      setActiveTab('run');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load execution detail.');
    } finally {
      setLoadingRunId(null);
    }
  };

  const toggleTool = (toolName: string) => {
    setDraftTools((prev) =>
      prev.includes(toolName) ? prev.filter((t) => t !== toolName) : [...prev, toolName],
    );
  };

  const toggleModule = (mod: AgentModuleScope) => {
    setDraftModules((prev) =>
      prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod],
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            {organizationName} / {workspaceName} / AI Agents
          </p>
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Slate AI Agents
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Governed specialist agents with explicit objectives, Gemini model routing, least-privilege tool allowlists, execution limits, and approval policies.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadWorkspace()}
          disabled={loading}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {data?.migrationPending && (
        <FeedbackBanner
          variant="info"
          message="Apply migration 20261129001000_slate_agents_tables.sql in Supabase to enable persistent AI Agent governance and execution history."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {notice && <FeedbackBanner variant="success" message={notice} />}

      {loading && !data ? (
        <div className="flex items-center gap-2 py-12 text-sm text-zinc-500 dark:text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading governed workspace agents...</span>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Roster: 7 Governed Agents */}
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Registered Agents ({data?.agents.length ?? 0})
              </h2>
              <span className="font-mono text-[11px] text-zinc-400">Central Policy</span>
            </div>

            <div className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-[#13161B]">
              {(data?.agents ?? []).length === 0 ? (
                <div className="p-5 text-xs text-zinc-500 dark:text-zinc-400">
                  No agents seeded yet for this workspace.
                </div>
              ) : (
                (data?.agents ?? []).map((agent) => {
                  const active = selectedAgent?.id === agent.id;
                  return (
                    <button
                      key={agent.id}
                      type="button"
                      onClick={() => handleSelectAgent(agent)}
                      className={`w-full px-4 py-3.5 text-left transition-colors ${
                        active
                          ? 'bg-zinc-100 dark:bg-zinc-900'
                          : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Bot
                            className={`h-4 w-4 shrink-0 ${
                              active
                                ? 'text-[#4B6E10] dark:text-[#86BC25]'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                            {agent.name}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[11px] uppercase shrink-0 ${
                            agent.isEnabled
                              ? 'text-[#4B6E10] dark:text-[#86BC25]'
                              : 'text-zinc-400'
                          }`}
                        >
                          {agent.isEnabled ? 'Active' : 'Paused'}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-zinc-600 dark:text-zinc-400">
                        {agent.objective}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                        <span>{agent.module.toUpperCase()}</span>
                        <span>{agent.modelConfig.modelId}</span>
                        <span>{agent.allowedTools.length} tools</span>
                        <span>{agent.executionLimits.maxRunsPerHour}/hr cap</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Workspace: Selected Agent Inspector, Runner, Policy Editor & History */}
          <div className="lg:col-span-8 space-y-5">
            {selectedAgent ? (
              <>
                {/* Agent Summary Header + Sub-tabs */}
                <div className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <h2 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                          {selectedAgent.name}
                        </h2>
                        <span className="font-mono text-xs uppercase text-zinc-500 dark:text-zinc-400">
                          · {selectedAgent.roleType} · {selectedAgent.module}
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                        {selectedAgent.objective}
                      </p>
                    </div>

                    <div className="inline-flex rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
                      {(
                        [
                          ['run', 'Run & Audit'],
                          ['policy', 'Governance & Limits'],
                          ['history', 'Execution History'],
                        ] as const
                      ).map(([tabKey, label]) => (
                        <button
                          key={tabKey}
                          type="button"
                          onClick={() => setActiveTab(tabKey)}
                          className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                            activeTab === tabKey
                              ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                              : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Key Governance Metrics Bar */}
                  <div className="mt-4 grid grid-cols-2 gap-3 border-t border-zinc-200 pt-4 sm:grid-cols-4 dark:border-zinc-800">
                    <div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Model</p>
                      <p className="mt-0.5 font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {selectedAgent.modelConfig.modelId}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Authorized Tools</p>
                      <p className="mt-0.5 font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                        {selectedAgent.allowedTools.length} registered
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Token / Step Cap</p>
                      <p className="mt-0.5 font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
                        {selectedAgent.executionLimits.maxTokensPerRun.toLocaleString()} tok /{' '}
                        {selectedAgent.executionLimits.maxStepsPerRun} steps
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Approval Policy</p>
                      <p className="mt-0.5 font-mono text-xs font-medium text-[#4B6E10] dark:text-[#86BC25]">
                        {selectedAgent.approvalPolicy.requireApprovalForAllWrites
                          ? 'All writes gated'
                          : 'Sensitive writes gated'}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Tab 1: Run & Audit */}
                {activeTab === 'run' && (
                  <div className="space-y-5">
                    <form
                      onSubmit={handleRunAgent}
                      className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3 dark:border-zinc-800 dark:bg-[#13161B]"
                    >
                      <div className="flex items-center justify-between">
                        <label
                          htmlFor="agent-goal-input"
                          className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300"
                        >
                          Dispatch Governed Agent Task
                        </label>
                        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                          Knowledge: {selectedAgent.knowledgePermissions.allowedModules.join(', ')}
                        </span>
                      </div>
                      <textarea
                        id="agent-goal-input"
                        rows={3}
                        value={goal}
                        onChange={(e) => setGoal(e.target.value)}
                        placeholder={`Example: Summarize recent findings for ${selectedAgent.name} within authorized modules and flag any items requiring human sign-off.`}
                        className="w-full rounded-md border border-zinc-300 bg-white p-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-xs text-zinc-500 dark:text-zinc-400">
                          Every tool invocation is checked against RBAC, agent allowlist, and approval policy before execution.
                        </p>
                        <button
                          type="submit"
                          disabled={!canRun || !selectedAgent.isEnabled || running || goal.trim().length < 4}
                          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {running ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>Run {selectedAgent.name}</span>
                        </button>
                      </div>
                    </form>

                    {selectedRunDetail && (
                      <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                          <div>
                            <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                              Latest Execution Result
                            </h3>
                            <p className="text-xs text-zinc-500 dark:text-zinc-400">
                              {selectedRunDetail.run.goal}
                            </p>
                          </div>
                          <div className="flex items-center gap-4 font-mono text-xs tabular-nums">
                            <span className={`uppercase font-semibold ${statusTextTone(selectedRunDetail.run.status)}`}>
                              {selectedRunDetail.run.status.replace(/_/g, ' ')}
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400">
                              {selectedRunDetail.run.totalTokens} tok
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400">
                              {selectedRunDetail.run.latencyMs}ms
                            </span>
                            <span className="text-zinc-500 dark:text-zinc-400">
                              {formatCost(selectedRunDetail.run.estimatedCostUsd)}
                            </span>
                          </div>
                        </div>

                        <div className="p-5 space-y-4">
                          {selectedRunDetail.run.errorMessage && (
                            <FeedbackBanner
                              variant="error"
                              message={selectedRunDetail.run.errorMessage}
                            />
                          )}

                          {selectedRunDetail.run.output && (
                            <div className="space-y-3">
                              <p className="text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
                                {selectedRunDetail.run.output.summary}
                              </p>

                              {selectedRunDetail.run.output.findings.length > 0 && (
                                <div className="space-y-1.5">
                                  <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                                    Findings
                                  </h4>
                                  <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-300">
                                    {selectedRunDetail.run.output.findings.map((f, idx) => (
                                      <li key={idx} className="flex items-start gap-2">
                                        <CheckCircle2
                                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4B6E10] dark:text-[#86BC25]"
                                          aria-hidden="true"
                                        />
                                        <span>{f}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Central Tool Authorization Audit Log */}
                          <div className="border-t border-zinc-200 pt-4 dark:border-zinc-800">
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                              Central Tool Authorization Log ({selectedRunDetail.toolCalls.length})
                            </h4>
                            {selectedRunDetail.toolCalls.length === 0 ? (
                              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                                No tool calls were invoked during this run.
                              </p>
                            ) : (
                              <div className="mt-2 divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                                {selectedRunDetail.toolCalls.map((tc) => (
                                  <div
                                    key={tc.id}
                                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                                  >
                                    <div className="min-w-0">
                                      <p className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                                        {tc.toolName}
                                      </p>
                                      {tc.errorMessage && (
                                        <p className="text-red-700 dark:text-red-400">
                                          {tc.errorMessage}
                                        </p>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                                      <span className={statusTextTone(tc.authorizationStatus)}>
                                        {tc.authorizationStatus}
                                      </span>
                                      <span className="text-zinc-500 dark:text-zinc-400">
                                        {tc.executionStatus}
                                      </span>
                                      <span className="text-zinc-400">{tc.durationMs}ms</span>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Tab 2: Governance & Limits Editor */}
                {activeTab === 'policy' && (
                  <form
                    onSubmit={handleSavePolicy}
                    className="rounded-lg border border-zinc-200 bg-white p-5 space-y-5 dark:border-zinc-800 dark:bg-[#13161B]"
                  >
                    <div className="flex items-center justify-between border-b border-zinc-200 pb-3 dark:border-zinc-800">
                      <div className="flex items-center gap-2">
                        <Sliders className="h-4 w-4 text-zinc-500" aria-hidden="true" />
                        <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          Governance, Permissions &amp; Execution Limits
                        </h3>
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          disabled={!canManage}
                          checked={draftEnabled}
                          onChange={(e) => setDraftEnabled(e.target.checked)}
                          className="accent-[#86BC25]"
                        />
                        Agent enabled
                      </label>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Defined Objective
                      </label>
                      <textarea
                        rows={2}
                        disabled={!canManage}
                        value={draftObjective}
                        onChange={(e) => setDraftObjective(e.target.value)}
                        className="w-full rounded-md border border-zinc-300 bg-white p-2.5 text-xs text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                          Gemini Model
                        </label>
                        <select
                          disabled={!canManage}
                          value={draftModelId}
                          onChange={(e) => setDraftModelId(e.target.value)}
                          className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                        >
                          {(data?.availableModels ?? []).map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.displayName} ({m.id})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                          Thinking Depth
                        </label>
                        <select
                          disabled={!canManage}
                          value={draftThinking}
                          onChange={(e) => setDraftThinking(e.target.value as AgentThinkingLevel)}
                          className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                        >
                          <option value="LOW">LOW (Fastest)</option>
                          <option value="MEDIUM">MEDIUM (Balanced)</option>
                          <option value="HIGH">HIGH (Deep Verification)</option>
                        </select>
                      </div>
                    </div>

                    {/* Authorized Tools Allowlist */}
                    <div className="space-y-2">
                      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Authorized Tools (Least-Privilege Allowlist)
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {(data?.toolCatalog ?? []).map((tool) => {
                          const checked = draftTools.includes(tool.name);
                          return (
                            <label
                              key={tool.name}
                              className="flex items-start gap-2.5 rounded-md border border-zinc-200 p-2.5 text-xs dark:border-zinc-800"
                            >
                              <input
                                type="checkbox"
                                disabled={!canManage}
                                checked={checked}
                                onChange={() => toggleTool(tool.name)}
                                className="mt-0.5 accent-[#86BC25]"
                              />
                              <div className="min-w-0">
                                <p className="font-medium text-zinc-900 dark:text-zinc-100">
                                  {tool.displayName}
                                </p>
                                <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {tool.kind} · {tool.sensitivity}
                                  {tool.requiresApproval ? ' · approval-gated' : ''}
                                </p>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Knowledge Permissions */}
                    <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                      <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        Knowledge Permissions
                      </p>
                      <div className="flex flex-wrap gap-3">
                        {ALL_MODULES.map((mod) => (
                          <label
                            key={mod}
                            className="inline-flex items-center gap-1.5 font-mono text-xs text-zinc-700 dark:text-zinc-300"
                          >
                            <input
                              type="checkbox"
                              disabled={!canManage}
                              checked={draftModules.includes(mod)}
                              onChange={() => toggleModule(mod)}
                              className="accent-[#86BC25]"
                            />
                            {mod}
                          </label>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-5 pt-1 text-xs text-zinc-700 dark:text-zinc-300">
                        <label className="inline-flex items-center gap-2">
                          <input
                            type="checkbox"
                            disabled={!canManage}
                            checked={draftCanReadVault}
                            onChange={(e) => setDraftCanReadVault(e.target.checked)}
                            className="accent-[#86BC25]"
                          />
                          Can read Slate Vault metadata
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            type="checkbox"
                            disabled={!canManage}
                            checked={draftCanSearchVault}
                            onChange={(e) => setDraftCanSearchVault(e.target.checked)}
                            className="accent-[#86BC25]"
                          />
                          Can search Slate Vault documents
                        </label>
                      </div>
                    </div>

                    {/* Execution Limits */}
                    <div className="grid grid-cols-2 gap-3 border-t border-zinc-200 pt-4 sm:grid-cols-4 dark:border-zinc-800">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                          Max Steps / Run
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={15}
                          disabled={!canManage}
                          value={draftMaxSteps}
                          onChange={(e) => setDraftMaxSteps(Number(e.target.value))}
                          className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                          Max Tool Calls
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={12}
                          disabled={!canManage}
                          value={draftMaxToolCalls}
                          onChange={(e) => setDraftMaxToolCalls(Number(e.target.value))}
                          className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                          Max Tokens / Run
                        </label>
                        <input
                          type="number"
                          min={1000}
                          max={100000}
                          step={500}
                          disabled={!canManage}
                          value={draftMaxTokens}
                          onChange={(e) => setDraftMaxTokens(Number(e.target.value))}
                          className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
                          Max Runs / Hour
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          disabled={!canManage}
                          value={draftMaxRunsHour}
                          onChange={(e) => setDraftMaxRunsHour(Number(e.target.value))}
                          className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs tabular-nums dark:border-zinc-700 dark:bg-zinc-950"
                        />
                      </div>
                    </div>

                    {/* Approval Policy */}
                    <div className="space-y-2 border-t border-zinc-200 pt-4 dark:border-zinc-800">
                      <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        <ShieldCheck className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                        Approval Policy Enforcement
                      </p>
                      <div className="flex flex-wrap gap-5 text-xs text-zinc-700 dark:text-zinc-300">
                        <label className="inline-flex items-center gap-2">
                          <input
                            type="checkbox"
                            disabled={!canManage}
                            checked={draftReqSensitive}
                            onChange={(e) => setDraftReqSensitive(e.target.checked)}
                            className="accent-[#86BC25]"
                          />
                          Require human approval for sensitive tools
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <input
                            type="checkbox"
                            disabled={!canManage}
                            checked={draftReqAllWrites}
                            onChange={(e) => setDraftReqAllWrites(e.target.checked)}
                            className="accent-[#86BC25]"
                          />
                          Require human approval for ALL write actions
                        </label>
                      </div>
                    </div>

                    {canManage && (
                      <div className="flex justify-end pt-2">
                        <button
                          type="submit"
                          disabled={savingPolicy}
                          className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          {savingPolicy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Save className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>Save Agent Policy</span>
                        </button>
                      </div>
                    )}
                  </form>
                )}

                {/* Tab 3: Execution History */}
                {activeTab === 'history' && (
                  <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                    <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                      <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                        Workspace Agent Execution History ({data?.recentRuns.length ?? 0})
                      </h3>
                    </div>

                    {(data?.recentRuns ?? []).length === 0 ? (
                      <div className="p-6 text-xs text-zinc-500 dark:text-zinc-400">
                        No agent runs recorded yet. Dispatch a task from the Run &amp; Audit tab to see governed execution logs.
                      </div>
                    ) : (
                      <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {(data?.recentRuns ?? []).map((run) => (
                          <div
                            key={run.id}
                            className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs hover:bg-zinc-50 dark:hover:bg-zinc-900/50"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                {run.status === 'completed' ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                                ) : run.status === 'failed' || run.status === 'limit_exceeded' ? (
                                  <XCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                                ) : run.status === 'waiting_approval' ? (
                                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                                ) : (
                                  <Clock className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                                )}
                                <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                                  {run.agentName ?? 'Agent'}
                                </span>
                                <span className="font-mono text-[11px] text-zinc-500">
                                  {run.modelId}
                                </span>
                              </div>
                              <p className="mt-0.5 truncate text-zinc-600 dark:text-zinc-400">
                                {run.goal}
                              </p>
                            </div>

                            <div className="flex items-center gap-3 font-mono text-[11px] tabular-nums">
                              <span className={statusTextTone(run.status)}>
                                {run.status.replace(/_/g, ' ')}
                              </span>
                              <span className="text-zinc-500">{run.totalTokens} tok</span>
                              <span className="text-zinc-400">{formatRelativeTime(run.createdAt)}</span>
                              <button
                                type="button"
                                disabled={loadingRunId === run.id}
                                onClick={() => void handleInspectRun(run.id)}
                                className="rounded border border-zinc-300 px-2.5 py-1 text-[11px] font-sans font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap shrink-0"
                              >
                                {loadingRunId === run.id ? 'Loading...' : 'Inspect'}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="rounded-lg border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400">
                Select an AI Agent on the left to inspect its objective, tools, limits, and execution history.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
