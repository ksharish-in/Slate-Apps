/**
 * Slate Signal Workspace — Deterministic Monitoring Rule Builder, Real Event Ingestion,
 * Priority Alert Queue (Explicitly separating Rule-Based Alerts vs AI Observations),
 * Assignment, Escalation, Resolution Tracking & Monitoring History.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import type {
  SignalAlertOrigin,
  SignalAlertRecord,
  SignalAlertStatus,
  SignalPriority,
  SignalRuleOperator,
  SignalSourceType,
  SignalWorkspacePayload,
} from '../../../lib/signal/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { DevDemoTag } from '../widgets/DashboardWidget';

type SignalTab = 'alerts' | 'rules' | 'ingestion' | 'history';

const OPERATOR_LABELS: Record<SignalRuleOperator, string> = {
  gt: '> Greater than',
  gte: '>= Greater than or equal',
  lt: '< Less than',
  lte: '<= Less than or equal',
  eq: '= Equals',
  neq: '!= Not equal',
  contains: 'Contains text',
  pct_change_gt: '% Change > threshold',
};

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function priorityTextClass(priority: SignalPriority): string {
  switch (priority) {
    case 'critical':
      return 'text-red-700 dark:text-red-400 font-semibold';
    case 'high':
      return 'text-amber-700 dark:text-amber-400 font-semibold';
    case 'medium':
      return 'text-zinc-800 dark:text-zinc-200 font-medium';
    case 'low':
      return 'text-zinc-500 dark:text-zinc-400';
  }
}

export function SlateSignalWorkspace({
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
  const canManageRules =
    permissions.includes('signal.manage_rules') || permissions.includes('org.manage');
  const canTriage = permissions.includes('signal.triage') || permissions.includes('org.manage');

  const [tab, setTab] = useState<SignalTab>('alerts');
  const [data, setData] = useState<SignalWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Alert filters & inline actions
  const [originFilter, setOriginFilter] = useState<'all' | SignalAlertOrigin>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | SignalAlertStatus>('all');
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);
  const [activeActionAlertId, setActiveActionAlertId] = useState<string | null>(null);
  const [activeActionKind, setActiveActionKind] = useState<'assign' | 'escalate' | 'resolve' | null>(
    null,
  );
  const [actionInput, setActionInput] = useState('');

  // AI observation generator
  const [obsFocusPrompt, setObsFocusPrompt] = useState('');
  const [generatingObs, setGeneratingObs] = useState(false);

  // Rule builder form
  const [ruleName, setRuleName] = useState('');
  const [ruleSourceId, setRuleSourceId] = useState('');
  const [ruleMetricKey, setRuleMetricKey] = useState('api_error_rate_pct');
  const [ruleOperator, setRuleOperator] = useState<SignalRuleOperator>('gt');
  const [ruleThresholdVal, setRuleThresholdVal] = useState('2.5');
  const [ruleThresholdText, setRuleThresholdText] = useState('');
  const [rulePriority, setRulePriority] = useState<SignalPriority>('critical');
  const [ruleEscalationTarget, setRuleEscalationTarget] = useState('On-Call Engineering Lead');
  const [ruleSlaMinutes, setRuleSlaMinutes] = useState('30');
  const [submittingRule, setSubmittingRule] = useState(false);
  const [togglingRuleId, setTogglingRuleId] = useState<string | null>(null);

  // Source registration form
  const [sourceName, setSourceName] = useState('');
  const [sourceKey, setSourceKey] = useState('');
  const [sourceType, setSourceType] = useState<SignalSourceType>('webhook');
  const [sourceDescription, setSourceDescription] = useState('');
  const [submittingSource, setSubmittingSource] = useState(false);

  // Event ingestion form
  const [ingestSourceId, setIngestSourceId] = useState('');
  const [ingestEventType, setIngestEventType] = useState('metric.sample');
  const [ingestMetricKey, setIngestMetricKey] = useState('');
  const [ingestMetricVal, setIngestMetricVal] = useState('');
  const [ingestPrevVal, setIngestPrevVal] = useState('');
  const [ingestTextVal, setIngestTextVal] = useState('');
  const [ingestingEvent, setIngestingEvent] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setError(null);
    try {
      const payload = await slateApi.getSignalWorkspace();
      setData(payload);
      if (payload.sources.length > 0 && !ingestSourceId) {
        setIngestSourceId(payload.sources[0].id);
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate Signal workspace.');
    } finally {
      setLoading(false);
    }
  }, [ingestSourceId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const filteredAlerts = useMemo(() => {
    if (!data) return [];
    return data.alerts.filter((alert) => {
      if (originFilter !== 'all' && alert.origin !== originFilter) return false;
      if (statusFilter !== 'all' && alert.status !== statusFilter) return false;
      return true;
    });
  }, [data, originFilter, statusFilter]);

  const handleAlertAction = async (
    alert: SignalAlertRecord,
    action: 'assign' | 'acknowledge' | 'escalate' | 'resolve',
    inputValue?: string,
  ) => {
    if (!canTriage) return;
    setError(null);
    setSuccess(null);
    setBusyAlertId(alert.id);
    try {
      await slateApi.actOnSignalAlert(alert.id, {
        action,
        assignedToName: action === 'assign' ? inputValue?.trim() || 'Operations Lead' : undefined,
        escalatedTo: action === 'escalate' ? inputValue?.trim() || 'VP Operations' : undefined,
        resolutionNote: action === 'resolve' ? inputValue?.trim() || 'Resolved by operator.' : undefined,
      });
      setActiveActionAlertId(null);
      setActiveActionKind(null);
      setActionInput('');
      setSuccess(`Alert "${alert.title}" updated (${action}).`);
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update alert.');
    } finally {
      setBusyAlertId(null);
    }
  };

  const handleGenerateAiObservation = async () => {
    if (!canTriage) return;
    setError(null);
    setSuccess(null);
    setGeneratingObs(true);
    try {
      const res = await slateApi.generateSignalAiObservation({
        focusPrompt: obsFocusPrompt.trim() || undefined,
      });
      setObsFocusPrompt('');
      setSuccess(`AI-generated observation created and labeled separately: "${res.alert.title}".`);
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to generate AI observation.');
    } finally {
      setGeneratingObs(false);
    }
  };

  const handleCreateRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRules) return;
    setError(null);
    setSuccess(null);
    setSubmittingRule(true);
    try {
      const isTextOp = ruleOperator === 'contains';
      const parsedNum = !isTextOp && ruleThresholdVal.trim() !== '' ? Number(ruleThresholdVal) : null;
      const res = await slateApi.createSignalRule({
        sourceId: ruleSourceId || null,
        name: ruleName.trim(),
        metricKey: ruleMetricKey.trim(),
        operator: ruleOperator,
        thresholdValue: parsedNum !== null && Number.isFinite(parsedNum) ? parsedNum : null,
        thresholdText: isTextOp ? ruleThresholdText.trim() : null,
        priority: rulePriority,
        escalationTarget: ruleEscalationTarget.trim() || null,
        escalationSlaMinutes: Math.max(5, Number(ruleSlaMinutes) || 60),
      });
      setRuleName('');
      setSuccess(`Deterministic monitoring rule "${res.rule.name}" created.`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create monitoring rule.');
    } finally {
      setSubmittingRule(false);
    }
  };

  const handleToggleRule = async (ruleId: string, isEnabled: boolean) => {
    if (!canManageRules) return;
    setError(null);
    setTogglingRuleId(ruleId);
    try {
      await slateApi.toggleSignalRule(ruleId, isEnabled);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to toggle rule.');
    } finally {
      setTogglingRuleId(null);
    }
  };

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRules) return;
    setError(null);
    setSuccess(null);
    setSubmittingSource(true);
    try {
      const res = await slateApi.createSignalSource({
        name: sourceName.trim(),
        sourceKey: sourceKey.trim().toLowerCase(),
        sourceType,
        description: sourceDescription.trim() || null,
      });
      setSourceName('');
      setSourceKey('');
      setSourceDescription('');
      setIngestSourceId(res.source.id);
      setSuccess(`Configured event source "${res.source.name}" registered.`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to register event source.');
    } finally {
      setSubmittingSource(false);
    }
  };

  const handleIngestEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRules || !ingestSourceId) return;
    setError(null);
    setSuccess(null);
    setIngestingEvent(true);
    try {
      const res = await slateApi.ingestSignalEvent({
        sourceId: ingestSourceId,
        eventType: ingestEventType.trim(),
        metricKey: ingestMetricKey.trim(),
        metricValue: ingestMetricVal.trim() !== '' ? Number(ingestMetricVal) : null,
        previousValue: ingestPrevVal.trim() !== '' ? Number(ingestPrevVal) : null,
        textValue: ingestTextVal.trim() || null,
      });
      if (res.triggeredAlerts.length > 0) {
        setSuccess(
          `Event ingested (${res.event.metricKey}). ${res.triggeredAlerts.length} deterministic rule alert(s) triggered and synced to Command Center.`,
        );
      } else {
        setSuccess(
          `Event ingested (${res.event.metricKey}). Evaluated ${res.event.evaluatedRulesCount} active rule(s); no threshold breached.`,
        );
      }
      setIngestMetricVal('');
      setIngestPrevVal('');
      setIngestTextVal('');
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to ingest event.');
    } finally {
      setIngestingEvent(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2.5 py-12 text-sm text-zinc-500 dark:text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Loading Slate Signal monitoring console...</span>
      </div>
    );
  }

  const hasDemo = data?.alerts.some((a) => a.isDemo) || data?.rules.some((r) => r.isDemo) || false;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              Slate Signal
            </h1>
            {hasDemo && <DevDemoTag label="Includes review demo data" />}
          </div>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Real event ingestion, deterministic threshold rules, alert triage, and separated AI observations for{' '}
            <span className="font-medium text-zinc-900 dark:text-zinc-200">{organizationName}</span> ·{' '}
            {workspaceName}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadWorkspace()}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      {data?.migrationPending && (
        <FeedbackBanner
          variant="info"
          message="Slate Signal database tables are not yet applied in Supabase. Apply migration 20261129001200_slate_scout_signal_pulse_tables.sql to persist rules, events, alerts, and history."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {success && <FeedbackBanner variant="success" message={success} />}

      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Rule-based alerts
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.counts.openRuleAlerts ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">Open deterministic</p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            AI observations
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.counts.openAiObservations ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">Separate review lane</p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Escalated
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-red-700 tabular-nums dark:text-red-400">
            {data?.counts.escalatedAlerts ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">Active escalation</p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Active rules
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.counts.activeRules ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
            {data?.counts.resolvedAlerts ?? 0} resolved alerts
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            30d events / usage
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.usage.requests30d ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
            {data?.sources.length ?? 0} real source(s)
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="inline-flex flex-wrap rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {(
            [
              { id: 'alerts', label: `Alert Queue (${data?.alerts.length ?? 0})` },
              { id: 'rules', label: `Rule Builder (${data?.rules.length ?? 0})` },
              { id: 'ingestion', label: `Event Ingestion (${data?.events.length ?? 0})` },
              { id: 'history', label: `History (${data?.history.length ?? 0})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === item.id
                  ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Deterministic threshold alerts and AI observations are strictly separated by provenance.
        </p>
      </div>

      {/* TAB 1: ALERT QUEUE */}
      {tab === 'alerts' && (
        <div className="space-y-4">
          {/* Filters + AI observation trigger */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-md border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
                {(
                  [
                    { id: 'all', label: 'All origins' },
                    { id: 'rule_based', label: 'Rule-based only' },
                    { id: 'ai_observation', label: 'AI observations only' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setOriginFilter(opt.id)}
                    className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                      originFilter === opt.id
                        ? 'bg-white text-zinc-950 shadow-2xs dark:bg-zinc-800 dark:text-[#86BC25]'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <select
                aria-label="Filter alerts by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | SignalAlertStatus)}
                className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
              >
                <option value="all">All statuses</option>
                <option value="open">Open</option>
                <option value="acknowledged">Acknowledged</option>
                <option value="escalated">Escalated</option>
                <option value="resolved">Resolved</option>
              </select>
            </div>

            {canTriage && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={obsFocusPrompt}
                  onChange={(e) => setObsFocusPrompt(e.target.value)}
                  placeholder="Optional focus for AI observation..."
                  className="h-8 w-56 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <button
                  type="button"
                  disabled={generatingObs}
                  onClick={() => void handleGenerateAiObservation()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {generatingObs ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                  )}
                  <span>Generate AI observation</span>
                </button>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            {filteredAlerts.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <Activity className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  No alerts match the selected filter
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Ingest real events from configured sources to evaluate deterministic threshold rules.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {filteredAlerts.map((alert) => {
                  const isRuleBased = alert.origin === 'rule_based';
                  const isBusy = busyAlertId === alert.id;
                  const showingInlineForm = activeActionAlertId === alert.id && activeActionKind !== null;

                  return (
                    <li key={alert.id} className="px-5 py-4 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          {/* Explicit provenance header — never relies on color alone */}
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                            {isRuleBased ? (
                              <span className="inline-flex items-center gap-1 font-mono font-semibold uppercase tracking-wide text-zinc-900 dark:text-zinc-100">
                                <ShieldAlert className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                                Deterministic Rule Alert
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 font-mono font-semibold uppercase tracking-wide text-sky-700 dark:text-sky-400">
                                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                                AI-Generated Observation (Advisory)
                              </span>
                            )}
                            <span className="text-zinc-400">·</span>
                            <span className={`font-mono uppercase ${priorityTextClass(alert.priority)}`}>
                              {alert.priority} priority
                            </span>
                            <span className="text-zinc-400">·</span>
                            <span className="font-mono uppercase text-zinc-600 dark:text-zinc-400">
                              {alert.status}
                            </span>
                            {alert.escalationLevel > 0 && (
                              <>
                                <span className="text-zinc-400">·</span>
                                <span className="font-mono text-red-700 dark:text-red-400 tabular-nums">
                                  L{alert.escalationLevel} escalated to {alert.escalatedTo ?? 'On-Call'}
                                </span>
                              </>
                            )}
                            {alert.isDemo && <DevDemoTag label="Demo" />}
                          </div>

                          <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                            {alert.title}
                          </h3>
                          <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                            {alert.summary}
                          </p>

                          {/* Rule expression & observed metrics */}
                          {isRuleBased && (alert.ruleExpression || alert.observedValue) && (
                            <p className="font-mono text-[11px] text-zinc-600 tabular-nums dark:text-zinc-400">
                              Rule: <span className="text-zinc-900 dark:text-zinc-200">{alert.ruleExpression ?? '—'}</span>
                              {alert.observedValue ? ` · Observed: ${alert.observedValue}` : ''}
                              {alert.thresholdDisplay ? ` · Threshold: ${alert.thresholdDisplay}` : ''}
                            </p>
                          )}

                          {/* Assignment, Resolution & Timestamp */}
                          <p className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                            Assigned: <span className="font-medium text-zinc-700 dark:text-zinc-300">{alert.assignedToName ?? 'Unassigned'}</span> ·{' '}
                            Created {formatDateTime(alert.createdAt)}
                            {alert.resolvedAt ? ` · Resolved ${formatDateTime(alert.resolvedAt)}` : ''}
                            {alert.resolutionNote ? ` — "${alert.resolutionNote}"` : ''}
                          </p>
                        </div>

                        {/* Triage Actions */}
                        {canTriage && alert.status !== 'resolved' && (
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {alert.status === 'open' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleAlertAction(alert, 'acknowledge')}
                                className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                              >
                                <Clock className="h-3 w-3" aria-hidden="true" />
                                <span>Acknowledge</span>
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setActiveActionAlertId(alert.id);
                                setActiveActionKind('assign');
                                setActionInput(alert.assignedToName ?? '');
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              <UserCheck className="h-3 w-3" aria-hidden="true" />
                              <span>Assign</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setActiveActionAlertId(alert.id);
                                setActiveActionKind('escalate');
                                setActionInput(alert.escalatedTo ?? 'VP Operations');
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:bg-zinc-900 dark:text-red-400 dark:hover:bg-red-950/40"
                            >
                              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                              <span>Escalate</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setActiveActionAlertId(alert.id);
                                setActiveActionKind('resolve');
                                setActionInput('');
                              }}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#86BC25] px-2.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              <span>Resolve</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {showingInlineForm && (
                        <div className="flex flex-wrap items-center gap-2 rounded-md border border-zinc-200 bg-zinc-50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                          <input
                            type="text"
                            value={actionInput}
                            onChange={(e) => setActionInput(e.target.value)}
                            placeholder={
                              activeActionKind === 'assign'
                                ? 'Assignee name (e.g. Elena Rostova)'
                                : activeActionKind === 'escalate'
                                  ? 'Escalation target (e.g. VP Engineering)'
                                  : 'Resolution note explaining root cause & fix'
                            }
                            className="h-8 min-w-[240px] flex-1 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleAlertAction(alert, activeActionKind, actionInput)
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-md bg-zinc-900 px-3 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950"
                          >
                            {isBusy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                            <span>Confirm {activeActionKind}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveActionAlertId(null);
                              setActiveActionKind(null);
                              setActionInput('');
                            }}
                            className="h-8 px-2 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: RULE BUILDER */}
      {tab === 'rules' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Deterministic threshold rules
              </h2>
              <span className="font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {data?.rules.length ?? 0} total
              </span>
            </div>

            {!data || data.rules.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <AlertTriangle className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  No threshold rules configured
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Build deterministic rules on the right to evaluate incoming events automatically.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {data.rules.map((rule) => {
                  const source = data.sources.find((s) => s.id === rule.sourceId);
                  return (
                    <li key={rule.id} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                            {rule.name}
                          </h3>
                          {rule.isDemo && <DevDemoTag label="Demo" />}
                        </div>
                        <p className="font-mono text-xs text-zinc-700 tabular-nums dark:text-zinc-300">
                          {rule.metricKey} {rule.operator}{' '}
                          {rule.operator === 'contains'
                            ? `"${rule.thresholdText ?? ''}"`
                            : rule.thresholdValue ?? '—'}
                        </p>
                        <p className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                          <span className={`font-mono uppercase ${priorityTextClass(rule.priority)}`}>
                            {rule.priority}
                          </span>{' '}
                          · Source: {source ? source.name : 'Any configured source'} · Escalation:{' '}
                          {rule.escalationTarget ?? 'Unassigned'} ({rule.escalationSlaMinutes}m SLA) ·{' '}
                          {rule.triggerCount} triggers
                        </p>
                      </div>

                      {canManageRules && (
                        <button
                          type="button"
                          disabled={togglingRuleId === rule.id}
                          onClick={() => void handleToggleRule(rule.id, !rule.isEnabled)}
                          className={`inline-flex h-8 items-center rounded-md border px-3 text-xs font-medium shrink-0 ${
                            rule.isEnabled
                              ? 'border-[#86BC25]/50 text-[#4B6E10] hover:bg-[#86BC25]/10 dark:text-[#86BC25]'
                              : 'border-zinc-300 text-zinc-500 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
                          }`}
                        >
                          {rule.isEnabled ? 'Enabled' : 'Paused'}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {canManageRules && (
            <form
              onSubmit={handleCreateRule}
              className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3.5 h-fit dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Create threshold rule
              </h2>

              <div className="space-y-1">
                <label htmlFor="sig-rule-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Rule name
                </label>
                <input
                  id="sig-rule-name"
                  type="text"
                  required
                  value={ruleName}
                  onChange={(e) => setRuleName(e.target.value)}
                  placeholder="API Error Rate Breach (>2.5%)"
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="sig-rule-source" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Event source scope
                </label>
                <select
                  id="sig-rule-source"
                  value={ruleSourceId}
                  onChange={(e) => setRuleSourceId(e.target.value)}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="">Any configured event source</option>
                  {data?.sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.sourceKey})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="sig-rule-metric" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Metric key
                  </label>
                  <input
                    id="sig-rule-metric"
                    type="text"
                    required
                    value={ruleMetricKey}
                    onChange={(e) => setRuleMetricKey(e.target.value)}
                    placeholder="api_error_rate_pct"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="sig-rule-op" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Operator
                  </label>
                  <select
                    id="sig-rule-op"
                    value={ruleOperator}
                    onChange={(e) => setRuleOperator(e.target.value as SignalRuleOperator)}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {Object.entries(OPERATOR_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                {ruleOperator === 'contains' ? (
                  <div className="space-y-1">
                    <label htmlFor="sig-rule-text" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Threshold substring
                    </label>
                    <input
                      id="sig-rule-text"
                      type="text"
                      required
                      value={ruleThresholdText}
                      onChange={(e) => setRuleThresholdText(e.target.value)}
                      placeholder="timeout"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label htmlFor="sig-rule-val" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Threshold value
                    </label>
                    <input
                      id="sig-rule-val"
                      type="number"
                      step="any"
                      required
                      value={ruleThresholdVal}
                      onChange={(e) => setRuleThresholdVal(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <label htmlFor="sig-rule-prio" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Alert priority
                  </label>
                  <select
                    id="sig-rule-prio"
                    value={rulePriority}
                    onChange={(e) => setRulePriority(e.target.value as SignalPriority)}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    <option value="critical">Critical</option>
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 space-y-1">
                  <label htmlFor="sig-rule-esc" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Escalation target
                  </label>
                  <input
                    id="sig-rule-esc"
                    type="text"
                    value={ruleEscalationTarget}
                    onChange={(e) => setRuleEscalationTarget(e.target.value)}
                    placeholder="On-Call SRE"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="sig-rule-sla" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    SLA (min)
                  </label>
                  <input
                    id="sig-rule-sla"
                    type="number"
                    min={5}
                    value={ruleSlaMinutes}
                    onChange={(e) => setRuleSlaMinutes(e.target.value)}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submittingRule}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
              >
                {submittingRule && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>Save deterministic rule</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* TAB 3: EVENT INGESTION & REAL SOURCES */}
      {tab === 'ingestion' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Ingest Event */}
            {canManageRules && (
              <form
                onSubmit={handleIngestEvent}
                className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3.5 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <div>
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Ingest event &amp; evaluate rules
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Events must originate from a registered source. Matching threshold rules fire deterministic alerts immediately.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="sig-ing-src" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Configured source
                    </label>
                    <select
                      id="sig-ing-src"
                      required
                      value={ingestSourceId}
                      onChange={(e) => setIngestSourceId(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      {data?.sources.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sig-ing-type" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Event type
                    </label>
                    <input
                      id="sig-ing-type"
                      type="text"
                      required
                      value={ingestEventType}
                      onChange={(e) => setIngestEventType(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="sig-ing-metric" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Metric key
                    </label>
                    <input
                      id="sig-ing-metric"
                      type="text"
                      required
                      value={ingestMetricKey}
                      onChange={(e) => setIngestMetricKey(e.target.value)}
                      placeholder="invoice_variance_pct"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sig-ing-val" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Metric value
                    </label>
                    <input
                      id="sig-ing-val"
                      type="number"
                      step="any"
                      value={ingestMetricVal}
                      onChange={(e) => setIngestMetricVal(e.target.value)}
                      placeholder="14.2"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sig-ing-prev" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Previous value
                    </label>
                    <input
                      id="sig-ing-prev"
                      type="number"
                      step="any"
                      value={ingestPrevVal}
                      onChange={(e) => setIngestPrevVal(e.target.value)}
                      placeholder="10.0"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="sig-ing-text" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Text message (optional, for substring rules)
                  </label>
                  <input
                    id="sig-ing-text"
                    type="text"
                    value={ingestTextVal}
                    onChange={(e) => setIngestTextVal(e.target.value)}
                    placeholder="Optional event text payload"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                <button
                  type="submit"
                  disabled={ingestingEvent || !ingestSourceId}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                >
                  {ingestingEvent ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Ingest event</span>
                </button>
              </form>
            )}

            {/* Register Event Source */}
            {canManageRules && (
              <form
                onSubmit={handleCreateSource}
                className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3.5 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Register configured event source
                </h2>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="sig-src-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Source name
                    </label>
                    <input
                      id="sig-src-name"
                      type="text"
                      required
                      value={sourceName}
                      onChange={(e) => setSourceName(e.target.value)}
                      placeholder="Stripe Billing Webhooks"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sig-src-key" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Source key
                    </label>
                    <input
                      id="sig-src-key"
                      type="text"
                      required
                      value={sourceKey}
                      onChange={(e) => setSourceKey(e.target.value)}
                      placeholder="stripe_billing_webhook"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="sig-src-type" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Source type
                    </label>
                    <select
                      id="sig-src-type"
                      value={sourceType}
                      onChange={(e) => setSourceType(e.target.value as SignalSourceType)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="webhook">Webhook</option>
                      <option value="api_poll">API Poll</option>
                      <option value="internal_module">Internal Module</option>
                      <option value="kpi_threshold">KPI Threshold</option>
                      <option value="manual_ingest">Manual Ingest</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="sig-src-desc" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Description
                    </label>
                    <input
                      id="sig-src-desc"
                      type="text"
                      value={sourceDescription}
                      onChange={(e) => setSourceDescription(e.target.value)}
                      placeholder="Invoice failure & dispute feed"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={submittingSource}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-zinc-300 bg-zinc-900 px-4 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-950"
                >
                  {submittingSource ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Register event source</span>
                </button>
              </form>
            )}
          </div>

          {/* Recent Events Log */}
          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Recent ingested events ({data?.events.length ?? 0})
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Metric</th>
                    <th className="px-4 py-2.5 font-medium">Event type</th>
                    <th className="px-4 py-2.5 font-medium text-right">Observed</th>
                    <th className="px-4 py-2.5 font-medium text-right">Rules evaluated</th>
                    <th className="px-4 py-2.5 font-medium text-right">Alerts fired</th>
                    <th className="px-4 py-2.5 font-medium text-right">Occurred</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {(data?.events ?? []).map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-4 py-2.5 font-mono font-medium text-zinc-900 dark:text-zinc-100">
                        {ev.metricKey}
                      </td>
                      <td className="px-4 py-2.5 text-zinc-600 dark:text-zinc-400">{ev.eventType}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                        {ev.metricValue !== null ? ev.metricValue : ev.textValue ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                        {ev.evaluatedRulesCount}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
                        {ev.triggeredAlertsCount}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                        {formatDateTime(ev.occurredAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: MONITORING HISTORY */}
      {tab === 'history' && (
        <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
              Monitoring &amp; triage audit history
            </h2>
          </div>
          {!data || data.history.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
              No monitoring history recorded yet.
            </div>
          ) : (
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {data.history.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
                  <div className="min-w-0">
                    <p className="text-zinc-900 dark:text-zinc-100">{item.detail}</p>
                    <p className="mt-0.5 text-zinc-500 dark:text-zinc-400">
                      <span className="font-mono uppercase">{item.actionType.replace(/_/g, ' ')}</span> ·{' '}
                      {item.actorName}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-zinc-400 tabular-nums shrink-0">
                    {formatDateTime(item.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
