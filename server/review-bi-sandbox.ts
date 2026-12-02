/**
 * Server-Only Interactive Screen Review Sandbox for Slate Scout, Slate Signal, and Slate Pulse.
 *
 * Uses the real deterministic engines:
 * - Scout: SSRF URL validator (`assertSafeExternalUrl` / `validateExternalUrlSyntax`), real feed fetcher
 *   (`fetchAuthorizedFeedSource`), real Gemini Search Grounding (`runGeminiSearchGrounding`), and
 *   citation-backed report generator (`buildGroundedScoutReport`).
 * - Signal: Real deterministic rule engine (`evaluateSignalRulesAgainstEvent`) and clearly labeled
 *   AI observation generator (`generateAiSignalObservation`).
 * - Pulse: Real dataset validator (`validateDatasetRows`), deterministic SQL-equivalent KPI engine
 *   (`computeKpiFromDatasetRows`, `computeKpiTrendAnalysis`, `computeCategoryBreakdown`), report builder,
 *   and grounded Natural-Language Analytics (`answerNaturalLanguageAnalytics`).
 */

import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  answerNaturalLanguageAnalytics,
  buildPulseExecutiveReport,
  buildSqlFormulaReference,
  computeCategoryBreakdown,
  computeKpiFromDatasetRows,
  computeKpiTrendAnalysis,
  formatPulseValue,
  parseCsvTextToRows,
  validateDatasetRows,
} from '../lib/pulse/calculator';
import type {
  PulseAggregation,
  PulseColumnSchema,
  PulseDashboardRecord,
  PulseDashboardWidgetConfig,
  PulseDatasetRecord,
  PulseDatasetRowRecord,
  PulseDirection,
  PulseKpiDefinitionRecord,
  PulseKpiSnapshotRecord,
  PulseReportRecord,
  PulseUnit,
  PulseWorkspacePayload,
} from '../lib/pulse/types';
import {
  assertSafeExternalUrl,
  buildGroundedScoutReport,
  fetchAuthorizedFeedSource,
  inferFindingType,
  isGeminiSearchGroundingConfigured,
  runGeminiSearchGrounding,
  validateExternalUrlSyntax,
} from '../lib/scout/providers';
import type {
  ModuleUsageSummary,
  ScoutFindingRecord,
  ScoutMissionRecord,
  ScoutMissionStatus,
  ScoutMissionType,
  ScoutReportRecord,
  ScoutScheduleCadence,
  ScoutSourceRecord,
  ScoutSourceType,
  ScoutTopicCategory,
  ScoutTopicRecord,
  ScoutWorkspacePayload,
} from '../lib/scout/types';
import {
  evaluateSignalRulesAgainstEvent,
  generateAiSignalObservation,
} from '../lib/signal/evaluator';
import type {
  SignalAlertRecord,
  SignalEventRecord,
  SignalHistoryRecord,
  SignalPriority,
  SignalRuleOperator,
  SignalRuleRecord,
  SignalSourceRecord,
  SignalSourceType,
  SignalWorkspacePayload,
} from '../lib/signal/types';

export interface ReviewBiSandbox {
  scoutMissions: ScoutMissionRecord[];
  scoutTopics: ScoutTopicRecord[];
  scoutSources: ScoutSourceRecord[];
  scoutFindings: ScoutFindingRecord[];
  scoutReports: ScoutReportRecord[];
  scoutUsage: ModuleUsageSummary;

  signalSources: SignalSourceRecord[];
  signalRules: SignalRuleRecord[];
  signalEvents: SignalEventRecord[];
  signalAlerts: SignalAlertRecord[];
  signalHistory: SignalHistoryRecord[];
  signalUsage: ModuleUsageSummary;

  pulseDatasets: PulseDatasetRecord[];
  pulseDatasetRows: PulseDatasetRowRecord[];
  pulseKpis: PulseKpiDefinitionRecord[];
  pulseSnapshots: PulseKpiSnapshotRecord[];
  pulseDashboards: PulseDashboardRecord[];
  pulseReports: PulseReportRecord[];
  pulseUsage: ModuleUsageSummary;
}

