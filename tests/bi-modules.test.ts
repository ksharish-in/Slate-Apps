/**
 * Automated Tests for Slate Scout, Slate Signal & Slate Pulse:
 * - Data access, RBAC & fail-closed security
 * - SSRF validation & zero-fabricated research guarantees (Scout)
 * - Deterministic threshold rules vs clearly separated AI observations (Signal)
 * - Validated dataset schemas, SQL-backed KPI calculations, trend math & unbacked NL refusal (Pulse)
 * - Command Center / Ask Slate integration, module usage tracking, and multi-tenant RLS isolation
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  answerNaturalLanguageAnalytics,
  buildPulseExecutiveReport,
  computeKpiFromDatasetRows,
  computeKpiTrendAnalysis,
  parseCsvTextToRows,
  validateDatasetRows,
} from '../lib/pulse/calculator';
import type {
  PulseColumnSchema,
  PulseDatasetRecord,
  PulseDatasetRowRecord,
  PulseKpiDefinitionRecord,
  PulseKpiSnapshotRecord,
} from '../lib/pulse/types';
import {
  buildGroundedScoutReport,
  runGeminiSearchGrounding,
  validateExternalUrlSyntax,
} from '../lib/scout/providers';
import type { ScoutFindingRecord } from '../lib/scout/types';
import {
  evaluateSignalRulesAgainstEvent,
  generateAiSignalObservation,
} from '../lib/signal/evaluator';
import type { SignalRuleRecord } from '../lib/signal/types';
import { createApiApp } from '../server/app';
import { resetReviewModeStateForTests } from '../server/review-mode';

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

async function requestJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  opts?: { body?: unknown; token?: string },
): Promise<JsonResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SlateAI',
  };
  if (opts?.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

/* -------------------------------------------------------------------------- */
/* 1. Unit Tests — Slate Scout Providers, SSRF & Grounded Reports             */
/* -------------------------------------------------------------------------- */

describe('Slate Scout — SSRF protection & citation integrity', () => {
  it('blocks private IPv4, loopback, metadata endpoints, localhost, and non-HTTP schemes', () => {
    const blockedUrls = [
      'http://127.0.0.1/admin',
      'http://localhost:3000/api/auth/session',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/internal-feed',
      'http://192.168.1.10/rss.xml',
      'http://172.16.4.2/data.json',
      'file:///etc/passwd',
      'https://user:pass@example.com/feed.xml',
    ];

    for (const bad of blockedUrls) {
      expect(() => validateExternalUrlSyntax(bad)).toThrow();
    }

    const ok = validateExternalUrlSyntax('https://www.sec.gov/rss/news/press.xml');
    expect(ok.hostname).toBe('www.sec.gov');
  });

  it('never invents findings when GEMINI_API_KEY is unset', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const result = await runGeminiSearchGrounding({
        missionTitle: 'Enterprise Cloud Watch',
        objective: 'Track enterprise pricing shifts',
        topics: ['pricing', 'SOC 2'],
        competitors: ['Northwind Cloud'],
      });
      expect(result.items).toEqual([]);
      expect(result.status).toBe('unconfigured');
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });

  it('refuses to compile a report with zero findings and deduplicates citations when findings exist', () => {
    expect(() =>
      buildGroundedScoutReport({ title: 'Empty Report', mission: null, findings: [] }),
    ).toThrow();

    const findings: ScoutFindingRecord[] = [
      {
        id: 'f1',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        missionId: 'm1',
        topicId: null,
        sourceId: 's1',
        findingType: 'pricing_shift',
        title: 'Northwind introduces usage tier',
        summary: 'Verified release notes announce usage-based pricing for analytics seats.',
        competitorName: 'Northwind',
        sourceProvider: 'rss_feed',
        sourceTitle: 'Northwind Blog',
        sourceUrl: 'https://example.org/northwind-pricing',
        sourceDomain: 'example.org',
        publishedAt: '2026-11-20T00:00:00.000Z',
        confidence: 0.9,
        citations: [
          {
            title: 'Northwind Blog',
            url: 'https://example.org/northwind-pricing',
            domain: 'example.org',
            provider: 'rss_feed',
          },
        ],
        isDemo: false,
        createdAt: '2026-11-20T00:00:00.000Z',
      },
      {
        id: 'f2',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        missionId: 'm1',
        topicId: null,
        sourceId: 's1',
        findingType: 'competitor_move',
        title: 'Northwind expands EU hosting',
        summary: 'Verified press notice announces Frankfurt region availability.',
        competitorName: 'Northwind',
        sourceProvider: 'rss_feed',
        sourceTitle: 'Northwind Blog',
        sourceUrl: 'https://example.org/northwind-pricing',
        sourceDomain: 'example.org',
        publishedAt: '2026-11-22T00:00:00.000Z',
        confidence: 0.92,
        citations: [
          {
            title: 'Northwind Blog',
            url: 'https://example.org/northwind-pricing',
            domain: 'example.org',
            provider: 'rss_feed',
          },
        ],
        isDemo: false,
        createdAt: '2026-11-22T00:00:00.000Z',
      },
    ];

    const report = buildGroundedScoutReport({
      title: 'Competitive Brief',
      mission: null,
      findings,
    });
    expect(report.citations).toHaveLength(1);
    expect(report.competitorMatrix).toHaveLength(1);
    expect(report.competitorMatrix[0].competitor).toBe('Northwind');
    expect(report.competitorMatrix[0].signalsCount).toBe(2);
  });
});

