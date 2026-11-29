/**
 * Domain types for Slate Signal — Real-Time Monitoring, Deterministic Threshold Rules & Alert Triage.
 *
 * Strictly distinguishes:
 * - `origin: 'rule_based'` (deterministic threshold/pattern rule evaluations over real events)
 * - `origin: 'ai_observation'` (AI-generated contextual observations explicitly labeled for human review)
 */

import type { ModuleUsageSummary } from '../scout/types';

export type SignalSourceType =
  | 'webhook'
  | 'api_poll'
  | 'internal_module'
  | 'kpi_threshold'
  | 'manual_ingest';

export type SignalRuleOperator =
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'eq'
  | 'neq'
  | 'contains'
  | 'pct_change_gt';

export type SignalPriority = 'critical' | 'high' | 'medium' | 'low';

export type SignalAlertOrigin = 'rule_based' | 'ai_observation';

export type SignalAlertStatus = 'open' | 'acknowledged' | 'escalated' | 'resolved';

export type SignalHistoryActionType =
  | 'event_ingested'
  | 'rule_triggered'
  | 'ai_observation_created'
  | 'assigned'
  | 'acknowledged'
  | 'escalated'
  | 'resolved'
  | 'rule_updated';

export interface SignalSourceRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  sourceKey: string;
  sourceType: SignalSourceType;
  description: string | null;
  isEnabled: boolean;
  lastEventAt: string | null;
  isDemo: boolean;
  createdAt: string;
}

export interface SignalRuleRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  sourceId: string | null;
  name: string;
  description: string | null;
  metricKey: string;
  operator: SignalRuleOperator;
  thresholdValue: number | null;
  thresholdText: string | null;
  priority: SignalPriority;
  escalationTarget: string | null;
  escalationSlaMinutes: number;
  isEnabled: boolean;
  lastTriggeredAt: string | null;
  triggerCount: number;
  isDemo: boolean;
  createdAt: string;
}

export interface SignalEventRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  sourceId: string;
  eventType: string;
  metricKey: string;
  metricValue: number | null;
  previousValue: number | null;
  textValue: string | null;
  payload: Record<string, unknown>;
  evaluatedRulesCount: number;
  triggeredAlertsCount: number;
  occurredAt: string;
  isDemo: boolean;
}

export interface SignalAlertRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  sourceId: string | null;
  ruleId: string | null;
  eventId: string | null;
  /** Explicit provenance: deterministic rule vs AI-generated observation */
  origin: SignalAlertOrigin;
  priority: SignalPriority;
  status: SignalAlertStatus;
  title: string;
  summary: string;
  ruleExpression: string | null;
  observedValue: string | null;
  thresholdDisplay: string | null;
  assignedToUserId: string | null;
  assignedToName: string | null;
  escalatedTo: string | null;
  escalationLevel: number;
  escalatedAt: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  evidence: Record<string, unknown>;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SignalHistoryRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  alertId: string | null;
  ruleId: string | null;
  eventId: string | null;
  actionType: SignalHistoryActionType;
  actorName: string;
  detail: string;
  createdAt: string;
}

export interface SignalWorkspacePayload {
  migrationPending: boolean;
  sources: SignalSourceRecord[];
  rules: SignalRuleRecord[];
  events: SignalEventRecord[];
  alerts: SignalAlertRecord[];
  history: SignalHistoryRecord[];
  counts: {
    openRuleAlerts: number;
    openAiObservations: number;
    escalatedAlerts: number;
    resolvedAlerts: number;
    activeRules: number;
  };
  usage: ModuleUsageSummary;
}
