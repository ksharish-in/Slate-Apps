/**
 * Domain types for Slate Pulse — Validated Datasets, SQL-Backed KPIs, Dashboards & Grounded NL Analytics.
 */

import type { ModuleUsageSummary } from '../scout/types';

export type PulseColumnType = 'string' | 'number' | 'currency_usd' | 'percent' | 'date';

export interface PulseColumnSchema {
  name: string;
  type: PulseColumnType;
  required?: boolean;
}

export type PulseAggregation = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'ratio';

export type PulseUnit = 'currency_usd' | 'percent' | 'number' | 'count' | 'days';

export type PulseDirection = 'higher_is_better' | 'lower_is_better';

export interface PulseDatasetRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  datasetKey: string;
  description: string | null;
  sourceSystem: string;
  schema: PulseColumnSchema[];
  rowCount: number;
  validationStatus: 'validated' | 'invalid' | 'pending';
  validationErrors: string[];
  checksumSha256: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PulseDatasetRowRecord {
  id: string;
  organizationId: string;
  datasetId: string;
  rowIndex: number;
  periodLabel: string | null;
  categoryLabel: string | null;
  values: Record<string, string | number | null>;
}

export interface PulseKpiDefinitionRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  datasetId: string;
  kpiKey: string;
  name: string;
  description: string | null;
  aggregation: PulseAggregation;
  valueColumn: string;
  denominatorColumn: string | null;
  periodColumn: string | null;
  filterColumn: string | null;
  filterValue: string | null;
  unit: PulseUnit;
  targetValue: number | null;
  direction: PulseDirection;
  sqlFormulaDisplay: string;
  isDemo: boolean;
  createdAt: string;
}

export interface PulseKpiSnapshotRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  kpiId: string;
  datasetId: string;
  periodLabel: string;
  computedValue: number;
  previousValue: number | null;
  deltaPct: number | null;
  rowCount: number;
  sqlReference: string;
  calculationTrace: Record<string, unknown>;
  computedAt: string;
  isDemo: boolean;
}

export interface PulseTrendAnalysis {
  kpiId: string;
  kpiName: string;
  datasetName: string;
  unit: PulseUnit;
  direction: PulseDirection;
  latestValue: number;
  latestFormatted: string;
  previousValue: number | null;
  deltaPct: number | null;
  movingAverage3: number | null;
  slopePerPeriod: number | null;
  trendStatus: 'improving' | 'declining' | 'stable' | 'insufficient_history';
  targetGapPct: number | null;
  sqlReference: string;
  series: Array<{
    periodLabel: string;
    value: number;
    rowCount: number;
  }>;
}

export interface PulseDashboardWidgetConfig {
  id: string;
  widgetType: 'kpi_card' | 'trend_line' | 'category_bar' | 'snapshot_table';
  title: string;
  kpiId?: string | null;
  datasetId?: string | null;
  groupByColumn?: string | null;
  valueColumn?: string | null;
  span: 1 | 2;
}

export interface PulseDashboardRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string | null;
  layout: PulseDashboardWidgetConfig[];
  isDefault: boolean;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PulseCalculationReference {
  kpiId: string;
  kpiName: string;
  datasetId: string;
  datasetName: string;
  periodLabel: string;
  computedValue: number;
  formattedValue: string;
  rowCount: number;
  sqlReference: string;
}

export interface PulseReportRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  dashboardId: string | null;
  title: string;
  summary: string;
  metricsSnapshot: Array<{
    kpiName: string;
    periodLabel: string;
    formattedValue: string;
    deltaPct: number | null;
  }>;
  trendFindings: string[];
  calculationReferences: PulseCalculationReference[];
  isDemo: boolean;
  createdAt: string;
}

export interface PulseNlAnalyticsResponse {
  question: string;
  answer: string;
  grounded: boolean;
  refusedUnbackedClaim: boolean;
  provider: 'deterministic_sql' | 'gemini_narrated_sql';
  matchedCalculations: PulseCalculationReference[];
  dataLimitations: string[];
}

export interface PulseCategoryBreakdownItem {
  datasetId: string;
  datasetName: string;
  category: string;
  value: number;
  rowCount: number;
  sqlReference: string;
}

export interface PulseWorkspacePayload {
  migrationPending: boolean;
  datasets: PulseDatasetRecord[];
  kpis: PulseKpiDefinitionRecord[];
  snapshots: PulseKpiSnapshotRecord[];
  trends: PulseTrendAnalysis[];
  dashboards: PulseDashboardRecord[];
  reports: PulseReportRecord[];
  categoryBreakdowns: PulseCategoryBreakdownItem[];
  usage: ModuleUsageSummary;
}
