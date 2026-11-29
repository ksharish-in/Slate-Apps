/**
 * Server-Only Slate Signal Service (Supabase + Deterministic Rule Evaluation + Alert Lifecycle).
 *
 * Governance Invariants:
 * - Strictly distinguishes `origin: 'rule_based'` alerts from `origin: 'ai_observation'`.
 * - Every triggered alert syncs into Command Center (`priority_alerts`) and notifies operators.
 * - Full audit trail recorded in `signal_history` and usage tracked in `module_usage_events`.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createWorkspaceNotification,
  isMigrationPendingError,
  loadModuleUsageSummary,
  recordModuleUsage,
} from '../bi/usage';
import type { Database } from '../supabase/types';
import { evaluateSignalRulesAgainstEvent, generateAiSignalObservation } from './evaluator';
import type {
  SignalAlertOrigin,
  SignalAlertRecord,
  SignalAlertStatus,
  SignalEventRecord,
  SignalHistoryActionType,
  SignalHistoryRecord,
  SignalPriority,
  SignalRuleOperator,
  SignalRuleRecord,
  SignalSourceRecord,
  SignalSourceType,
  SignalWorkspacePayload,
} from './types';

function mapSource(row: Record<string, unknown>): SignalSourceRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    sourceKey: String(row.source_key),
    sourceType: row.source_type as SignalSourceType,
    description: row.description ? String(row.description) : null,
    isEnabled: Boolean(row.is_enabled),
    lastEventAt: row.last_event_at ? String(row.last_event_at) : null,
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

function mapRule(row: Record<string, unknown>): SignalRuleRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    sourceId: row.source_id ? String(row.source_id) : null,
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    metricKey: String(row.metric_key),
    operator: row.operator as SignalRuleOperator,
    thresholdValue: row.threshold_value !== null && row.threshold_value !== undefined ? Number(row.threshold_value) : null,
    thresholdText: row.threshold_text ? String(row.threshold_text) : null,
    priority: row.priority as SignalPriority,
    escalationTarget: row.escalation_target ? String(row.escalation_target) : null,
    escalationSlaMinutes: Number(row.escalation_sla_minutes ?? 60),
    isEnabled: Boolean(row.is_enabled),
    lastTriggeredAt: row.last_triggered_at ? String(row.last_triggered_at) : null,
    triggerCount: Number(row.trigger_count ?? 0),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

function mapEvent(row: Record<string, unknown>): SignalEventRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    sourceId: String(row.source_id),
    eventType: String(row.event_type),
    metricKey: String(row.metric_key),
    metricValue: row.metric_value !== null && row.metric_value !== undefined ? Number(row.metric_value) : null,
    previousValue: row.previous_value !== null && row.previous_value !== undefined ? Number(row.previous_value) : null,
    textValue: row.text_value ? String(row.text_value) : null,
    payload: (row.payload_json as Record<string, unknown>) ?? {},
    evaluatedRulesCount: Number(row.evaluated_rules_count ?? 0),
    triggeredAlertsCount: Number(row.triggered_alerts_count ?? 0),
    occurredAt: String(row.occurred_at),
    isDemo: Boolean(row.is_demo),
  };
}

function mapAlert(row: Record<string, unknown>): SignalAlertRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    sourceId: row.source_id ? String(row.source_id) : null,
    ruleId: row.rule_id ? String(row.rule_id) : null,
    eventId: row.event_id ? String(row.event_id) : null,
    origin: row.origin as SignalAlertOrigin,
    priority: row.priority as SignalPriority,
    status: row.status as SignalAlertStatus,
    title: String(row.title),
    summary: String(row.summary),
    ruleExpression: row.rule_expression ? String(row.rule_expression) : null,
    observedValue: row.observed_value ? String(row.observed_value) : null,
    thresholdDisplay: row.threshold_display ? String(row.threshold_display) : null,
    assignedToUserId: row.assigned_to_user_id ? String(row.assigned_to_user_id) : null,
    assignedToName: row.assigned_to_name ? String(row.assigned_to_name) : null,
    escalatedTo: row.escalated_to ? String(row.escalated_to) : null,
    escalationLevel: Number(row.escalation_level ?? 0),
    escalatedAt: row.escalated_at ? String(row.escalated_at) : null,
    acknowledgedAt: row.acknowledged_at ? String(row.acknowledged_at) : null,
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    resolutionNote: row.resolution_note ? String(row.resolution_note) : null,
    evidence: (row.evidence_json as Record<string, unknown>) ?? {},
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapHistory(row: Record<string, unknown>): SignalHistoryRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    alertId: row.alert_id ? String(row.alert_id) : null,
    ruleId: row.rule_id ? String(row.rule_id) : null,
    eventId: row.event_id ? String(row.event_id) : null,
    actionType: row.action_type as SignalHistoryActionType,
    actorName: String(row.actor_name ?? 'System'),
    detail: String(row.detail),
    createdAt: String(row.created_at),
  };
}

function toCommandCenterSeverity(priority: SignalPriority): 'critical' | 'high' | 'medium' {
  if (priority === 'critical') return 'critical';
  if (priority === 'high') return 'high';
  return 'medium';
}

export async function loadSignalWorkspace(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  workspaceId: string,
): Promise<SignalWorkspacePayload> {
  const db = supabase as unknown as SupabaseClient;
  const [sourcesRes, rulesRes, eventsRes, alertsRes, historyRes, usage] = await Promise.all([
    db
      .from('signal_sources')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(50),
    db
      .from('signal_rules')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('signal_events')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('occurred_at', { ascending: false })
      .limit(60),
    db
      .from('signal_alerts')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('signal_history')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(80),
    loadModuleUsageSummary(supabase, organizationId, 'signal'),
  ]);

  if (sourcesRes.error && isMigrationPendingError(sourcesRes.error)) {
    return {
      migrationPending: true,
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
      usage,
    };
  }

  const sources = ((sourcesRes.data ?? []) as Record<string, unknown>[]).map(mapSource);
  const rules = ((rulesRes.data ?? []) as Record<string, unknown>[]).map(mapRule);
  const events = ((eventsRes.data ?? []) as Record<string, unknown>[]).map(mapEvent);
  const alerts = ((alertsRes.data ?? []) as Record<string, unknown>[]).map(mapAlert);
  const history = ((historyRes.data ?? []) as Record<string, unknown>[]).map(mapHistory);

  return {
    migrationPending: false,
    sources,
    rules,
    events,
    alerts,
    history,
    counts: {
      openRuleAlerts: alerts.filter((a) => a.origin === 'rule_based' && a.status !== 'resolved').length,
      openAiObservations: alerts.filter((a) => a.origin === 'ai_observation' && a.status !== 'resolved').length,
      escalatedAlerts: alerts.filter((a) => a.status === 'escalated').length,
      resolvedAlerts: alerts.filter((a) => a.status === 'resolved').length,
      activeRules: rules.filter((r) => r.isEnabled).length,
    },
    usage,
  };
}

export async function createSignalSource(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  name: string;
  sourceKey: string;
  sourceType: SignalSourceType;
  description?: string | null;
}): Promise<SignalSourceRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('signal_sources')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      name: params.name,
      source_key: params.sourceKey.toLowerCase(),
      source_type: params.sourceType,
      description: params.description ?? null,
      is_enabled: true,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to register event source.');
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'signal',
    operation: 'create_source',
  });

  return mapSource(data as Record<string, unknown>);
}

export async function createSignalRule(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  sourceId?: string | null;
  name: string;
  description?: string | null;
  metricKey: string;
  operator: SignalRuleOperator;
  thresholdValue?: number | null;
  thresholdText?: string | null;
  priority: SignalPriority;
  escalationTarget?: string | null;
  escalationSlaMinutes?: number;
}): Promise<SignalRuleRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('signal_rules')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      source_id: params.sourceId ?? null,
      name: params.name,
      description: params.description ?? null,
      metric_key: params.metricKey,
      operator: params.operator,
      threshold_value: params.thresholdValue ?? null,
      threshold_text: params.thresholdText ?? null,
      priority: params.priority,
      escalation_target: params.escalationTarget ?? null,
      escalation_sla_minutes: params.escalationSlaMinutes ?? 60,
      is_enabled: true,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to create monitoring rule.');
  }

  const rule = mapRule(data as Record<string, unknown>);
  await db.from('signal_history').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    rule_id: rule.id,
    action_type: 'rule_updated',
    actor_user_id: params.userId,
    actor_name: params.actorName,
    detail: `Created deterministic rule "${rule.name}" (${rule.metricKey} ${rule.operator} ${rule.thresholdValue ?? rule.thresholdText ?? ''}).`,
  });

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'signal',
    operation: 'create_rule',
  });

  return rule;
}

export async function toggleSignalRule(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  ruleId: string;
  isEnabled: boolean;
}): Promise<SignalRuleRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('signal_rules')
    .update({ is_enabled: params.isEnabled })
    .eq('organization_id', params.organizationId)
    .eq('id', params.ruleId)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to update monitoring rule.');
  }
  const rule = mapRule(data as Record<string, unknown>);

  await db.from('signal_history').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    rule_id: rule.id,
    action_type: 'rule_updated',
    actor_user_id: params.userId,
    actor_name: params.actorName,
    detail: `${params.isEnabled ? 'Enabled' : 'Paused'} monitoring rule "${rule.name}".`,
  });

  return rule;
}

export async function ingestSignalEventAndEvaluate(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  sourceId: string;
  eventType: string;
  metricKey: string;
  metricValue?: number | null;
  previousValue?: number | null;
  textValue?: string | null;
  payload?: Record<string, unknown>;
}): Promise<{
  event: SignalEventRecord;
  triggeredAlerts: SignalAlertRecord[];
}> {
  const startedAt = Date.now();
  const db = params.supabase as unknown as SupabaseClient;

  // Verify source belongs to active organization
  const { data: sourceRow, error: srcErr } = await db
    .from('signal_sources')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('id', params.sourceId)
    .single();

  if (srcErr || !sourceRow) {
    throw new Error('Configured event source not found in this organization.');
  }

  const { data: rulesData } = await db
    .from('signal_rules')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .eq('is_enabled', true);

  const rules = ((rulesData ?? []) as Record<string, unknown>[]).map(mapRule);
  const evaluation = evaluateSignalRulesAgainstEvent(
    {
      sourceId: params.sourceId,
      eventType: params.eventType,
      metricKey: params.metricKey,
      metricValue: params.metricValue ?? null,
      previousValue: params.previousValue ?? null,
      textValue: params.textValue ?? null,
    },
    rules,
  );

  const now = new Date().toISOString();
  const { data: eventRow, error: evErr } = await db
    .from('signal_events')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      source_id: params.sourceId,
      event_type: params.eventType,
      metric_key: params.metricKey,
      metric_value: params.metricValue ?? null,
      previous_value: params.previousValue ?? null,
      text_value: params.textValue ?? null,
      payload_json: params.payload ?? {},
      evaluated_rules_count: evaluation.evaluatedCount,
      triggered_alerts_count: evaluation.matches.length,
      occurred_at: now,
      is_demo: false,
    })
    .select('*')
    .single();

  if (evErr || !eventRow) {
    throw new Error(evErr?.message ?? 'Unable to ingest signal event.');
  }
  const event = mapEvent(eventRow as Record<string, unknown>);

  await db
    .from('signal_sources')
    .update({ last_event_at: now })
    .eq('organization_id', params.organizationId)
    .eq('id', params.sourceId);

  await db.from('signal_history').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    event_id: event.id,
    action_type: 'event_ingested',
    actor_user_id: params.userId,
    actor_name: params.actorName,
    detail: `Ingested event "${event.eventType}" (${event.metricKey}=${event.metricValue ?? event.textValue ?? 'n/a'}) from ${(sourceRow as { name: string }).name}; evaluated ${evaluation.evaluatedCount} rule(s).`,
  });

  const triggeredAlerts: SignalAlertRecord[] = [];
  for (const match of evaluation.matches) {
    const { data: alertRow } = await db
      .from('signal_alerts')
      .insert({
        organization_id: params.organizationId,
        workspace_id: params.workspaceId,
        source_id: params.sourceId,
        rule_id: match.rule.id,
        event_id: event.id,
        origin: 'rule_based',
        priority: match.rule.priority,
        status: 'open',
        title: `${match.rule.name} (${match.ruleExpression})`,
        summary: match.summary,
        rule_expression: match.ruleExpression,
        observed_value: match.observedValue,
        threshold_display: match.thresholdDisplay,
        escalated_to: match.rule.escalationTarget,
        escalation_level: 0,
        evidence_json: {
          sourceName: (sourceRow as { name: string }).name,
          eventType: event.eventType,
          metricKey: event.metricKey,
          metricValue: event.metricValue,
          previousValue: event.previousValue,
        },
        is_demo: false,
      })
      .select('*')
      .single();

    if (alertRow) {
      const alert = mapAlert(alertRow as Record<string, unknown>);
      triggeredAlerts.push(alert);

      await db
        .from('signal_rules')
        .update({
          last_triggered_at: now,
          trigger_count: match.rule.triggerCount + 1,
        })
        .eq('organization_id', params.organizationId)
        .eq('id', match.rule.id);

      await db.from('signal_history').insert({
        organization_id: params.organizationId,
        workspace_id: params.workspaceId,
        alert_id: alert.id,
        rule_id: match.rule.id,
        event_id: event.id,
        action_type: 'rule_triggered',
        actor_name: 'Rule Engine',
        detail: `Rule-based ${alert.priority.toUpperCase()} alert generated: ${alert.title}`,
      });

      // Mirror into Command Center `priority_alerts` & notifications
      await db.from('priority_alerts').insert({
        organization_id: params.organizationId,
        workspace_id: params.workspaceId,
        title: `[Rule] ${alert.title}`.slice(0, 180),
        severity: toCommandCenterSeverity(alert.priority),
        status: 'open',
        source_module: 'signal',
        summary: alert.summary.slice(0, 600),
        is_demo: false,
      });

      await createWorkspaceNotification({
        supabase: params.supabase,
        organizationId: params.organizationId,
        userId: params.userId,
        title: `Slate Signal Rule Alert (${alert.priority.toUpperCase()})`,
        body: alert.title,
        severity: alert.priority === 'critical' ? 'critical' : 'warning',
        linkPath: '/command-center/signal',
      });
    }
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'signal',
    operation: 'ingest_and_evaluate',
    units: 1 + evaluation.evaluatedCount,
    durationMs: Date.now() - startedAt,
  });

  return { event, triggeredAlerts };
}

export async function createAiSignalObservationRecord(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  focusPrompt?: string;
}): Promise<SignalAlertRecord> {
  const startedAt = Date.now();
  const db = params.supabase as unknown as SupabaseClient;

  const [eventsRes, alertsRes] = await Promise.all([
    db
      .from('signal_events')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('workspace_id', params.workspaceId)
      .order('occurred_at', { ascending: false })
      .limit(15),
    db
      .from('signal_alerts')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('workspace_id', params.workspaceId)
      .eq('origin', 'rule_based')
      .order('created_at', { ascending: false })
      .limit(10),
  ]);

  const recentEvents = ((eventsRes.data ?? []) as Record<string, unknown>[]).map(mapEvent);
  const recentRuleAlerts = ((alertsRes.data ?? []) as Record<string, unknown>[]).map(mapAlert);

  const obs = await generateAiSignalObservation({
    recentEvents,
    recentRuleAlerts,
    focusPrompt: params.focusPrompt,
  });

  const { data: inserted, error } = await db
    .from('signal_alerts')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      origin: 'ai_observation',
      priority: obs.priority,
      status: 'open',
      title: obs.title,
      summary: obs.summary,
      rule_expression: null,
      observed_value: `${recentEvents.length} recent event(s)`,
      threshold_display: 'AI contextual synthesis (non-rule)',
      evidence_json: obs.evidence,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    throw new Error(error?.message ?? 'Unable to store AI signal observation.');
  }
  const alert = mapAlert(inserted as Record<string, unknown>);

  await db.from('signal_history').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    alert_id: alert.id,
    action_type: 'ai_observation_created',
    actor_user_id: params.userId,
    actor_name: params.actorName,
    detail: `Generated AI observation (${obs.provider}) from ${recentEvents.length} real event(s).`,
  });

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'signal',
    operation: 'generate_ai_observation',
    provider: obs.provider,
    tokensUsed: obs.tokensUsed,
    estimatedCostUsd: obs.estimatedCostUsd,
    durationMs: Date.now() - startedAt,
  });

  return alert;
}

export async function updateSignalAlertLifecycle(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  alertId: string;
  action: 'assign' | 'acknowledge' | 'escalate' | 'resolve';
  assignedToName?: string;
  escalatedTo?: string;
  resolutionNote?: string;
}): Promise<SignalAlertRecord> {
  const db = params.supabase as unknown as SupabaseClient;

  const { data: existingRow, error: fetchErr } = await db
    .from('signal_alerts')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('id', params.alertId)
    .single();

  if (fetchErr || !existingRow) {
    throw new Error('Signal alert not found in active organization.');
  }
  const existing = mapAlert(existingRow as Record<string, unknown>);
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {};
  let historyAction: SignalHistoryActionType = 'acknowledged';
  let historyDetail = '';

  switch (params.action) {
    case 'assign':
      patch.assigned_to_user_id = params.userId;
      patch.assigned_to_name = params.assignedToName?.trim() || params.actorName;
      historyAction = 'assigned';
      historyDetail = `Assigned alert to ${String(patch.assigned_to_name)}.`;
      break;
    case 'acknowledge':
      patch.status = 'acknowledged';
      patch.acknowledged_at = now;
      historyAction = 'acknowledged';
      historyDetail = `Acknowledged alert "${existing.title}".`;
      break;
    case 'escalate':
      patch.status = 'escalated';
      patch.escalation_level = existing.escalationLevel + 1;
      patch.escalated_to = params.escalatedTo?.trim() || existing.escalatedTo || 'Operations Lead';
      patch.escalated_at = now;
      historyAction = 'escalated';
      historyDetail = `Escalated alert to ${String(patch.escalated_to)} (Level ${Number(patch.escalation_level)}).`;
      break;
    case 'resolve':
      patch.status = 'resolved';
      patch.resolved_at = now;
      patch.resolution_note = params.resolutionNote?.trim() || 'Resolved by operator.';
      historyAction = 'resolved';
      historyDetail = `Resolved alert: ${String(patch.resolution_note)}`;
      break;
  }

  const { data: updated, error: updErr } = await db
    .from('signal_alerts')
    .update(patch)
    .eq('organization_id', params.organizationId)
    .eq('id', params.alertId)
    .select('*')
    .single();

  if (updErr || !updated) {
    throw new Error(updErr?.message ?? 'Unable to update signal alert.');
  }

  await db.from('signal_history').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    alert_id: params.alertId,
    action_type: historyAction,
    actor_user_id: params.userId,
    actor_name: params.actorName,
    detail: historyDetail,
  });

  if (params.action === 'escalate') {
    await createWorkspaceNotification({
      supabase: params.supabase,
      organizationId: params.organizationId,
      userId: params.userId,
      title: `Slate Signal Escalation: ${existing.title}`,
      body: historyDetail,
      severity: 'critical',
      linkPath: '/command-center/signal',
    });
  }

  return mapAlert(updated as Record<string, unknown>);
}