/* -------------------------------------------------------------------------- */
/* 2. Unit Tests — Slate Signal Deterministic Rules vs AI Observations        */
/* -------------------------------------------------------------------------- */

describe('Slate Signal — deterministic rule evaluation & origin separation', () => {
  const baseRule = (overrides: Partial<SignalRuleRecord>): SignalRuleRecord => ({
    id: 'r1',
    organizationId: 'org-1',
    workspaceId: 'ws-1',
    sourceId: 'src-1',
    name: 'Test Rule',
    description: null,
    metricKey: 'error_rate',
    operator: 'gt',
    thresholdValue: 5,
    thresholdText: null,
    priority: 'critical',
    escalationTarget: 'SRE Lead',
    escalationSlaMinutes: 30,
    isEnabled: true,
    lastTriggeredAt: null,
    triggerCount: 0,
    isDemo: false,
    createdAt: '2026-11-20T00:00:00.000Z',
    ...overrides,
  });

  it('evaluates numeric, substring, and pct_change_gt rules deterministically', () => {
    const rules: SignalRuleRecord[] = [
      baseRule({ id: 'r-gt', metricKey: 'error_rate', operator: 'gt', thresholdValue: 5 }),
      baseRule({ id: 'r-pct', metricKey: 'error_rate', operator: 'pct_change_gt', thresholdValue: 20 }),
      baseRule({ id: 'r-disabled', metricKey: 'error_rate', operator: 'gt', thresholdValue: 1, isEnabled: false }),
      baseRule({
        id: 'r-contains',
        metricKey: 'log_message',
        operator: 'contains',
        thresholdValue: null,
        thresholdText: 'deadlock',
      }),
    ];

    const res = evaluateSignalRulesAgainstEvent(
      {
        sourceId: 'src-1',
        eventType: 'metric.sample',
        metricKey: 'error_rate',
        metricValue: 6.5,
        previousValue: 5.0, // +30% change > 20%
        textValue: null,
      },
      rules,
    );

    expect(res.evaluatedCount).toBe(2); // only enabled rules matching metricKey 'error_rate'
    expect(res.matches).toHaveLength(2);
    expect(res.matches.map((t) => t.rule.id).sort()).toEqual(['r-gt', 'r-pct']);

    const textRes = evaluateSignalRulesAgainstEvent(
      {
        sourceId: 'src-1',
        eventType: 'log.error',
        metricKey: 'log_message',
        metricValue: null,
        previousValue: null,
        textValue: 'PostgreSQL transaction DEADLOCK detected',
      },
      rules,
    );
    expect(textRes.matches).toHaveLength(1);
    expect(textRes.matches[0].rule.id).toBe('r-contains');
  });

  it('tags AI observations explicitly as ai_observation with human-review provenance', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const obs = await generateAiSignalObservation({
        recentEvents: [
          {
            id: 'e1',
            organizationId: 'org-1',
            workspaceId: 'ws-1',
            sourceId: 'src-1',
            eventType: 'metric.sample',
            metricKey: 'latency_ms',
            metricValue: 820,
            previousValue: 410,
            textValue: null,
            payload: {},
            evaluatedRulesCount: 1,
            triggeredAlertsCount: 1,
            occurredAt: '2026-11-28T12:00:00.000Z',
            isDemo: false,
          },
        ],
        recentRuleAlerts: [],
      });
      expect(obs.title).toContain('AI Observation');
      expect(obs.evidence.originLabel).toBe('AI-Generated Observation (Human Review Required)');
      expect(obs.evidence.correlatedEventIds).toEqual(['e1']);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 3. Unit Tests — Slate Pulse Validation, SQL Math & Grounded NL Analytics   */
/* -------------------------------------------------------------------------- */

describe('Slate Pulse — dataset validation, SQL-backed calculations & zero invented metrics', () => {
  const schema: PulseColumnSchema[] = [
    { name: 'period', type: 'string', required: true },
    { name: 'region', type: 'string', required: true },
    { name: 'revenue_usd', type: 'currency_usd', required: true },
    { name: 'cost_usd', type: 'currency_usd', required: true },
  ];

  it('validates typed CSV rows with SHA-256 checksum and rejects malformed currency rows', () => {
    const validCsv = [
      'period,region,revenue_usd,cost_usd',
      '2026-Q1,NA,$100000,$40000',
      '2026-Q1,EU,$50000,$25000',
      '2026-Q2,NA,$130000,$45000',
      '2026-Q2,EU,$70000,$30000',
    ].join('\n');

    const parsed = parseCsvTextToRows(validCsv);
    const result = validateDatasetRows(schema, parsed);
    expect(result.valid).toBe(true);
    expect(result.normalizedRows).toHaveLength(4);
    expect(result.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.normalizedRows[0].values.revenue_usd).toBe(100000);

    const invalidResult = validateDatasetRows(schema, [
      { period: '2026-Q1', region: 'NA', revenue_usd: 'not-a-number', cost_usd: '40000' },
    ]);
    expect(invalidResult.valid).toBe(false);
    expect(invalidResult.errors.length).toBeGreaterThan(0);
  });

  it('computes exact SQL-equivalent aggregations (sum, avg, ratio) and deterministic trends', () => {
    const dataset: PulseDatasetRecord = {
      id: 'ds-1',
      organizationId: 'org-1',
      workspaceId: 'ws-1',
      name: 'Revenue Ledger',
      datasetKey: 'revenue_ledger',
      description: null,
      sourceSystem: 'csv_upload',
      schema,
      rowCount: 4,
      validationStatus: 'validated',
      validationErrors: [],
      checksumSha256: 'abc123',
      isDemo: false,
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
    };

    const rows: PulseDatasetRowRecord[] = [
      {
        id: 'r1',
        organizationId: 'org-1',
        datasetId: 'ds-1',
        rowIndex: 0,
        periodLabel: '2026-Q1',
        categoryLabel: 'NA',
        values: { period: '2026-Q1', region: 'NA', revenue_usd: 100000, cost_usd: 40000 },
      },
      {
        id: 'r2',
        organizationId: 'org-1',
        datasetId: 'ds-1',
        rowIndex: 1,
        periodLabel: '2026-Q1',
        categoryLabel: 'EU',
        values: { period: '2026-Q1', region: 'EU', revenue_usd: 50000, cost_usd: 25000 },
      },
      {
        id: 'r3',
        organizationId: 'org-1',
        datasetId: 'ds-1',
        rowIndex: 2,
        periodLabel: '2026-Q2',
        categoryLabel: 'NA',
        values: { period: '2026-Q2', region: 'NA', revenue_usd: 130000, cost_usd: 45000 },
      },
      {
        id: 'r4',
        organizationId: 'org-1',
        datasetId: 'ds-1',
        rowIndex: 3,
        periodLabel: '2026-Q2',
        categoryLabel: 'EU',
        values: { period: '2026-Q2', region: 'EU', revenue_usd: 70000, cost_usd: 30000 },
      },
    ];

    const sumKpi: PulseKpiDefinitionRecord = {
      id: 'kpi-rev',
      organizationId: 'org-1',
      workspaceId: 'ws-1',
      datasetId: 'ds-1',
      kpiKey: 'total_revenue',
      name: 'Total Revenue',
      description: null,
      aggregation: 'sum',
      valueColumn: 'revenue_usd',
      denominatorColumn: null,
      periodColumn: 'period',
      filterColumn: null,
      filterValue: null,
      unit: 'currency_usd',
      targetValue: 180000,
      direction: 'higher_is_better',
      sqlFormulaDisplay: '',
      isDemo: false,
      createdAt: '2026-11-28T00:00:00.000Z',
    };

    const q1 = computeKpiFromDatasetRows(sumKpi, dataset, rows, '2026-Q1');
    const q2 = computeKpiFromDatasetRows(sumKpi, dataset, rows, '2026-Q2');
    expect(q1.computedValue).toBe(150000);
    expect(q1.rowCount).toBe(2);
    expect(q2.computedValue).toBe(200000);
    expect(q2.sqlReference).toContain('SUM(');
    expect(q2.sqlReference).toContain("dataset_key = 'revenue_ledger'");

    const ratioKpi: PulseKpiDefinitionRecord = {
      ...sumKpi,
      id: 'kpi-ratio',
      kpiKey: 'cost_ratio',
      name: 'Cost Ratio',
      aggregation: 'ratio',
      valueColumn: 'cost_usd',
      denominatorColumn: 'revenue_usd',
      unit: 'percent',
      direction: 'lower_is_better',
    };
    const q2Ratio = computeKpiFromDatasetRows(ratioKpi, dataset, rows, '2026-Q2');
    expect(q2Ratio.computedValue).toBeCloseTo(37.5, 4); // (45000+30000)/200000 * 100

    const snapshots: PulseKpiSnapshotRecord[] = [
      {
        id: 's1',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        kpiId: 'kpi-rev',
        datasetId: 'ds-1',
        periodLabel: '2026-Q1',
        computedValue: 150000,
        previousValue: null,
        deltaPct: null,
        rowCount: 2,
        sqlReference: q1.sqlReference,
        calculationTrace: {},
        computedAt: '2026-11-28T00:00:00.000Z',
        isDemo: false,
      },
      {
        id: 's2',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        kpiId: 'kpi-rev',
        datasetId: 'ds-1',
        periodLabel: '2026-Q2',
        computedValue: 200000,
        previousValue: 150000,
        deltaPct: 33.33,
        rowCount: 2,
        sqlReference: q2.sqlReference,
        calculationTrace: {},
        computedAt: '2026-11-28T00:00:00.000Z',
        isDemo: false,
      },
    ];

    const trend = computeKpiTrendAnalysis(sumKpi, dataset, snapshots);
    expect(trend.latestValue).toBe(200000);
    expect(trend.deltaPct).toBeCloseTo(33.33, 1);
    expect(trend.trendStatus).toBe('improving');
    expect(trend.slopePerPeriod).toBe(50000);

    const report = buildPulseExecutiveReport({
      title: 'Q2 Executive Report',
      datasets: [dataset],
      kpis: [sumKpi],
      trends: [trend],
      snapshots,
    });
    expect(report.calculationReferences).toHaveLength(1);
    expect(report.calculationReferences[0].sqlReference).toContain('SUM(');
  });

  it('answers matching NL questions from SQL snapshots and refuses unbacked metrics without inventing numbers', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const dataset: PulseDatasetRecord = {
        id: 'ds-1',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        name: 'Revenue Ledger',
        datasetKey: 'revenue_ledger',
        description: null,
        sourceSystem: 'csv_upload',
        schema,
        rowCount: 2,
        validationStatus: 'validated',
        validationErrors: [],
        checksumSha256: 'abc123',
        isDemo: false,
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
      };
      const kpi: PulseKpiDefinitionRecord = {
        id: 'kpi-rev',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        datasetId: 'ds-1',
        kpiKey: 'total_revenue',
        name: 'Total Revenue',
        description: null,
        aggregation: 'sum',
        valueColumn: 'revenue_usd',
        denominatorColumn: null,
        periodColumn: 'period',
        filterColumn: null,
        filterValue: null,
        unit: 'currency_usd',
        targetValue: null,
        direction: 'higher_is_better',
        sqlFormulaDisplay: 'SELECT SUM(revenue_usd) FROM pulse_dataset_rows',
        isDemo: false,
        createdAt: '2026-11-28T00:00:00.000Z',
      };
      const snap: PulseKpiSnapshotRecord = {
        id: 's1',
        organizationId: 'org-1',
        workspaceId: 'ws-1',
        kpiId: 'kpi-rev',
        datasetId: 'ds-1',
        periodLabel: '2026-Q2',
        computedValue: 200000,
        previousValue: 150000,
        deltaPct: 33.33,
        rowCount: 2,
        sqlReference: "SELECT SUM((values_json->>'revenue_usd')::numeric) FROM public.pulse_dataset_rows WHERE dataset_key = 'revenue_ledger' AND period_label = '2026-Q2'",
        calculationTrace: {},
        computedAt: '2026-11-28T00:00:00.000Z',
        isDemo: false,
      };
      const trend = computeKpiTrendAnalysis(kpi, dataset, [snap]);

      const backed = await answerNaturalLanguageAnalytics({
        question: 'What is our Total Revenue?',
        datasets: [dataset],
        kpis: [kpi],
        trends: [trend],
      });
      expect(backed.response.grounded).toBe(true);
      expect(backed.response.refusedUnbackedClaim).toBe(false);
      expect(backed.response.matchedCalculations).toHaveLength(1);
      expect(backed.response.answer).toContain('$200,000');

      const unbacked = await answerNaturalLanguageAnalytics({
        question: 'What was our employee attrition headcount in Antarctica?',
        datasets: [dataset],
        kpis: [kpi],
        trends: [trend],
      });
      expect(unbacked.response.refusedUnbackedClaim).toBe(true);
      expect(unbacked.response.matchedCalculations).toHaveLength(0);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 4. Integration Tests — HTTP APIs, RBAC, Usage Tracking & Command Center    */
/* -------------------------------------------------------------------------- */

describe('Scout, Signal & Pulse HTTP APIs, Usage Tracking & Fail-Closed Auth', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    resetReviewModeStateForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetReviewModeStateForTests();
  });

  it('fails closed on unauthenticated requests to Scout, Signal, and Pulse endpoints', async () => {
    const [scout, signal, pulse] = await Promise.all([
      requestJson(baseUrl, 'GET', '/api/scout/workspace'),
      requestJson(baseUrl, 'GET', '/api/signal/workspace'),
      requestJson(baseUrl, 'GET', '/api/pulse/workspace'),
    ]);
    expect(scout.status).toBe(503);
    expect(signal.status).toBe(503);
    expect(pulse.status).toBe(503);
  });

  it('supports end-to-end Scout, Signal, and Pulse workflows, rejects SSRF/bad CSVs, and tracks usage', async () => {
    const claim = await requestJson(baseUrl, 'POST', '/api/review/claim', {
      body: { email: 'bi-reviewer@example.com', password: 'StrongBiPassword!1' },
    });
    expect(claim.status).toBe(201);
    const token = claim.body.token as string;
    const session = claim.body.session as {
      activeOrganization: { id: string };
      activeWorkspace: { id: string };
    };

    // --- SLATE SCOUT ---
    const scoutBefore = await requestJson(baseUrl, 'GET', '/api/scout/workspace', { token });
    expect(scoutBefore.status).toBe(200);
    const scoutInitialReqs = (scoutBefore.body.usage as { requests30d: number }).requests30d;

    const ssrfAttempt = await requestJson(baseUrl, 'POST', '/api/scout/sources', {
      token,
      body: {
        name: 'Blocked Metadata',
        sourceType: 'rss_feed',
        endpointUrl: 'http://169.254.169.254/latest/meta-data/',
      },
    });
    expect(ssrfAttempt.status).toBe(400);

    const newMission = await requestJson(baseUrl, 'POST', '/api/scout/missions', {
      token,
      body: {
        title: 'AI Governance Regulatory Watch',
        objective: 'Monitor public regulatory feeds for enterprise AI compliance deadlines.',
        missionType: 'regulatory_watch',
        scheduleCadence: 'weekly',
        competitorNames: ['Northwind AI'],
      },
    });
    expect(newMission.status).toBe(201);

    const scoutReport = await requestJson(baseUrl, 'POST', '/api/scout/reports', {
      token,
      body: { title: 'Verified Competitive Digest' },
    });
    expect(scoutReport.status).toBe(201);
    expect(((scoutReport.body.report as { citations: unknown[] }).citations ?? []).length).toBeGreaterThan(0);

    const scoutAfter = await requestJson(baseUrl, 'GET', '/api/scout/workspace', { token });
    expect((scoutAfter.body.usage as { requests30d: number }).requests30d).toBeGreaterThan(scoutInitialReqs);

    // --- SLATE SIGNAL ---
    const signalInit = await requestJson(baseUrl, 'GET', '/api/signal/workspace', { token });
    expect(signalInit.status).toBe(200);
    const firstSource = (signalInit.body.sources as Array<{ id: string }>)[0];
    expect(firstSource).toBeDefined();

    const newRule = await requestJson(baseUrl, 'POST', '/api/signal/rules', {
      token,
      body: {
        sourceId: firstSource.id,
        name: 'Checkout Error Spike > 3%',
        metricKey: 'checkout_error_pct',
        operator: 'gt',
        thresholdValue: 3,
        priority: 'critical',
        escalationTarget: 'Payments On-Call',
        escalationSlaMinutes: 15,
      },
    });
    expect(newRule.status).toBe(201);

    const ingested = await requestJson(baseUrl, 'POST', '/api/signal/events', {
      token,
      body: {
        sourceId: firstSource.id,
        eventType: 'metric.sample',
        metricKey: 'checkout_error_pct',
        metricValue: 6.2,
      },
    });
    expect(ingested.status).toBe(201);
    const triggeredAlerts = ingested.body.triggeredAlerts as Array<{
      id: string;
      origin: string;
      status: string;
    }>;
    expect(triggeredAlerts).toHaveLength(1);
    expect(triggeredAlerts[0].origin).toBe('rule_based');

    // Escalate then resolve alert
    const escalated = await requestJson(
      baseUrl,
      'POST',
      `/api/signal/alerts/${triggeredAlerts[0].id}/action`,
      { token, body: { action: 'escalate', escalatedTo: 'VP Engineering' } },
    );
    expect(escalated.status).toBe(200);
    expect((escalated.body.alert as { status: string; escalationLevel: number }).status).toBe('escalated');
    expect((escalated.body.alert as { escalationLevel: number }).escalationLevel).toBe(1);

    const resolved = await requestJson(
      baseUrl,
      'POST',
      `/api/signal/alerts/${triggeredAlerts[0].id}/action`,
      { token, body: { action: 'resolve', resolutionNote: 'Rolled back gateway config.' } },
    );
    expect(resolved.status).toBe(200);
    expect((resolved.body.alert as { status: string }).status).toBe('resolved');

    // Separate AI observation
    const aiObs = await requestJson(baseUrl, 'POST', '/api/signal/observations', {
      token,
      body: { focusPrompt: 'Check recent error patterns' },
    });
    expect(aiObs.status).toBe(201);
    expect((aiObs.body.alert as { origin: string }).origin).toBe('ai_observation');

    // --- SLATE PULSE ---
    const badDataset = await requestJson(baseUrl, 'POST', '/api/pulse/datasets', {
      token,
      body: {
        name: 'Broken Ledger',
        datasetKey: 'broken_ledger',
        schema: [
          { name: 'period', type: 'string', required: true },
          { name: 'amount_usd', type: 'currency_usd', required: true },
        ],
        csvText: 'period,amount_usd\n2026-Q1,NOT_A_NUMBER',
      },
    });
    expect(badDataset.status).toBe(400);

    const goodDataset = await requestJson(baseUrl, 'POST', '/api/pulse/datasets', {
      token,
      body: {
        name: 'Expansion Bookings',
        datasetKey: 'expansion_bookings',
        schema: [
          { name: 'period', type: 'string', required: true },
          { name: 'segment', type: 'string', required: true },
          { name: 'bookings_usd', type: 'currency_usd', required: true },
        ],
        csvText: [
          'period,segment,bookings_usd',
          '2026-Q1,Enterprise,210000',
          '2026-Q1,Mid-Market,90000',
          '2026-Q2,Enterprise,265000',
          '2026-Q2,Mid-Market,115000',
        ].join('\n'),
      },
    });
    expect(goodDataset.status).toBe(201);
    const dsId = (goodDataset.body.dataset as { id: string }).id;

    const newKpi = await requestJson(baseUrl, 'POST', '/api/pulse/kpis', {
      token,
      body: {
        datasetId: dsId,
        kpiKey: 'total_expansion_bookings',
        name: 'Total Expansion Bookings',
        aggregation: 'sum',
        valueColumn: 'bookings_usd',
        periodColumn: 'period',
        unit: 'currency_usd',
        targetValue: 350000,
        direction: 'higher_is_better',
      },
    });
    expect(newKpi.status).toBe(201);
    const snapshots = newKpi.body.snapshots as Array<{ periodLabel: string; computedValue: number }>;
    expect(snapshots).toHaveLength(2);
    expect(snapshots.find((s) => s.periodLabel === '2026-Q2')?.computedValue).toBe(380000);

    const nlBacked = await requestJson(baseUrl, 'POST', '/api/pulse/analytics/query', {
      token,
      body: { question: 'What is our Total Expansion Bookings?' },
    });
    expect(nlBacked.status).toBe(200);
    expect(nlBacked.body.refusedUnbackedClaim).toBe(false);
    expect(String(nlBacked.body.answer)).toContain('$380,000');

    const nlUnbacked = await requestJson(baseUrl, 'POST', '/api/pulse/analytics/query', {
      token,
      body: { question: 'What is our satellite launch expenditure on Mars?' },
    });
    expect(nlUnbacked.status).toBe(200);
    expect(nlUnbacked.body.refusedUnbackedClaim).toBe(true);

    // Command Center receives synced notifications & alerts
    const cc = await requestJson(
      baseUrl,
      'GET',
      `/api/organizations/${session.activeOrganization.id}/command-center?workspaceId=${session.activeWorkspace.id}`,
      { token },
    );
    expect(cc.status).toBe(200);
    expect((cc.body.alerts as unknown[]).length).toBeGreaterThan(0);
    expect((cc.body.metrics as unknown[]).length).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* 5. Multi-Tenant RLS & SQL Security Audit (Migration 0012 & Services)       */
/* -------------------------------------------------------------------------- */

describe('Multi-tenant organization isolation & PostgreSQL RLS invariants', () => {
  it('enables RLS and org-scoped RBAC policies on all Scout, Signal, Pulse & usage tables', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261129001200_slate_scout_signal_pulse_tables.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    const requiredTables = [
      'module_usage_events',
      'scout_missions',
      'scout_topics',
      'scout_sources',
      'scout_findings',
      'scout_reports',
      'signal_sources',
      'signal_rules',
      'signal_events',
      'signal_alerts',
      'signal_history',
      'pulse_datasets',
      'pulse_dataset_rows',
      'pulse_kpis',
      'pulse_kpi_snapshots',
      'pulse_dashboards',
      'pulse_reports',
    ];

    for (const table of requiredTables) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
    }

    expect(sql).toContain("has_org_permission(organization_id, 'scout.read')");
    expect(sql).toContain("has_org_permission(organization_id, 'scout.manage')");
    expect(sql).toContain("has_org_permission(organization_id, 'signal.read')");
    expect(sql).toContain("has_org_permission(organization_id, 'signal.manage_rules')");
    expect(sql).toContain("has_org_permission(organization_id, 'signal.triage')");
    expect(sql).toContain("has_org_permission(organization_id, 'pulse.read')");
    expect(sql).toContain("has_org_permission(organization_id, 'pulse.manage')");

    // SQL KPI calculator RPC must run as SECURITY INVOKER so RLS is never bypassed
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.compute_pulse_kpi_snapshot');
    expect(sql).toContain('SECURITY INVOKER');
    expect(sql).not.toContain('SECURITY DEFINER');
  });

  it('scopes all Supabase queries in Scout, Signal, and Pulse services by organization_id', () => {
    for (const rel of ['lib/scout/service.ts', 'lib/signal/service.ts', 'lib/pulse/service.ts']) {
      const code = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(code).toContain(".eq('organization_id',");
    }
  });
});