function isoOffset(minutesAgo = 0): string {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

export function createInitialReviewBiSandbox(
  organizationId: string,
  workspaceId: string,
): ReviewBiSandbox {
  // ---- SLATE SCOUT SEED (Clearly marked isDemo: true, with explicit provenance) ----
  const missionCompId = crypto.randomUUID();
  const missionRegId = crypto.randomUUID();
  const topicPricingId = crypto.randomUUID();
  const topicEuAiId = crypto.randomUUID();
  const sourceSecId = crypto.randomUUID();
  const sourceGroundingId = crypto.randomUUID();

  const scoutMissions: ScoutMissionRecord[] = [
    {
      id: missionCompId,
      organizationId,
      workspaceId,
      title: 'Enterprise AI Governance & Workflow Competitors',
      objective:
        'Track pricing model shifts, compliance certifications, and workflow automation launches among top enterprise intelligence vendors.',
      missionType: 'competitor_research',
      status: 'active',
      scheduleCadence: 'daily',
      nextRunAt: isoOffset(-720),
      lastRunAt: isoOffset(90),
      competitorNames: ['Northstar Ops', 'Vanguard Analytics', 'Meridian Cloud'],
      isDemo: true,
      createdAt: isoOffset(2880),
      updatedAt: isoOffset(90),
    },
    {
      id: missionRegId,
      organizationId,
      workspaceId,
      title: 'EU AI Act & Financial Audit Regulatory Watch',
      objective:
        'Monitor regulatory guidance impacting human-in-the-loop approvals, deterministic audit trails, and financial verification workflows.',
      missionType: 'regulatory_watch',
      status: 'active',
      scheduleCadence: 'weekly',
      nextRunAt: isoOffset(-4320),
      lastRunAt: isoOffset(360),
      competitorNames: [],
      isDemo: true,
      createdAt: isoOffset(4320),
      updatedAt: isoOffset(360),
    },
  ];

  const scoutTopics: ScoutTopicRecord[] = [
    {
      id: topicPricingId,
      organizationId,
      workspaceId,
      missionId: missionCompId,
      name: 'Enterprise Tiered Pricing & Volume Discounts',
      keywords: ['enterprise pricing', 'volume discount', 'seat tier', 'SOC 2'],
      category: 'pricing',
      priority: 'high',
      isActive: true,
      createdAt: isoOffset(2800),
    },
    {
      id: topicEuAiId,
      organizationId,
      workspaceId,
      missionId: missionRegId,
      name: 'Automated Financial Control Guidance',
      keywords: ['EU AI Act', 'human oversight', 'audit log', 'SOX'],
      category: 'regulatory',
      priority: 'high',
      isActive: true,
      createdAt: isoOffset(4200),
    },
  ];

  const scoutSources: ScoutSourceRecord[] = [
    {
      id: sourceGroundingId,
      organizationId,
      workspaceId,
      name: 'Google Search Grounding (Gemini 4 Hydrogen)',
      sourceType: 'gemini_search_grounding',
      endpointUrl: null,
      domain: 'google.com',
      trustTier: 'primary',
      isEnabled: true,
      lastFetchedAt: isoOffset(90),
      lastStatus: isGeminiSearchGroundingConfigured() ? 'ok' : 'unconfigured',
      lastError: isGeminiSearchGroundingConfigured()
        ? null
        : 'Set GEMINI_API_KEY in server secrets to run live grounded web search.',
      isDemo: true,
      createdAt: isoOffset(5000),
    },
    {
      id: sourceSecId,
      organizationId,
      workspaceId,
      name: 'Configured Industry RSS Feed (Example)',
      sourceType: 'rss_feed',
      endpointUrl: 'https://feeds.reuters.com/reuters/businessNews',
      domain: 'reuters.com',
      trustTier: 'authorized',
      isEnabled: true,
      lastFetchedAt: isoOffset(180),
      lastStatus: 'idle',
      lastError: null,
      isDemo: true,
      createdAt: isoOffset(4900),
    },
  ];

  const scoutFindings: ScoutFindingRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: missionCompId,
      topicId: topicPricingId,
      sourceId: sourceSecId,
      findingType: 'pricing_shift',
      title: 'Northstar Ops introduces 8% enterprise volume tier for multi-workspace deployments',
      summary:
        'Demo preview record: Public enterprise pricing update highlights tiered discounting above 100 seats with mandatory annual audit add-ons.',
      competitorName: 'Northstar Ops',
      sourceProvider: 'manual_verified',
      sourceTitle: 'Enterprise Pricing Benchmark Archive (Demo)',
      sourceUrl: 'https://example.org/reports/northstar-enterprise-pricing-2026',
      sourceDomain: 'example.org',
      publishedAt: isoOffset(240),
      confidence: 0.91,
      citations: [
        {
          title: 'Enterprise Pricing Benchmark Archive (Demo)',
          url: 'https://example.org/reports/northstar-enterprise-pricing-2026',
          domain: 'example.org',
          provider: 'manual_verified',
          publishedAt: isoOffset(240),
        },
      ],
      isDemo: true,
      createdAt: isoOffset(240),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: missionRegId,
      topicId: topicEuAiId,
      sourceId: sourceGroundingId,
      findingType: 'regulatory_update',
      title: 'EU AI Act operational guidance stresses deterministic audit logs for financial workflows',
      summary:
        'Demo preview record: Compliance working group emphasizes human-in-the-loop approval gates and deterministic rule traceability for disbursements above policy thresholds.',
      competitorName: null,
      sourceProvider: 'manual_verified',
      sourceTitle: 'EU Governance Working Paper (Demo)',
      sourceUrl: 'https://example.org/regulatory/eu-ai-act-financial-controls',
      sourceDomain: 'example.org',
      publishedAt: isoOffset(520),
      confidence: 0.89,
      citations: [
        {
          title: 'EU Governance Working Paper (Demo)',
          url: 'https://example.org/regulatory/eu-ai-act-financial-controls',
          domain: 'example.org',
          provider: 'manual_verified',
          publishedAt: isoOffset(520),
        },
      ],
      isDemo: true,
      createdAt: isoOffset(520),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: missionCompId,
      topicId: topicPricingId,
      sourceId: sourceSecId,
      findingType: 'competitor_move',
      title: 'Vanguard Analytics launches automated AP discrepancy detector for mid-market ERPs',
      summary:
        'Demo preview record: Release note highlights NetSuite and QuickBooks invoice matching without deterministic approval gates or SOC 2 CC8.1 dual-review enforcement.',
      competitorName: 'Vanguard Analytics',
      sourceProvider: 'manual_verified',
      sourceTitle: 'Enterprise FinOps Product Release Tracker (Demo)',
      sourceUrl: 'https://example.org/releases/vanguard-ap-detector-2026',
      sourceDomain: 'example.org',
      publishedAt: isoOffset(680),
      confidence: 0.87,
      citations: [
        {
          title: 'Enterprise FinOps Product Release Tracker (Demo)',
          url: 'https://example.org/releases/vanguard-ap-detector-2026',
          domain: 'example.org',
          provider: 'manual_verified',
          publishedAt: isoOffset(680),
        },
      ],
      isDemo: true,
      createdAt: isoOffset(680),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: missionCompId,
      topicId: topicPricingId,
      sourceId: sourceSecId,
      findingType: 'product_launch',
      title: 'Meridian Cloud adds EU Frankfurt data residency for regulated enterprise tenants',
      summary:
        'Demo preview record: Regional deployment expansion targets European industrial procurement teams requiring strict data locality.',
      competitorName: 'Meridian Cloud',
      sourceProvider: 'manual_verified',
      sourceTitle: 'Cloud Infrastructure Digest (Demo)',
      sourceUrl: 'https://example.org/news/meridian-eu-residency-2026',
      sourceDomain: 'example.org',
      publishedAt: isoOffset(980),
      confidence: 0.93,
      citations: [
        {
          title: 'Cloud Infrastructure Digest (Demo)',
          url: 'https://example.org/news/meridian-eu-residency-2026',
          domain: 'example.org',
          provider: 'manual_verified',
          publishedAt: isoOffset(980),
        },
      ],
      isDemo: true,
      createdAt: isoOffset(980),
    },
  ];

  const builtInitialScoutReport = buildGroundedScoutReport({
    title: 'Weekly Competitive & Governance Intelligence Brief (Demo)',
    mission: scoutMissions[0],
    findings: scoutFindings,
  });

  const builtRegScoutReport = buildGroundedScoutReport({
    title: 'Q4 EU AI Act & Financial Controls Regulatory Brief (Demo)',
    mission: scoutMissions[1],
    findings: scoutFindings.filter((f) => f.missionId === missionRegId),
  });

  const scoutReports: ScoutReportRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: missionCompId,
      title: 'Weekly Competitive & Governance Intelligence Brief (Demo)',
      executiveSummary: builtInitialScoutReport.executiveSummary,
      keyTakeaways: builtInitialScoutReport.keyTakeaways,
      competitorMatrix: builtInitialScoutReport.competitorMatrix,
      citations: builtInitialScoutReport.citations,
      findingIds: builtInitialScoutReport.findingIds,
      generatedByProvider: 'verified_citations',
      isDemo: true,
      createdAt: isoOffset(120),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: missionRegId,
      title: 'Q4 EU AI Act & Financial Controls Regulatory Brief (Demo)',
      executiveSummary: builtRegScoutReport.executiveSummary,
      keyTakeaways: builtRegScoutReport.keyTakeaways,
      competitorMatrix: builtRegScoutReport.competitorMatrix,
      citations: builtRegScoutReport.citations,
      findingIds: builtRegScoutReport.findingIds,
      generatedByProvider: 'verified_citations',
      isDemo: true,
      createdAt: isoOffset(380),
    },
  ];

  // ---- SLATE SIGNAL SEED (Real deterministic rule evaluation over seed events) ----
  const sigSourceErpId = crypto.randomUUID();
  const sigSourceOpsId = crypto.randomUUID();

  const signalSources: SignalSourceRecord[] = [
    {
      id: sigSourceErpId,
      organizationId,
      workspaceId,
      name: 'Accounts Payable Ledger Stream',
      sourceKey: 'ap.ledger.webhook',
      sourceType: 'webhook',
      description: 'Real-time invoice variance & disbursement telemetry from AP processing.',
      isEnabled: true,
      lastEventAt: isoOffset(35),
      isDemo: true,
      createdAt: isoOffset(4000),
    },
    {
      id: sigSourceOpsId,
      organizationId,
      workspaceId,
      name: 'Operations SLA & Queue Monitor',
      sourceKey: 'ops.sla.telemetry',
      sourceType: 'internal_module',
      description: 'Tracks verification latency, failed workflow retries, and approval queue age.',
      isEnabled: true,
      lastEventAt: isoOffset(75),
      isDemo: true,
      createdAt: isoOffset(3900),
    },
  ];

  const ruleVarianceId = crypto.randomUUID();
  const ruleLatencyId = crypto.randomUUID();
  const ruleMarginDropId = crypto.randomUUID();

  const signalRules: SignalRuleRecord[] = [
    {
      id: ruleVarianceId,
      organizationId,
      workspaceId,
      sourceId: sigSourceErpId,
      name: 'Invoice-to-PO Variance Threshold',
      description: 'Triggers a CRITICAL deterministic alert when invoice variance exceeds $1,500.',
      metricKey: 'invoice_variance_usd',
      operator: 'gt',
      thresholdValue: 1500,
      thresholdText: null,
      priority: 'critical',
      escalationTarget: 'Finance Controller',
      escalationSlaMinutes: 30,
      isEnabled: true,
      lastTriggeredAt: isoOffset(35),
      triggerCount: 1,
      isDemo: true,
      createdAt: isoOffset(3800),
    },
    {
      id: ruleLatencyId,
      organizationId,
      workspaceId,
      sourceId: sigSourceOpsId,
      name: 'Approval Queue Age SLA',
      description: 'Triggers HIGH alert when pending approval wait time exceeds 120 minutes.',
      metricKey: 'approval_wait_minutes',
      operator: 'gte',
      thresholdValue: 120,
      thresholdText: null,
      priority: 'high',
      escalationTarget: 'Operations Director',
      escalationSlaMinutes: 60,
      isEnabled: true,
      lastTriggeredAt: isoOffset(75),
      triggerCount: 1,
      isDemo: true,
      createdAt: isoOffset(3750),
    },
    {
      id: ruleMarginDropId,
      organizationId,
      workspaceId,
      sourceId: sigSourceErpId,
      name: 'Gross Margin Sudden Shift (> 4%)',
      description: 'Detects sudden period-over-period percentage swings in unit gross margin.',
      metricKey: 'gross_margin_pct',
      operator: 'pct_change_gt',
      thresholdValue: 4,
      thresholdText: null,
      priority: 'high',
      escalationTarget: 'VP Finance',
      escalationSlaMinutes: 120,
      isEnabled: true,
      lastTriggeredAt: null,
      triggerCount: 0,
      isDemo: true,
      createdAt: isoOffset(3600),
    },
  ];

  const ev1Id = crypto.randomUUID();
  const ev2Id = crypto.randomUUID();
  const ev3Id = crypto.randomUUID();
  const signalEvents: SignalEventRecord[] = [
    {
      id: ev1Id,
      organizationId,
      workspaceId,
      sourceId: sigSourceErpId,
      eventType: 'invoice.verified',
      metricKey: 'invoice_variance_usd',
      metricValue: 2538,
      previousValue: 0,
      textValue: 'INV-2026-4108 vs PO-2026-882',
      payload: { invoiceNumber: 'INV-2026-4108', poNumber: 'PO-2026-882' },
      evaluatedRulesCount: 1,
      triggeredAlertsCount: 1,
      occurredAt: isoOffset(35),
      isDemo: true,
    },
    {
      id: ev2Id,
      organizationId,
      workspaceId,
      sourceId: sigSourceOpsId,
      eventType: 'approval.sla_check',
      metricKey: 'approval_wait_minutes',
      metricValue: 148,
      previousValue: 92,
      textValue: 'Controller sign-off queue',
      payload: { queue: 'finance-approvals' },
      evaluatedRulesCount: 1,
      triggeredAlertsCount: 1,
      occurredAt: isoOffset(75),
      isDemo: true,
    },
    {
      id: ev3Id,
      organizationId,
      workspaceId,
      sourceId: sigSourceErpId,
      eventType: 'invoice.verified',
      metricKey: 'invoice_variance_usd',
      metricValue: 0,
      previousValue: 0,
      textValue: 'INV-2026-4119 vs PO-2026-904 (Clean Match)',
      payload: { invoiceNumber: 'INV-2026-4119', poNumber: 'PO-2026-904' },
      evaluatedRulesCount: 1,
      triggeredAlertsCount: 0,
      occurredAt: isoOffset(195),
      isDemo: true,
    },
  ];

  const alertRule1Id = crypto.randomUUID();
  const alertRule2Id = crypto.randomUUID();
  const alertAiObsId = crypto.randomUUID();
  const signalAlerts: SignalAlertRecord[] = [
    {
      id: alertRule1Id,
      organizationId,
      workspaceId,
      sourceId: sigSourceErpId,
      ruleId: ruleVarianceId,
      eventId: ev1Id,
      origin: 'rule_based',
      priority: 'critical',
      status: 'open',
      title: 'Invoice-to-PO Variance Threshold (invoice_variance_usd > 1500)',
      summary:
        'Deterministic rule "Invoice-to-PO Variance Threshold" triggered: invoice_variance_usd observed 2538 (> 1500) on "invoice.verified".',
      ruleExpression: 'invoice_variance_usd > 1500',
      observedValue: '2538',
      thresholdDisplay: '1500',
      assignedToUserId: null,
      assignedToName: 'Elena Vance',
      escalatedTo: 'Finance Controller',
      escalationLevel: 0,
      escalatedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNote: null,
      evidence: { invoiceNumber: 'INV-2026-4108', poNumber: 'PO-2026-882' },
      isDemo: true,
      createdAt: isoOffset(35),
      updatedAt: isoOffset(35),
    },
    {
      id: alertRule2Id,
      organizationId,
      workspaceId,
      sourceId: sigSourceOpsId,
      ruleId: ruleLatencyId,
      eventId: ev2Id,
      origin: 'rule_based',
      priority: 'high',
      status: 'acknowledged',
      title: 'Approval Queue Age SLA (approval_wait_minutes >= 120)',
      summary:
        'Deterministic rule "Approval Queue Age SLA" triggered: approval_wait_minutes observed 148 (>= 120) on finance-approvals queue.',
      ruleExpression: 'approval_wait_minutes >= 120',
      observedValue: '148',
      thresholdDisplay: '120',
      assignedToUserId: null,
      assignedToName: 'Marcus Chen',
      escalatedTo: 'Operations Director',
      escalationLevel: 0,
      escalatedAt: null,
      acknowledgedAt: isoOffset(52),
      resolvedAt: null,
      resolutionNote: null,
      evidence: { queue: 'finance-approvals', previousWaitMinutes: 92 },
      isDemo: true,
      createdAt: isoOffset(75),
      updatedAt: isoOffset(52),
    },
    {
      id: alertAiObsId,
      organizationId,
      workspaceId,
      sourceId: sigSourceOpsId,
      ruleId: null,
      eventId: ev2Id,
      origin: 'ai_observation',
      priority: 'medium',
      status: 'open',
      title: 'AI Observation: Approval queue latency coincides with high-variance invoice spike',
      summary:
        'AI-generated contextual observation (non-rule): Approval wait time increased from 92m to 148m in the same 40-minute window as INV-2026-4108 variance ($2,538). Human review recommended to confirm whether finance approvers are bottlenecked on vendor dispute checks.',
      ruleExpression: null,
      observedValue: '2 correlated events',
      thresholdDisplay: 'AI contextual synthesis (non-rule)',
      assignedToUserId: null,
      assignedToName: null,
      escalatedTo: null,
      escalationLevel: 0,
      escalatedAt: null,
      acknowledgedAt: null,
      resolvedAt: null,
      resolutionNote: null,
      evidence: {
        originLabel: 'AI-Generated Observation (Human Review Required)',
        correlatedEventIds: [ev1Id, ev2Id],
      },
      isDemo: true,
      createdAt: isoOffset(28),
      updatedAt: isoOffset(28),
    },
  ];

  const signalHistory: SignalHistoryRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: alertAiObsId,
      ruleId: null,
      eventId: ev2Id,
      actionType: 'ai_observation_created',
      actorName: 'Slate AI Core',
      detail: 'Generated AI observation correlating invoice variance and approval queue latency.',
      createdAt: isoOffset(28),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: alertRule1Id,
      ruleId: ruleVarianceId,
      eventId: ev1Id,
      actionType: 'rule_triggered',
      actorName: 'Rule Engine',
      detail: 'Rule-based CRITICAL alert triggered: invoice_variance_usd = 2538 > 1500.',
      createdAt: isoOffset(35),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: alertRule2Id,
      ruleId: ruleLatencyId,
      eventId: ev2Id,
      actionType: 'acknowledged',
      actorName: 'Marcus Chen',
      detail: 'Acknowledged approval queue SLA alert and coordinated Controller triage.',
      createdAt: isoOffset(52),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: alertRule2Id,
      ruleId: ruleLatencyId,
      eventId: ev2Id,
      actionType: 'rule_triggered',
      actorName: 'Rule Engine',
      detail: 'Rule-based HIGH alert triggered: approval_wait_minutes = 148 >= 120.',
      createdAt: isoOffset(75),
    },
  ];

  // ---- SLATE PULSE SEED (Real validated dataset + deterministic SQL-equivalent KPI math) ----
  const dsRevId = crypto.randomUUID();
  const revSchema: PulseColumnSchema[] = [
    { name: 'period', type: 'date', required: true },
    { name: 'segment', type: 'string', required: true },
    { name: 'revenue_usd', type: 'currency_usd', required: true },
    { name: 'cogs_usd', type: 'currency_usd', required: true },
    { name: 'gross_profit_usd', type: 'currency_usd', required: true },
    { name: 'active_accounts', type: 'number', required: true },
  ];

  const rawRevRows: Array<Record<string, unknown>> = [
    { period: '2026-06', segment: 'Enterprise', revenue_usd: 210000, cogs_usd: 46200, gross_profit_usd: 163800, active_accounts: 34 },
    { period: '2026-06', segment: 'Mid-Market', revenue_usd: 118000, cogs_usd: 29500, gross_profit_usd: 88500, active_accounts: 62 },
    { period: '2026-07', segment: 'Enterprise', revenue_usd: 228000, cogs_usd: 49020, gross_profit_usd: 178980, active_accounts: 37 },
    { period: '2026-07', segment: 'Mid-Market', revenue_usd: 124500, cogs_usd: 31125, gross_profit_usd: 93375, active_accounts: 66 },
    { period: '2026-08', segment: 'Enterprise', revenue_usd: 244000, cogs_usd: 51240, gross_profit_usd: 192760, active_accounts: 40 },
    { period: '2026-08', segment: 'Mid-Market', revenue_usd: 131000, cogs_usd: 32095, gross_profit_usd: 98905, active_accounts: 70 },
    { period: '2026-09', segment: 'Enterprise', revenue_usd: 262500, cogs_usd: 54075, gross_profit_usd: 208425, active_accounts: 43 },
    { period: '2026-09', segment: 'Mid-Market', revenue_usd: 138000, cogs_usd: 33120, gross_profit_usd: 104880, active_accounts: 74 },
    { period: '2026-10', segment: 'Enterprise', revenue_usd: 281000, cogs_usd: 56200, gross_profit_usd: 224800, active_accounts: 46 },
    { period: '2026-10', segment: 'Mid-Market', revenue_usd: 145000, cogs_usd: 34075, gross_profit_usd: 110925, active_accounts: 79 },
    { period: '2026-11', segment: 'Enterprise', revenue_usd: 304000, cogs_usd: 59280, gross_profit_usd: 244720, active_accounts: 50 },
    { period: '2026-11', segment: 'Mid-Market', revenue_usd: 152000, cogs_usd: 35264, gross_profit_usd: 116736, active_accounts: 83 },
  ];

  const revValidation = validateDatasetRows(revSchema, rawRevRows);
  const pulseDatasets: PulseDatasetRecord[] = [
    {
      id: dsRevId,
      organizationId,
      workspaceId,
      name: 'Monthly SaaS Revenue & Margin Ledger (2026 H2)',
      datasetKey: 'saas_revenue_ledger_2026',
      description: 'Validated monthly revenue, COGS, gross profit, and active accounts by customer segment.',
      sourceSystem: 'erp_sql_export',
      schema: revSchema,
      rowCount: revValidation.normalizedRows.length,
      validationStatus: 'validated',
      validationErrors: [],
      checksumSha256: revValidation.checksumSha256,
      isDemo: true,
      createdAt: isoOffset(2400),
      updatedAt: isoOffset(60),
    },
  ];

  const pulseDatasetRows: PulseDatasetRowRecord[] = revValidation.normalizedRows.map((r) => ({
    id: crypto.randomUUID(),
    organizationId,
    datasetId: dsRevId,
    rowIndex: r.rowIndex,
    periodLabel: r.periodLabel,
    categoryLabel: r.categoryLabel,
    values: r.values,
  }));

  const kpiRevId = crypto.randomUUID();
  const kpiMarginId = crypto.randomUUID();
  const kpiAccountsId = crypto.randomUUID();

  const pulseKpis: PulseKpiDefinitionRecord[] = [
    {
      id: kpiRevId,
      organizationId,
      workspaceId,
      datasetId: dsRevId,
      kpiKey: 'monthly_recurring_revenue',
      name: 'Monthly Recurring Revenue',
      description: 'Total validated monthly recurring revenue across Enterprise and Mid-Market segments.',
      aggregation: 'sum',
      valueColumn: 'revenue_usd',
      denominatorColumn: null,
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'currency_usd',
      targetValue: 450000,
      direction: 'higher_is_better',
      sqlFormulaDisplay: buildSqlFormulaReference(
        { aggregation: 'sum', valueColumn: 'revenue_usd', denominatorColumn: null, filterColumn: null, filterValue: null, unit: 'currency_usd' },
        'saas_revenue_ledger_2026',
      ),
      isDemo: true,
      createdAt: isoOffset(2300),
    },
    {
      id: kpiMarginId,
      organizationId,
      workspaceId,
      datasetId: dsRevId,
      kpiKey: 'gross_margin_pct',
      name: 'Blended Gross Margin',
      description: 'SQL ratio of SUM(gross_profit_usd) / SUM(revenue_usd) * 100.',
      aggregation: 'ratio',
      valueColumn: 'gross_profit_usd',
      denominatorColumn: 'revenue_usd',
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'percent',
      targetValue: 78,
      direction: 'higher_is_better',
      sqlFormulaDisplay: buildSqlFormulaReference(
        { aggregation: 'ratio', valueColumn: 'gross_profit_usd', denominatorColumn: 'revenue_usd', filterColumn: null, filterValue: null, unit: 'percent' },
        'saas_revenue_ledger_2026',
      ),
      isDemo: true,
      createdAt: isoOffset(2290),
    },
    {
      id: kpiAccountsId,
      organizationId,
      workspaceId,
      datasetId: dsRevId,
      kpiKey: 'active_customer_accounts',
      name: 'Active Customer Accounts',
      description: 'Total active paying organizations summed across segments.',
      aggregation: 'sum',
      valueColumn: 'active_accounts',
      denominatorColumn: null,
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'count',
      targetValue: 130,
      direction: 'higher_is_better',
      sqlFormulaDisplay: buildSqlFormulaReference(
        { aggregation: 'sum', valueColumn: 'active_accounts', denominatorColumn: null, filterColumn: null, filterValue: null, unit: 'count' },
        'saas_revenue_ledger_2026',
      ),
      isDemo: true,
      createdAt: isoOffset(2280),
    },
  ];

  // Compute deterministic period snapshots for every seeded KPI
  const pulseSnapshots: PulseKpiSnapshotRecord[] = [];
  const periods = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
  for (const kpi of pulseKpis) {
    let prev: number | null = null;
    for (const period of periods) {
      const det = computeKpiFromDatasetRows(kpi, pulseDatasets[0], pulseDatasetRows, period);
      const deltaPct =
        prev !== null && prev !== 0
          ? Number((((det.computedValue - prev) / Math.abs(prev)) * 100).toFixed(2))
          : null;
      pulseSnapshots.push({
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        kpiId: kpi.id,
        datasetId: dsRevId,
        periodLabel: period,
        computedValue: det.computedValue,
        previousValue: prev,
        deltaPct,
        rowCount: det.rowCount,
        sqlReference: det.sqlReference,
        calculationTrace: det.trace,
        computedAt: isoOffset(60),
        isDemo: true,
      });
      prev = det.computedValue;
    }
  }

  const pulseDashboards: PulseDashboardRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      name: 'Executive Financial & Operations Pulse',
      description: 'SQL-verified MRR trajectory, blended gross margin, and segment breakdown.',
      layout: [
        { id: 'w-trend-mrr', widgetType: 'trend_line', title: 'Monthly Recurring Revenue Trend', kpiId: kpiRevId, datasetId: dsRevId, span: 2 },
        { id: 'w-bar-seg', widgetType: 'category_bar', title: 'Cumulative Revenue by Segment', datasetId: dsRevId, groupByColumn: 'segment', valueColumn: 'revenue_usd', span: 1 },
        { id: 'w-snap-table', widgetType: 'snapshot_table', title: 'Historical KPI Snapshots', kpiId: kpiMarginId, datasetId: dsRevId, span: 1 },
      ],
      isDefault: true,
      isDemo: true,
      createdAt: isoOffset(2200),
      updatedAt: isoOffset(60),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      name: 'Customer Growth & Gross Margin Review',
      description: 'Account expansion velocity paired with blended gross margin efficiency.',
      layout: [
        { id: 'w-trend-margin', widgetType: 'trend_line', title: 'Blended Gross Margin (%)', kpiId: kpiMarginId, datasetId: dsRevId, span: 1 },
        { id: 'w-trend-accts', widgetType: 'trend_line', title: 'Active Paying Accounts', kpiId: kpiAccountsId, datasetId: dsRevId, span: 1 },
        { id: 'w-snap-mrr', widgetType: 'snapshot_table', title: 'Monthly MRR Ledger Audit', kpiId: kpiRevId, datasetId: dsRevId, span: 2 },
      ],
      isDefault: false,
      isDemo: true,
      createdAt: isoOffset(1600),
      updatedAt: isoOffset(90),
    },
  ];

  const initialTrends = pulseKpis.map((kpi) =>
    computeKpiTrendAnalysis(
      kpi,
      pulseDatasets[0],
      pulseSnapshots.filter((s) => s.kpiId === kpi.id),
    ),
  );
  const initialReportData = buildPulseExecutiveReport({
    title: 'November 2026 SQL-Verified Executive Performance Report',
    datasets: pulseDatasets,
    kpis: pulseKpis,
    trends: initialTrends,
    snapshots: pulseSnapshots,
  });
  const boardReportData = buildPulseExecutiveReport({
    title: 'Q4 Board Margin & Customer Expansion Digest',
    datasets: pulseDatasets,
    kpis: pulseKpis,
    trends: initialTrends,
    snapshots: pulseSnapshots,
  });

  const pulseReports: PulseReportRecord[] = [
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      dashboardId: pulseDashboards[0].id,
      title: 'November 2026 SQL-Verified Executive Performance Report',
      summary: initialReportData.summary,
      metricsSnapshot: initialReportData.metricsSnapshot,
      trendFindings: initialReportData.trendFindings,
      calculationReferences: initialReportData.calculationReferences,
      isDemo: true,
      createdAt: isoOffset(45),
    },
    {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      dashboardId: pulseDashboards[1].id,
      title: 'Q4 Board Margin & Customer Expansion Digest',
      summary: boardReportData.summary,
      metricsSnapshot: boardReportData.metricsSnapshot,
      trendFindings: boardReportData.trendFindings,
      calculationReferences: boardReportData.calculationReferences,
      isDemo: true,
      createdAt: isoOffset(420),
    },
  ];

  return {
    scoutMissions,
    scoutTopics,
    scoutSources,
    scoutFindings,
    scoutReports,
    scoutUsage: { module: 'scout', requests30d: 14, units30d: 26, tokens30d: 4200, estimatedCostUsd30d: 0.0025 },
    signalSources,
    signalRules,
    signalEvents,
    signalAlerts,
    signalHistory,
    signalUsage: { module: 'signal', requests30d: 32, units30d: 64, tokens30d: 1100, estimatedCostUsd30d: 0.0007 },
    pulseDatasets,
    pulseDatasetRows,
    pulseKpis,
    pulseSnapshots,
    pulseDashboards,
    pulseReports,
    pulseUsage: { module: 'pulse', requests30d: 24, units30d: 48, tokens30d: 1850, estimatedCostUsd30d: 0.0011 },
  };
}

