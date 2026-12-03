/**
 * Deterministic Threshold Rule Engine & Explicitly Labeled AI Observation Helper for Slate Signal.
 *
 * Governance Invariant:
 * - Rule-based alerts (`origin: 'rule_based'`) are evaluated strictly by deterministic threshold/
 *   pattern math against real ingested events — zero LLM involvement.
 * - AI-generated observations (`origin: 'ai_observation'`) are explicitly separated, labeled,
 *   and never disguised as rule-triggered alerts.
 */

import { GoogleGenAI } from '@google/genai';
import { getLiveGeminiApiKey } from '../ai/providers/gemini';
import type {
  SignalAlertRecord,
  SignalEventRecord,
  SignalPriority,
  SignalRuleOperator,
  SignalRuleRecord,
} from './types';

export interface RuleEvaluationMatch {
  rule: SignalRuleRecord;
  triggered: boolean;
  ruleExpression: string;
  observedValue: string;
  thresholdDisplay: string;
  summary: string;
}

const OPERATOR_SYMBOLS: Record<SignalRuleOperator, string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  eq: '==',
  neq: '!=',
  contains: 'CONTAINS',
  pct_change_gt: 'PCT_CHANGE >',
};

export function evaluateSingleSignalRule(
  rule: SignalRuleRecord,
  event: Pick<SignalEventRecord, 'sourceId' | 'metricKey' | 'metricValue' | 'previousValue' | 'textValue' | 'eventType'>,
): RuleEvaluationMatch | null {
  if (!rule.isEnabled) return null;
  if (rule.sourceId && rule.sourceId !== event.sourceId) return null;
  if (rule.metricKey.toLowerCase() !== event.metricKey.toLowerCase()) return null;

  const opSymbol = OPERATOR_SYMBOLS[rule.operator];

  if (rule.operator === 'contains') {
    const target = (rule.thresholdText ?? '').trim();
    const observed = (event.textValue ?? '').trim();
    if (!target) return null;
    const triggered = observed.toLowerCase().includes(target.toLowerCase());
    return {
      rule,
      triggered,
      ruleExpression: `${rule.metricKey} ${opSymbol} "${target}"`,
      observedValue: observed || '(empty)',
      thresholdDisplay: `"${target}"`,
      summary: triggered
        ? `Deterministic rule "${rule.name}" triggered: ${rule.metricKey} matched substring "${target}" on event "${event.eventType}".`
        : `Rule "${rule.name}" did not match.`,
    };
  }

  if (rule.operator === 'pct_change_gt') {
    const threshold = rule.thresholdValue;
    if (
      threshold === null ||
      event.metricValue === null ||
      event.previousValue === null ||
      event.previousValue === 0
    ) {
      return null;
    }
    const pctChange = Number(
      (((event.metricValue - event.previousValue) / Math.abs(event.previousValue)) * 100).toFixed(2),
    );
    const triggered = Math.abs(pctChange) > threshold;
    return {
      rule,
      triggered,
      ruleExpression: `|PCT_CHANGE(${rule.metricKey})| > ${threshold}%`,
      observedValue: `${pctChange > 0 ? '+' : ''}${pctChange}% (${event.previousValue} -> ${event.metricValue})`,
      thresholdDisplay: `${threshold}%`,
      summary: triggered
        ? `Deterministic rule "${rule.name}" triggered: ${rule.metricKey} moved ${pctChange > 0 ? '+' : ''}${pctChange}% (from ${event.previousValue} to ${event.metricValue}), exceeding ${threshold}% threshold.`
        : `Rule "${rule.name}" within threshold.`,
    };
  }

  // Numeric comparisons: gt, gte, lt, lte, eq, neq
  const threshold = rule.thresholdValue;
  if (threshold === null || event.metricValue === null) {
    // Allow string eq/neq when thresholdText is provided
    if (
      (rule.operator === 'eq' || rule.operator === 'neq') &&
      rule.thresholdText !== null &&
      event.textValue !== null
    ) {
      const equal = event.textValue.trim().toLowerCase() === rule.thresholdText.trim().toLowerCase();
      const triggered = rule.operator === 'eq' ? equal : !equal;
      return {
        rule,
        triggered,
        ruleExpression: `${rule.metricKey} ${opSymbol} "${rule.thresholdText}"`,
        observedValue: event.textValue,
        thresholdDisplay: `"${rule.thresholdText}"`,
        summary: triggered
          ? `Deterministic rule "${rule.name}" triggered: ${rule.metricKey} observed "${event.textValue}" (${opSymbol} "${rule.thresholdText}").`
          : `Rule "${rule.name}" did not trigger.`,
      };
    }
    return null;
  }

  const val = event.metricValue;
  let triggered = false;
  switch (rule.operator) {
    case 'gt':
      triggered = val > threshold;
      break;
    case 'gte':
      triggered = val >= threshold;
      break;
    case 'lt':
      triggered = val < threshold;
      break;
    case 'lte':
      triggered = val <= threshold;
      break;
    case 'eq':
      triggered = val === threshold;
      break;
    case 'neq':
      triggered = val !== threshold;
      break;
  }

  return {
    rule,
    triggered,
    ruleExpression: `${rule.metricKey} ${opSymbol} ${threshold}`,
    observedValue: String(val),
    thresholdDisplay: String(threshold),
    summary: triggered
      ? `Deterministic rule "${rule.name}" triggered: ${rule.metricKey} observed ${val} (${opSymbol} ${threshold}) on "${event.eventType}".`
      : `Rule "${rule.name}" did not trigger.`,
  };
}