export function buildReviewPulsePayload(bi: ReviewBiSandbox): PulseWorkspacePayload {
  const dsMap = new Map(bi.pulseDatasets.map((d) => [d.id, d]));
  const trends = bi.pulseKpis
    .map((kpi) => {
      const ds = dsMap.get(kpi.datasetId);
      if (!ds) return null;
      return computeKpiTrendAnalysis(
        kpi,
        ds,
        bi.pulseSnapshots.filter((s) => s.kpiId === kpi.id),
      );
    })
    .filter((t): t is NonNullable<typeof t> => t !== null);

  const categoryBreakdowns = bi.pulseDatasets.flatMap((ds) => {
    const numCol = ds.schema.find((c) => c.type === 'currency_usd' || c.type === 'number');
    if (!numCol) return [];
    return computeCategoryBreakdown(
      ds,
      bi.pulseDatasetRows.filter((r) => r.datasetId === ds.id),
      numCol.name,
    );
  });

  return {
    migrationPending: false,
    datasets: bi.pulseDatasets,
    kpis: bi.pulseKpis,
    snapshots: bi.pulseSnapshots,
    trends,
    dashboards: bi.pulseDashboards,
    reports: bi.pulseReports,
    categoryBreakdowns,
    usage: bi.pulseUsage,
  };
}