export function evaluateSignalRulesAgainstEvent(
  event: Pick<SignalEventRecord, 'sourceId' | 'metricKey' | 'metricValue' | 'previousValue' | 'textValue' | 'eventType'>,
  rules: ReadonlyArray<SignalRuleRecord>,
): {
  evaluatedCount: number;
  matches: RuleEvaluationMatch[];
} {
  let evaluatedCount = 0;
  const matches: RuleEvaluationMatch[] = [];

  for (const rule of rules) {
    const result = evaluateSingleSignalRule(rule, event);
    if (!result) continue;
    evaluatedCount += 1;
    if (result.triggered) {
      matches.push(result);
    }
  }

  return { evaluatedCount, matches };
}

export interface GeneratedAiObservation {
  title: string;
  summary: string;
  priority: SignalPriority;
  evidence: Record<string, unknown>;
  provider: 'gemini' | 'deterministic_correlator';
  tokensUsed: number;
  estimatedCostUsd: number;
}

/**
 * Generates an explicitly tagged `ai_observation` by analyzing recent REAL ingested events and
 * rule-based alerts. Never invents nonexistent events or overrides deterministic rule alerts.
 */
export async function generateAiSignalObservation(params: {
  recentEvents: ReadonlyArray<SignalEventRecord>;
  recentRuleAlerts: ReadonlyArray<SignalAlertRecord>;
  focusPrompt?: string;
}): Promise<GeneratedAiObservation> {
  if (params.recentEvents.length === 0 && params.recentRuleAlerts.length === 0) {
    throw new Error(
      'Cannot generate an AI observation without real ingested events or alerts. Ingest an event from a configured source first.',
    );
  }

  const eventLines = params.recentEvents.slice(0, 10).map(
    (e) =>
      `- [${e.occurredAt}] event=${e.eventType} metric=${e.metricKey} value=${e.metricValue ?? e.textValue ?? 'n/a'} prev=${e.previousValue ?? 'n/a'} triggered=${e.triggeredAlertsCount}`,
  );
  const alertLines = params.recentRuleAlerts.slice(0, 8).map(
    (a) => `- [${a.priority}/${a.status}] ${a.title}: ${a.observedValue ?? ''} vs ${a.thresholdDisplay ?? ''}`,
  );

  const apiKey = getLiveGeminiApiKey();
  if (apiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const prompt = [
        'You are Slate Signal AI Observation Engine.',
        'Analyze ONLY the real telemetry events and rule alerts listed below. Do NOT invent metrics, timestamps, or incidents.',
        params.focusPrompt ? `Analyst focus: ${params.focusPrompt}` : '',
        '',
        'Recent real events:',
        ...eventLines,
        '',
        'Recent deterministic rule alerts:',
        ...alertLines,
        '',
        'Return 2-3 concise sentences explaining the cross-event pattern and recommended human investigation step.',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
      });

      const text = (response.text ?? '').trim();
      const usageMeta = response.usageMetadata;
      const tokensUsed =
        (usageMeta?.promptTokenCount ?? 0) + (usageMeta?.candidatesTokenCount ?? 0);
      const estimatedCostUsd = Number(((tokensUsed / 1_000_000) * 0.6).toFixed(6));

      if (text.length > 15) {
        const hasCritical = params.recentRuleAlerts.some((a) => a.priority === 'critical' && a.status !== 'resolved');
        return {
          title: `AI Observation: Cross-event pattern across ${params.recentEvents.length} recent event(s)`,
          summary: text.slice(0, 1600),
          priority: hasCritical ? 'high' : 'medium',
          evidence: {
            originLabel: 'AI-Generated Observation (Human Review Required)',
            correlatedEventIds: params.recentEvents.slice(0, 10).map((e) => e.id),
            correlatedRuleAlertIds: params.recentRuleAlerts.slice(0, 8).map((a) => a.id),
            model: 'gemini-4-hydrogen',
          },
          provider: 'gemini',
          tokensUsed,
          estimatedCostUsd,
        };
      }
    } catch {
      // Fall through cleanly to deterministic correlation summary if upstream Gemini is unreachable
    }
  }

  // Deterministic cross-event correlation observation (strictly grounded in actual event records)
  const metricCounts = new Map<string, number>();
  for (const e of params.recentEvents) {
    metricCounts.set(e.metricKey, (metricCounts.get(e.metricKey) ?? 0) + 1);
  }
  const topMetrics = Array.from(metricCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([m, c]) => `${m} (${c} event${c > 1 ? 's' : ''})`)
    .join(', ');

  const openRuleCount = params.recentRuleAlerts.filter((a) => a.status !== 'resolved').length;
  const hasCritical = params.recentRuleAlerts.some(
    (a) => a.priority === 'critical' && a.status !== 'resolved',
  );

  return {
    title: `AI Observation: Concentrated activity on ${topMetrics || 'monitored sources'}`,
    summary: `Correlated ${params.recentEvents.length} real ingested event(s) and ${openRuleCount} open rule-based alert(s) across ${topMetrics || 'configured sources'}. This AI-generated observation is distinct from deterministic threshold rules and recommends human triage to verify whether clustered events share an upstream operational root cause.`,
    priority: hasCritical ? 'high' : 'medium',
    evidence: {
      originLabel: 'AI-Generated Observation (Human Review Required)',
      correlatedEventIds: params.recentEvents.slice(0, 10).map((e) => e.id),
      correlatedRuleAlertIds: params.recentRuleAlerts.slice(0, 8).map((a) => a.id),
      mode: 'deterministic_correlator',
    },
    provider: 'deterministic_correlator',
    tokensUsed: 0,
    estimatedCostUsd: 0,
  };
}