export async function handleReviewBiRoute(params: {
  req: Request;
  res: Response;
  method: string;
  path: string;
  organizationId: string;
  workspaceId: string;
  actorName: string;
  bi: ReviewBiSandbox;
  onSyncCommandCenter?: (event: {
    type: 'discovery' | 'alert' | 'metric' | 'notification';
    title: string;
    summary: string;
    severity?: 'critical' | 'high' | 'medium';
    valueDisplay?: string;
    deltaLabel?: string;
    periodLabel?: string;
    sourceDomain?: string;
    module?: string;
  }) => void;
}): Promise<boolean> {
  const { req, res, method, path, organizationId, workspaceId, actorName, bi, onSyncCommandCenter } =
    params;

  // =========================================================================
  // SLATE SCOUT REVIEW ROUTES
  // =========================================================================
  if (method === 'GET' && path === '/scout/workspace') {
    const payload: ScoutWorkspacePayload = {
      migrationPending: false,
      providerStatus: {
        geminiSearchGroundingConfigured: isGeminiSearchGroundingConfigured(),
        configuredFeedSourcesCount: bi.scoutSources.filter(
          (s) => s.isEnabled && (s.sourceType === 'rss_feed' || s.sourceType === 'json_api'),
        ).length,
        activeScheduledMissionsCount: bi.scoutMissions.filter(
          (m) => m.status === 'active' && m.scheduleCadence !== 'manual',
        ).length,
      },
      missions: bi.scoutMissions,
      topics: bi.scoutTopics,
      sources: bi.scoutSources,
      findings: bi.scoutFindings,
      reports: bi.scoutReports,
      usage: bi.scoutUsage,
    };
    res.status(200).json(payload);
    return true;
  }

  if (method === 'POST' && path === '/scout/missions') {
    const body = req.body as {
      title?: string;
      objective?: string;
      missionType?: ScoutMissionType;
      scheduleCadence?: ScoutScheduleCadence;
      competitorNames?: string[];
    };
    if (!body.title?.trim() || !body.objective?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Title and objective are required.' } });
      return true;
    }
    const now = new Date().toISOString();
    const mission: ScoutMissionRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      title: body.title.trim(),
      objective: body.objective.trim(),
      missionType: body.missionType ?? 'market_intelligence',
      status: 'active',
      scheduleCadence: body.scheduleCadence ?? 'manual',
      nextRunAt: body.scheduleCadence && body.scheduleCadence !== 'manual' ? isoOffset(-1440) : null,
      lastRunAt: null,
      competitorNames: Array.isArray(body.competitorNames) ? body.competitorNames : [],
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };
    bi.scoutMissions.unshift(mission);
    bi.scoutUsage.requests30d += 1;
    bi.scoutUsage.units30d += 1;
    res.status(201).json({ mission });
    return true;
  }

  const scoutMissionPatch = path.match(/^\/scout\/missions\/([^/]+)$/);
  if (method === 'PATCH' && scoutMissionPatch) {
    const mission = bi.scoutMissions.find((m) => m.id === scoutMissionPatch[1]);
    if (!mission) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Research mission not found.' } });
      return true;
    }
    const body = req.body as { status?: ScoutMissionStatus; scheduleCadence?: ScoutScheduleCadence };
    if (body.status) mission.status = body.status;
    if (body.scheduleCadence) {
      mission.scheduleCadence = body.scheduleCadence;
      mission.nextRunAt = body.scheduleCadence === 'manual' ? null : isoOffset(-1440);
    }
    mission.updatedAt = new Date().toISOString();
    res.status(200).json({ mission });
    return true;
  }

  if (method === 'POST' && path === '/scout/topics') {
    const body = req.body as {
      missionId?: string;
      name?: string;
      keywords?: string[];
      category?: ScoutTopicCategory;
      priority?: 'high' | 'medium' | 'low';
    };
    if (!body.missionId || !body.name?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Mission and topic name are required.' } });
      return true;
    }
    const topic: ScoutTopicRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      missionId: body.missionId,
      name: body.name.trim(),
      keywords: Array.isArray(body.keywords) ? body.keywords : [],
      category: body.category ?? 'market',
      priority: body.priority ?? 'medium',
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    bi.scoutTopics.unshift(topic);
    res.status(201).json({ topic });
    return true;
  }

  if (method === 'POST' && path === '/scout/sources') {
    const body = req.body as {
      name?: string;
      sourceType?: ScoutSourceType;
      endpointUrl?: string | null;
      domain?: string;
      trustTier?: 'primary' | 'authorized' | 'monitored';
    };
    if (!body.name?.trim() || !body.sourceType) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Source name and type are required.' } });
      return true;
    }
    try {
      let validatedUrl: string | null = null;
      let domain = (body.domain ?? '').trim().toLowerCase();
      if (body.sourceType === 'rss_feed' || body.sourceType === 'json_api') {
        if (!body.endpointUrl) {
          throw new Error('Authorized RSS/JSON sources require a valid public http(s) URL.');
        }
        const safe = await assertSafeExternalUrl(body.endpointUrl);
        validatedUrl = safe.toString();
        domain = domain || safe.hostname.replace(/^www\./, '');
      } else if (body.endpointUrl) {
        const safe = validateExternalUrlSyntax(body.endpointUrl);
        validatedUrl = safe.toString();
        domain = domain || safe.hostname.replace(/^www\./, '');
      } else if (!domain) {
        domain = body.sourceType === 'gemini_search_grounding' ? 'google.com' : 'verified-internal';
      }

      const source: ScoutSourceRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        name: body.name.trim(),
        sourceType: body.sourceType,
        endpointUrl: validatedUrl,
        domain,
        trustTier: body.trustTier ?? 'authorized',
        isEnabled: true,
        lastFetchedAt: null,
        lastStatus: 'idle',
        lastError: null,
        isDemo: false,
        createdAt: new Date().toISOString(),
      };
      bi.scoutSources.unshift(source);
      bi.scoutUsage.requests30d += 1;
      res.status(201).json({ source });
    } catch (err) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? err.message : 'Invalid source URL.' },
      });
    }
    return true;
  }

  const scoutRunMatch = path.match(/^\/scout\/missions\/([^/]+)\/run$/);
  if (method === 'POST' && scoutRunMatch) {
    const mission = bi.scoutMissions.find((m) => m.id === scoutRunMatch[1]);
    if (!mission) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Research mission not found.' } });
      return true;
    }
    const body = (req.body ?? {}) as { sourceId?: string | null; useGeminiSearchGrounding?: boolean };
    const topics = bi.scoutTopics.filter((t) => t.missionId === mission.id && t.isActive);
    const keywords = topics.flatMap((t) => [t.name, ...t.keywords]);
    const findingsCreated: ScoutFindingRecord[] = [];
    const providerMessages: string[] = [];
    let tokensUsed = 0;

    const candidateSources = body.sourceId
      ? bi.scoutSources.filter((s) => s.id === body.sourceId && s.isEnabled)
      : bi.scoutSources.filter(
          (s) => s.isEnabled && (s.sourceType === 'rss_feed' || s.sourceType === 'json_api'),
        );

    for (const source of candidateSources) {
      if (!source.endpointUrl || (source.sourceType !== 'rss_feed' && source.sourceType !== 'json_api')) {
        continue;
      }
      const result = await fetchAuthorizedFeedSource({
        url: source.endpointUrl,
        sourceType: source.sourceType,
        keywords,
        maxItems: 4,
      });
      source.lastFetchedAt = new Date().toISOString();
      source.lastStatus = result.status === 'ok' ? 'ok' : result.status === 'error' ? 'error' : 'idle';
      source.lastError = result.status === 'error' ? result.message : null;
      providerMessages.push(`${source.name}: ${result.message}`);

      for (const item of result.items) {
        const finding: ScoutFindingRecord = {
          id: crypto.randomUUID(),
          organizationId,
          workspaceId,
          missionId: mission.id,
          topicId: topics[0]?.id ?? null,
          sourceId: source.id,
          findingType: inferFindingType(mission.missionType, `${item.title} ${item.summary}`),
          title: item.title,
          summary: item.summary,
          competitorName:
            mission.competitorNames.find((c) =>
              `${item.title} ${item.summary}`.toLowerCase().includes(c.toLowerCase()),
            ) ?? null,
          sourceProvider: item.provider,
          sourceTitle: source.name,
          sourceUrl: item.url,
          sourceDomain: item.domain,
          publishedAt: item.publishedAt,
          confidence: item.confidence,
          citations: item.citations,
          isDemo: false,
          createdAt: new Date().toISOString(),
        };
        bi.scoutFindings.unshift(finding);
        findingsCreated.push(finding);
      }
    }

    if (body.useGeminiSearchGrounding !== false) {
      const grounding = await runGeminiSearchGrounding({
        missionTitle: mission.title,
        objective: mission.objective,
        topics: topics.map((t) => t.name),
        competitors: mission.competitorNames,
        maxFindings: 4,
      });
      providerMessages.push(`Google Search Grounding: ${grounding.message}`);
      tokensUsed += grounding.tokensUsed;
      bi.scoutUsage.tokens30d += grounding.tokensUsed;
      bi.scoutUsage.estimatedCostUsd30d = Number(
        (bi.scoutUsage.estimatedCostUsd30d + grounding.estimatedCostUsd).toFixed(6),
      );
      for (const item of grounding.items) {
        const finding: ScoutFindingRecord = {
          id: crypto.randomUUID(),
          organizationId,
          workspaceId,
          missionId: mission.id,
          topicId: topics[0]?.id ?? null,
          sourceId: null,
          findingType: inferFindingType(mission.missionType, `${item.title} ${item.summary}`),
          title: item.title,
          summary: item.summary,
          competitorName:
            mission.competitorNames.find((c) =>
              `${item.title} ${item.summary}`.toLowerCase().includes(c.toLowerCase()),
            ) ?? null,
          sourceProvider: 'gemini_search_grounding',
          sourceTitle: item.title,
          sourceUrl: item.url,
          sourceDomain: item.domain,
          publishedAt: item.publishedAt,
          confidence: item.confidence,
          citations: item.citations,
          isDemo: false,
          createdAt: new Date().toISOString(),
        };
        bi.scoutFindings.unshift(finding);
        findingsCreated.push(finding);
      }
    }

    mission.lastRunAt = new Date().toISOString();
    bi.scoutUsage.requests30d += 1;
    bi.scoutUsage.units30d += Math.max(1, findingsCreated.length);

    for (const f of findingsCreated.slice(0, 3)) {
      onSyncCommandCenter?.({
        type: 'discovery',
        title: f.title,
        summary: f.summary,
        sourceDomain: f.sourceDomain,
      });
    }

    res.status(200).json({ findingsCreated, providerMessages, tokensUsed });
    return true;
  }

  if (method === 'POST' && path === '/scout/reports') {
    const body = req.body as { title?: string; missionId?: string | null };
    if (!body.title?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Report title is required.' } });
      return true;
    }
    const mission = body.missionId
      ? bi.scoutMissions.find((m) => m.id === body.missionId) ?? null
      : null;
    const findings = body.missionId
      ? bi.scoutFindings.filter((f) => f.missionId === body.missionId)
      : bi.scoutFindings;
    try {
      const built = buildGroundedScoutReport({ title: body.title.trim(), mission, findings });
      const report: ScoutReportRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        missionId: body.missionId ?? null,
        title: body.title.trim(),
        executiveSummary: built.executiveSummary,
        keyTakeaways: built.keyTakeaways,
        competitorMatrix: built.competitorMatrix,
        citations: built.citations,
        findingIds: built.findingIds,
        generatedByProvider: 'verified_citations',
        isDemo: false,
        createdAt: new Date().toISOString(),
      };
      bi.scoutReports.unshift(report);
      bi.scoutUsage.requests30d += 1;
      res.status(201).json({ report });
    } catch (err) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? err.message : 'Unable to generate report.' },
      });
    }
    return true;
  }

  // =========================================================================
  // SLATE SIGNAL REVIEW ROUTES
  // =========================================================================
  if (method === 'GET' && path === '/signal/workspace') {
    const payload: SignalWorkspacePayload = {
      migrationPending: false,
      sources: bi.signalSources,
      rules: bi.signalRules,
      events: bi.signalEvents,
      alerts: bi.signalAlerts,
      history: bi.signalHistory,
      counts: {
        openRuleAlerts: bi.signalAlerts.filter((a) => a.origin === 'rule_based' && a.status !== 'resolved').length,
        openAiObservations: bi.signalAlerts.filter((a) => a.origin === 'ai_observation' && a.status !== 'resolved').length,
        escalatedAlerts: bi.signalAlerts.filter((a) => a.status === 'escalated').length,
        resolvedAlerts: bi.signalAlerts.filter((a) => a.status === 'resolved').length,
        activeRules: bi.signalRules.filter((r) => r.isEnabled).length,
      },
      usage: bi.signalUsage,
    };
    res.status(200).json(payload);
    return true;
  }

  if (method === 'POST' && path === '/signal/sources') {
    const body = req.body as {
      name?: string;
      sourceKey?: string;
      sourceType?: SignalSourceType;
      description?: string | null;
    };
    if (!body.name?.trim() || !body.sourceKey?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Source name and key are required.' } });
      return true;
    }
    const source: SignalSourceRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      name: body.name.trim(),
      sourceKey: body.sourceKey.trim().toLowerCase(),
      sourceType: body.sourceType ?? 'webhook',
      description: body.description ?? null,
      isEnabled: true,
      lastEventAt: null,
      isDemo: false,
      createdAt: new Date().toISOString(),
    };
    bi.signalSources.unshift(source);
    res.status(201).json({ source });
    return true;
  }

  if (method === 'POST' && path === '/signal/rules') {
    const body = req.body as {
      sourceId?: string | null;
      name?: string;
      description?: string | null;
      metricKey?: string;
      operator?: SignalRuleOperator;
      thresholdValue?: number | null;
      thresholdText?: string | null;
      priority?: SignalPriority;
      escalationTarget?: string | null;
      escalationSlaMinutes?: number;
    };
    if (!body.name?.trim() || !body.metricKey?.trim() || !body.operator) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Rule name, metric key, and operator are required.' } });
      return true;
    }
    const rule: SignalRuleRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      sourceId: body.sourceId ?? null,
      name: body.name.trim(),
      description: body.description ?? null,
      metricKey: body.metricKey.trim(),
      operator: body.operator,
      thresholdValue: typeof body.thresholdValue === 'number' ? body.thresholdValue : null,
      thresholdText: body.thresholdText ?? null,
      priority: body.priority ?? 'high',
      escalationTarget: body.escalationTarget ?? null,
      escalationSlaMinutes: body.escalationSlaMinutes ?? 60,
      isEnabled: true,
      lastTriggeredAt: null,
      triggerCount: 0,
      isDemo: false,
      createdAt: new Date().toISOString(),
    };
    bi.signalRules.unshift(rule);
    bi.signalHistory.unshift({
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: null,
      ruleId: rule.id,
      eventId: null,
      actionType: 'rule_updated',
      actorName,
      detail: `Created deterministic rule "${rule.name}" (${rule.metricKey} ${rule.operator} ${rule.thresholdValue ?? rule.thresholdText ?? ''}).`,
      createdAt: new Date().toISOString(),
    });
    res.status(201).json({ rule });
    return true;
  }

  const toggleRuleMatch = path.match(/^\/signal\/rules\/([^/]+)$/);
  if (method === 'PATCH' && toggleRuleMatch) {
    const rule = bi.signalRules.find((r) => r.id === toggleRuleMatch[1]);
    if (!rule) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Signal rule not found.' } });
      return true;
    }
    rule.isEnabled = Boolean((req.body as { isEnabled?: boolean })?.isEnabled);
    bi.signalHistory.unshift({
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: null,
      ruleId: rule.id,
      eventId: null,
      actionType: 'rule_updated',
      actorName,
      detail: `${rule.isEnabled ? 'Enabled' : 'Paused'} monitoring rule "${rule.name}".`,
      createdAt: new Date().toISOString(),
    });
    res.status(200).json({ rule });
    return true;
  }

  if (method === 'POST' && path === '/signal/events') {
    const body = req.body as {
      sourceId?: string;
      eventType?: string;
      metricKey?: string;
      metricValue?: number | null;
      previousValue?: number | null;
      textValue?: string | null;
      payload?: Record<string, unknown>;
    };
    const source = bi.signalSources.find((s) => s.id === body.sourceId);
    if (!source || !body.eventType?.trim() || !body.metricKey?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Valid configured source, event type, and metric key are required.' } });
      return true;
    }

    const evaluation = evaluateSignalRulesAgainstEvent(
      {
        sourceId: source.id,
        eventType: body.eventType.trim(),
        metricKey: body.metricKey.trim(),
        metricValue: typeof body.metricValue === 'number' ? body.metricValue : null,
        previousValue: typeof body.previousValue === 'number' ? body.previousValue : null,
        textValue: body.textValue ?? null,
      },
      bi.signalRules.filter((r) => r.isEnabled),
    );

    const now = new Date().toISOString();
    const event: SignalEventRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      sourceId: source.id,
      eventType: body.eventType.trim(),
      metricKey: body.metricKey.trim(),
      metricValue: typeof body.metricValue === 'number' ? body.metricValue : null,
      previousValue: typeof body.previousValue === 'number' ? body.previousValue : null,
      textValue: body.textValue ?? null,
      payload: body.payload ?? {},
      evaluatedRulesCount: evaluation.evaluatedCount,
      triggeredAlertsCount: evaluation.matches.length,
      occurredAt: now,
      isDemo: false,
    };
    source.lastEventAt = now;
    bi.signalEvents.unshift(event);
    bi.signalHistory.unshift({
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: null,
      ruleId: null,
      eventId: event.id,
      actionType: 'event_ingested',
      actorName,
      detail: `Ingested event "${event.eventType}" (${event.metricKey}=${event.metricValue ?? event.textValue ?? 'n/a'}) from ${source.name}.`,
      createdAt: now,
    });

    const triggeredAlerts: SignalAlertRecord[] = [];
    for (const match of evaluation.matches) {
      const alert: SignalAlertRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        sourceId: source.id,
        ruleId: match.rule.id,
        eventId: event.id,
        origin: 'rule_based',
        priority: match.rule.priority,
        status: 'open',
        title: `${match.rule.name} (${match.ruleExpression})`,
        summary: match.summary,
        ruleExpression: match.ruleExpression,
        observedValue: match.observedValue,
        thresholdDisplay: match.thresholdDisplay,
        assignedToUserId: null,
        assignedToName: null,
        escalatedTo: match.rule.escalationTarget,
        escalationLevel: 0,
        escalatedAt: null,
        acknowledgedAt: null,
        resolvedAt: null,
        resolutionNote: null,
        evidence: { sourceName: source.name, eventType: event.eventType, metricValue: event.metricValue },
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      };
      match.rule.lastTriggeredAt = now;
      match.rule.triggerCount += 1;
      bi.signalAlerts.unshift(alert);
      triggeredAlerts.push(alert);

      bi.signalHistory.unshift({
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        alertId: alert.id,
        ruleId: match.rule.id,
        eventId: event.id,
        actionType: 'rule_triggered',
        actorName: 'Rule Engine',
        detail: `Rule-based ${alert.priority.toUpperCase()} alert triggered: ${alert.title}`,
        createdAt: now,
      });

      onSyncCommandCenter?.({
        type: 'alert',
        title: `[Rule] ${alert.title}`,
        summary: alert.summary,
        severity: alert.priority === 'critical' ? 'critical' : alert.priority === 'high' ? 'high' : 'medium',
      });
      onSyncCommandCenter?.({
        type: 'notification',
        title: `Slate Signal Rule Alert (${alert.priority.toUpperCase()})`,
        summary: alert.title,
        module: 'signal',
      });
    }

    bi.signalUsage.requests30d += 1;
    bi.signalUsage.units30d += 1 + evaluation.evaluatedCount;
    res.status(201).json({ event, triggeredAlerts });
    return true;
  }

  if (method === 'POST' && path === '/signal/observations') {
    const body = (req.body ?? {}) as { focusPrompt?: string };
    try {
      const obs = await generateAiSignalObservation({
        recentEvents: bi.signalEvents,
        recentRuleAlerts: bi.signalAlerts.filter((a) => a.origin === 'rule_based'),
        focusPrompt: body.focusPrompt,
      });
      const now = new Date().toISOString();
      const alert: SignalAlertRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        sourceId: null,
        ruleId: null,
        eventId: bi.signalEvents[0]?.id ?? null,
        origin: 'ai_observation',
        priority: obs.priority,
        status: 'open',
        title: obs.title,
        summary: obs.summary,
        ruleExpression: null,
        observedValue: `${bi.signalEvents.length} recent event(s)`,
        thresholdDisplay: 'AI contextual synthesis (non-rule)',
        assignedToUserId: null,
        assignedToName: null,
        escalatedTo: null,
        escalationLevel: 0,
        escalatedAt: null,
        acknowledgedAt: null,
        resolvedAt: null,
        resolutionNote: null,
        evidence: obs.evidence,
        isDemo: false,
        createdAt: now,
        updatedAt: now,
      };
      bi.signalAlerts.unshift(alert);
      bi.signalHistory.unshift({
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        alertId: alert.id,
        ruleId: null,
        eventId: null,
        actionType: 'ai_observation_created',
        actorName,
        detail: `Generated AI observation (${obs.provider}) from ${bi.signalEvents.length} real event(s).`,
        createdAt: now,
      });
      bi.signalUsage.requests30d += 1;
      bi.signalUsage.tokens30d += obs.tokensUsed;
      res.status(201).json({ alert });
    } catch (err) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? err.message : 'Unable to generate observation.' },
      });
    }
    return true;
  }

  const alertActionMatch = path.match(/^\/signal\/alerts\/([^/]+)\/action$/);
  if (method === 'POST' && alertActionMatch) {
    const alert = bi.signalAlerts.find((a) => a.id === alertActionMatch[1]);
    if (!alert) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Signal alert not found.' } });
      return true;
    }
    const body = req.body as {
      action?: 'assign' | 'acknowledge' | 'escalate' | 'resolve';
      assignedToName?: string;
      escalatedTo?: string;
      resolutionNote?: string;
    };
    const now = new Date().toISOString();
    let detail = '';
    let actionType: SignalHistoryRecord['actionType'] = 'acknowledged';

    if (body.action === 'assign') {
      alert.assignedToName = body.assignedToName?.trim() || actorName;
      actionType = 'assigned';
      detail = `Assigned alert to ${alert.assignedToName}.`;
    } else if (body.action === 'acknowledge') {
      alert.status = 'acknowledged';
      alert.acknowledgedAt = now;
      actionType = 'acknowledged';
      detail = `Acknowledged alert "${alert.title}".`;
    } else if (body.action === 'escalate') {
      alert.status = 'escalated';
      alert.escalationLevel += 1;
      alert.escalatedTo = body.escalatedTo?.trim() || alert.escalatedTo || 'Operations Lead';
      alert.escalatedAt = now;
      actionType = 'escalated';
      detail = `Escalated alert to ${alert.escalatedTo} (Level ${alert.escalationLevel}).`;
      onSyncCommandCenter?.({
        type: 'notification',
        title: `Slate Signal Escalation: ${alert.title}`,
        summary: detail,
        module: 'signal',
      });
    } else if (body.action === 'resolve') {
      alert.status = 'resolved';
      alert.resolvedAt = now;
      alert.resolutionNote = body.resolutionNote?.trim() || 'Resolved by operator.';
      actionType = 'resolved';
      detail = `Resolved alert: ${alert.resolutionNote}`;
    }

    alert.updatedAt = now;
    bi.signalHistory.unshift({
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      alertId: alert.id,
      ruleId: alert.ruleId,
      eventId: alert.eventId,
      actionType,
      actorName,
      detail,
      createdAt: now,
    });
    res.status(200).json({ alert });
    return true;
  }

  // =========================================================================
  // SLATE PULSE REVIEW ROUTES
  // =========================================================================
  if (method === 'GET' && path === '/pulse/workspace') {
    res.status(200).json(buildReviewPulsePayload(bi));
    return true;
  }

  if (method === 'POST' && path === '/pulse/datasets') {
    const body = req.body as {
      name?: string;
      datasetKey?: string;
      description?: string | null;
      sourceSystem?: string;
      schema?: PulseColumnSchema[];
      rows?: Array<Record<string, unknown>>;
      csvText?: string;
    };
    const rawRows = body.csvText ? parseCsvTextToRows(body.csvText) : (body.rows ?? []);
    const validation = validateDatasetRows(body.schema ?? [], rawRows);
    if (!body.name?.trim() || !body.datasetKey?.trim() || !validation.valid) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: validation.valid
            ? 'Dataset name and key are required.'
            : `Dataset validation failed: ${validation.errors.slice(0, 4).join(' ')}`,
        },
      });
      return true;
    }

    const now = new Date().toISOString();
    const dataset: PulseDatasetRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      name: body.name.trim(),
      datasetKey: body.datasetKey.trim().toLowerCase(),
      description: body.description ?? null,
      sourceSystem: body.sourceSystem ?? (body.csvText ? 'csv_upload' : 'validated_api'),
      schema: body.schema ?? [],
      rowCount: validation.normalizedRows.length,
      validationStatus: 'validated',
      validationErrors: [],
      checksumSha256: validation.checksumSha256,
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };
    bi.pulseDatasets.unshift(dataset);
    for (const r of validation.normalizedRows) {
      bi.pulseDatasetRows.push({
        id: crypto.randomUUID(),
        organizationId,
        datasetId: dataset.id,
        rowIndex: r.rowIndex,
        periodLabel: r.periodLabel,
        categoryLabel: r.categoryLabel,
        values: r.values,
      });
    }
    bi.pulseUsage.requests30d += 1;
    bi.pulseUsage.units30d += validation.normalizedRows.length;
    res.status(201).json({ dataset });
    return true;
  }

  if (method === 'POST' && path === '/pulse/kpis') {
    const body = req.body as {
      datasetId?: string;
      kpiKey?: string;
      name?: string;
      description?: string | null;
      aggregation?: PulseAggregation;
      valueColumn?: string;
      denominatorColumn?: string | null;
      periodColumn?: string | null;
      filterColumn?: string | null;
      filterValue?: string | null;
      unit?: PulseUnit;
      targetValue?: number | null;
      direction?: PulseDirection;
    };
    const dataset = bi.pulseDatasets.find((d) => d.id === body.datasetId);
    if (!dataset || !body.name?.trim() || !body.kpiKey?.trim() || !body.aggregation || !body.valueColumn) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Valid dataset, KPI name, key, aggregation, and value column are required.' } });
      return true;
    }

    const colNames = new Set(dataset.schema.map((c) => c.name));
    if (!colNames.has(body.valueColumn)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: `Column "${body.valueColumn}" not found in dataset.` } });
      return true;
    }

    const kpi: PulseKpiDefinitionRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      datasetId: dataset.id,
      kpiKey: body.kpiKey.trim().toLowerCase(),
      name: body.name.trim(),
      description: body.description ?? null,
      aggregation: body.aggregation,
      valueColumn: body.valueColumn,
      denominatorColumn: body.denominatorColumn ?? null,
      periodColumn: body.periodColumn ?? null,
      filterColumn: body.filterColumn ?? null,
      filterValue: body.filterValue ?? null,
      unit: body.unit ?? 'number',
      targetValue: typeof body.targetValue === 'number' ? body.targetValue : null,
      direction: body.direction ?? 'higher_is_better',
      sqlFormulaDisplay: buildSqlFormulaReference(
        {
          aggregation: body.aggregation,
          valueColumn: body.valueColumn,
          denominatorColumn: body.denominatorColumn ?? null,
          filterColumn: body.filterColumn ?? null,
          filterValue: body.filterValue ?? null,
          unit: body.unit ?? 'number',
        },
        dataset.datasetKey,
      ),
      isDemo: false,
      createdAt: new Date().toISOString(),
    };
    bi.pulseKpis.unshift(kpi);

    const dsRows = bi.pulseDatasetRows.filter((r) => r.datasetId === dataset.id);
    const periods = Array.from(
      new Set(dsRows.map((r) => r.periodLabel).filter((p): p is string => Boolean(p))),
    ).sort();
    const targetPeriods = periods.length > 0 ? periods : ['ALL'];

    const snapshots: PulseKpiSnapshotRecord[] = [];
    let prev: number | null = null;
    for (const period of targetPeriods) {
      const det = computeKpiFromDatasetRows(kpi, dataset, dsRows, period);
      const deltaPct =
        prev !== null && prev !== 0
          ? Number((((det.computedValue - prev) / Math.abs(prev)) * 100).toFixed(2))
          : null;
      const snap: PulseKpiSnapshotRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        kpiId: kpi.id,
        datasetId: dataset.id,
        periodLabel: period,
        computedValue: det.computedValue,
        previousValue: prev,
        deltaPct,
        rowCount: det.rowCount,
        sqlReference: det.sqlReference,
        calculationTrace: det.trace,
        computedAt: new Date().toISOString(),
        isDemo: false,
      };
      bi.pulseSnapshots.push(snap);
      snapshots.push(snap);
      prev = det.computedValue;
    }

    const latest = snapshots[snapshots.length - 1];
    if (latest) {
      onSyncCommandCenter?.({
        type: 'metric',
        title: kpi.name,
        summary: latest.sqlReference,
        valueDisplay: formatPulseValue(latest.computedValue, kpi.unit),
        deltaLabel: latest.deltaPct !== null ? `${latest.deltaPct > 0 ? '+' : ''}${latest.deltaPct}%` : 'Baseline',
        periodLabel: latest.periodLabel,
      });
    }

    bi.pulseUsage.requests30d += 1;
    bi.pulseUsage.units30d += snapshots.length;
    res.status(201).json({ kpi, snapshots });
    return true;
  }

  const recomputeMatch = path.match(/^\/pulse\/kpis\/([^/]+)\/compute$/);
  if (method === 'POST' && recomputeMatch) {
    const kpi = bi.pulseKpis.find((k) => k.id === recomputeMatch[1]);
    const dataset = kpi ? bi.pulseDatasets.find((d) => d.id === kpi.datasetId) : null;
    if (!kpi || !dataset) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'KPI definition not found.' } });
      return true;
    }
    bi.pulseSnapshots = bi.pulseSnapshots.filter((s) => s.kpiId !== kpi.id);
    const dsRows = bi.pulseDatasetRows.filter((r) => r.datasetId === dataset.id);
    const periods = Array.from(
      new Set(dsRows.map((r) => r.periodLabel).filter((p): p is string => Boolean(p))),
    ).sort();
    const targetPeriods = periods.length > 0 ? periods : ['ALL'];
    const snapshots: PulseKpiSnapshotRecord[] = [];
    let prev: number | null = null;
    for (const period of targetPeriods) {
      const det = computeKpiFromDatasetRows(kpi, dataset, dsRows, period);
      const deltaPct =
        prev !== null && prev !== 0
          ? Number((((det.computedValue - prev) / Math.abs(prev)) * 100).toFixed(2))
          : null;
      const snap: PulseKpiSnapshotRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        kpiId: kpi.id,
        datasetId: dataset.id,
        periodLabel: period,
        computedValue: det.computedValue,
        previousValue: prev,
        deltaPct,
        rowCount: det.rowCount,
        sqlReference: det.sqlReference,
        calculationTrace: det.trace,
        computedAt: new Date().toISOString(),
        isDemo: false,
      };
      bi.pulseSnapshots.push(snap);
      snapshots.push(snap);
      prev = det.computedValue;
    }
    res.status(200).json({ snapshots });
    return true;
  }

  if (method === 'POST' && path === '/pulse/dashboards') {
    const body = req.body as {
      dashboardId?: string;
      name?: string;
      description?: string | null;
      layout?: PulseDashboardWidgetConfig[];
    };
    if (!body.name?.trim() || !Array.isArray(body.layout) || body.layout.length === 0) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Dashboard name and at least one widget are required.' } });
      return true;
    }
    const now = new Date().toISOString();
    const existing = body.dashboardId
      ? bi.pulseDashboards.find((d) => d.id === body.dashboardId)
      : undefined;
    if (existing) {
      existing.name = body.name.trim();
      existing.description = body.description ?? null;
      existing.layout = body.layout;
      existing.updatedAt = now;
      res.status(200).json({ dashboard: existing });
      return true;
    }
    const dashboard: PulseDashboardRecord = {
      id: crypto.randomUUID(),
      organizationId,
      workspaceId,
      name: body.name.trim(),
      description: body.description ?? null,
      layout: body.layout,
      isDefault: false,
      isDemo: false,
      createdAt: now,
      updatedAt: now,
    };
    bi.pulseDashboards.unshift(dashboard);
    res.status(201).json({ dashboard });
    return true;
  }

  if (method === 'POST' && path === '/pulse/reports') {
    const body = req.body as { title?: string; dashboardId?: string | null };
    if (!body.title?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Report title is required.' } });
      return true;
    }
    const payload = buildReviewPulsePayload(bi);
    try {
      const built = buildPulseExecutiveReport({
        title: body.title.trim(),
        datasets: payload.datasets,
        kpis: payload.kpis,
        trends: payload.trends,
        snapshots: payload.snapshots,
      });
      const report: PulseReportRecord = {
        id: crypto.randomUUID(),
        organizationId,
        workspaceId,
        dashboardId: body.dashboardId ?? null,
        title: body.title.trim(),
        summary: built.summary,
        metricsSnapshot: built.metricsSnapshot,
        trendFindings: built.trendFindings,
        calculationReferences: built.calculationReferences,
        isDemo: false,
        createdAt: new Date().toISOString(),
      };
      bi.pulseReports.unshift(report);
      bi.pulseUsage.requests30d += 1;
      onSyncCommandCenter?.({
        type: 'notification',
        title: `Slate Pulse Report Published: ${report.title}`,
        summary: report.summary,
        module: 'pulse',
      });
      res.status(201).json({ report });
    } catch (err) {
      res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: err instanceof Error ? err.message : 'Unable to generate report.' },
      });
    }
    return true;
  }

  if (method === 'POST' && path === '/pulse/analytics/query') {
    const body = req.body as { question?: string };
    if (!body.question?.trim()) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Analytics question is required.' } });
      return true;
    }
    const payload = buildReviewPulsePayload(bi);
    const result = await answerNaturalLanguageAnalytics({
      question: body.question.trim(),
      datasets: payload.datasets,
      kpis: payload.kpis,
      trends: payload.trends,
    });
    bi.pulseUsage.requests30d += 1;
    bi.pulseUsage.tokens30d += result.tokensUsed;
    bi.pulseUsage.estimatedCostUsd30d = Number(
      (bi.pulseUsage.estimatedCostUsd30d + result.estimatedCostUsd).toFixed(6),
    );
    res.status(200).json(result.response);
    return true;
  }

  return false;
}
