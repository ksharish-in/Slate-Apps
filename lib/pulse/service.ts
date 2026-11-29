/**
 * Server-Only Slate Pulse Service (Validated Datasets, SQL-Backed KPIs, Dashboards & Grounded Analytics).
 *
 * Security & Correctness Invariants:
 * - Every dataset row is strictly validated against its column schema before persistence.
 * - KPI snapshots are calculated via PostgreSQL `compute_pulse_kpi_snapshot()` RPC (with deterministic
 *   SQL-equivalent fallback over RLS-scoped validated rows) — NEVER invented by AI.
 * - Syncs latest verified KPI metrics into Command Center (`business_metrics`) and executive summaries
 *   into `command_briefings`.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createWorkspaceNotification,
  isMigrationPendingError,
  loadModuleUsageSummary,
  recordModuleUsage,
} from '../bi/usage';
import type { Database } from '../supabase/types';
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
} from './calculator';
import type {
  PulseAggregation,
  PulseCalculationReference,
  PulseCategoryBreakdownItem,
  PulseColumnSchema,
  PulseDashboardRecord,
  PulseDashboardWidgetConfig,
  PulseDatasetRecord,
  PulseDatasetRowRecord,
  PulseDirection,
  PulseKpiDefinitionRecord,
  PulseKpiSnapshotRecord,
  PulseNlAnalyticsResponse,
  PulseReportRecord,
  PulseUnit,
  PulseWorkspacePayload,
} from './types';

function mapDataset(row: Record<string, unknown>): PulseDatasetRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    datasetKey: String(row.dataset_key),
    description: row.description ? String(row.description) : null,
    sourceSystem: String(row.source_system ?? 'manual_csv'),
    schema: Array.isArray(row.schema_json) ? (row.schema_json as PulseColumnSchema[]) : [],
    rowCount: Number(row.row_count ?? 0),
    validationStatus: row.validation_status as 'validated' | 'invalid' | 'pending',
    validationErrors: Array.isArray(row.validation_errors_json)
      ? (row.validation_errors_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    checksumSha256: String(row.checksum_sha256 ?? ''),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapDatasetRow(row: Record<string, unknown>): PulseDatasetRowRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    datasetId: String(row.dataset_id),
    rowIndex: Number(row.row_index ?? 0),
    periodLabel: row.period_label ? String(row.period_label) : null,
    categoryLabel: row.category_label ? String(row.category_label) : null,
    values: (row.values_json as Record<string, string | number | null>) ?? {},
  };
}

function mapKpi(row: Record<string, unknown>): PulseKpiDefinitionRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    datasetId: String(row.dataset_id),
    kpiKey: String(row.kpi_key),
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    aggregation: row.aggregation as PulseAggregation,
    valueColumn: String(row.value_column),
    denominatorColumn: row.denominator_column ? String(row.denominator_column) : null,
    periodColumn: row.period_column ? String(row.period_column) : null,
    filterColumn: row.filter_column ? String(row.filter_column) : null,
    filterValue: row.filter_value ? String(row.filter_value) : null,
    unit: row.unit as PulseUnit,
    targetValue: row.target_value !== null && row.target_value !== undefined ? Number(row.target_value) : null,
    direction: row.direction as PulseDirection,
    sqlFormulaDisplay: String(row.sql_formula_display ?? ''),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

function mapSnapshot(row: Record<string, unknown>): PulseKpiSnapshotRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    kpiId: String(row.kpi_id),
    datasetId: String(row.dataset_id),
    periodLabel: String(row.period_label),
    computedValue: Number(row.computed_value ?? 0),
    previousValue: row.previous_value !== null && row.previous_value !== undefined ? Number(row.previous_value) : null,
    deltaPct: row.delta_pct !== null && row.delta_pct !== undefined ? Number(row.delta_pct) : null,
    rowCount: Number(row.row_count ?? 0),
    sqlReference: String(row.sql_reference ?? ''),
    calculationTrace: (row.calculation_trace_json as Record<string, unknown>) ?? {},
    computedAt: String(row.computed_at),
    isDemo: Boolean(row.is_demo),
  };
}

function mapDashboard(row: Record<string, unknown>): PulseDashboardRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    layout: Array.isArray(row.layout_json) ? (row.layout_json as PulseDashboardWidgetConfig[]) : [],
    isDefault: Boolean(row.is_default),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapReport(row: Record<string, unknown>): PulseReportRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    dashboardId: row.dashboard_id ? String(row.dashboard_id) : null,
    title: String(row.title),
    summary: String(row.summary),
    metricsSnapshot: Array.isArray(row.metrics_snapshot_json)
      ? (row.metrics_snapshot_json as PulseReportRecord['metricsSnapshot'])
      : [],
    trendFindings: Array.isArray(row.trend_findings_json)
      ? (row.trend_findings_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    calculationReferences: Array.isArray(row.calculation_references_json)
      ? (row.calculation_references_json as PulseCalculationReference[])
      : [],
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

export async function loadPulseWorkspace(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  workspaceId: string,
): Promise<PulseWorkspacePayload> {
  const db = supabase as unknown as SupabaseClient;
  const [datasetsRes, kpisRes, snapshotsRes, dashboardsRes, reportsRes, rowsRes, usage] =
    await Promise.all([
      db
        .from('pulse_datasets')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('workspace_id', workspaceId)
        .order('updated_at', { ascending: false })
        .limit(40),
      db
        .from('pulse_kpis')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: false })
        .limit(60),
      db
        .from('pulse_kpi_snapshots')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('workspace_id', workspaceId)
        .order('computed_at', { ascending: false })
        .limit(240),
      db
        .from('pulse_dashboards')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('workspace_id', workspaceId)
        .order('updated_at', { ascending: false })
        .limit(20),
      db
        .from('pulse_reports')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('workspace_id', workspaceId)
        .order('created_at', { ascending: false })
        .limit(25),
      db
        .from('pulse_dataset_rows')
        .select('*')
        .eq('organization_id', organizationId)
        .order('row_index', { ascending: true })
        .limit(500),
      loadModuleUsageSummary(supabase, organizationId, 'pulse'),
    ]);

  if (datasetsRes.error && isMigrationPendingError(datasetsRes.error)) {
    return {
      migrationPending: true,
      datasets: [],
      kpis: [],
      snapshots: [],
      trends: [],
      dashboards: [],
      reports: [],
      categoryBreakdowns: [],
      usage,
    };
  }

  const datasets = ((datasetsRes.data ?? []) as Record<string, unknown>[]).map(mapDataset);
  const kpis = ((kpisRes.data ?? []) as Record<string, unknown>[]).map(mapKpi);
  const snapshots = ((snapshotsRes.data ?? []) as Record<string, unknown>[]).map(mapSnapshot);
  const dashboards = ((dashboardsRes.data ?? []) as Record<string, unknown>[]).map(mapDashboard);
  const reports = ((reportsRes.data ?? []) as Record<string, unknown>[]).map(mapReport);
  const rows = ((rowsRes.data ?? []) as Record<string, unknown>[]).map(mapDatasetRow);

  const datasetMap = new Map(datasets.map((d) => [d.id, d]));
  const trends = kpis
    .map((kpi) => {
      const ds = datasetMap.get(kpi.datasetId);
      if (!ds) return null;
      const kpiSnapshots = snapshots.filter((s) => s.kpiId === kpi.id);
      return computeKpiTrendAnalysis(kpi, ds, kpiSnapshots);
    })
    .filter((t): t is NonNullable<typeof t> => t !== null);

  const categoryBreakdowns: PulseCategoryBreakdownItem[] = [];
  for (const ds of datasets.slice(0, 3)) {
    const numericCol = ds.schema.find(
      (c) => c.type === 'currency_usd' || c.type === 'number',
    );
    if (!numericCol) continue;
    const dsRows = rows.filter((r) => r.datasetId === ds.id);
    if (dsRows.length === 0) continue;
    categoryBreakdowns.push(...computeCategoryBreakdown(ds, dsRows, numericCol.name).slice(0, 8));
  }

  return {
    migrationPending: false,
    datasets,
    kpis,
    snapshots,
    trends,
    dashboards,
    reports,
    categoryBreakdowns,
    usage,
  };
}

export async function createValidatedPulseDataset(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  name: string;
  datasetKey: string;
  description?: string | null;
  sourceSystem?: string;
  schema: PulseColumnSchema[];
  rows?: Array<Record<string, unknown>>;
  csvText?: string;
}): Promise<PulseDatasetRecord> {
  const rawRows = params.csvText ? parseCsvTextToRows(params.csvText) : (params.rows ?? []);
  const validation = validateDatasetRows(params.schema, rawRows);

  if (!validation.valid) {
    throw new Error(`Dataset validation failed: ${validation.errors.slice(0, 4).join(' ')}`);
  }

  const db = params.supabase as unknown as SupabaseClient;
  const { data: dsRow, error: dsErr } = await db
    .from('pulse_datasets')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      name: params.name,
      dataset_key: params.datasetKey.toLowerCase(),
      description: params.description ?? null,
      source_system: params.sourceSystem ?? (params.csvText ? 'csv_upload' : 'validated_api'),
      schema_json: params.schema,
      row_count: validation.normalizedRows.length,
      validation_status: 'validated',
      validation_errors_json: [],
      checksum_sha256: validation.checksumSha256,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (dsErr || !dsRow) {
    throw new Error(dsErr?.message ?? 'Unable to create dataset.');
  }

  const dataset = mapDataset(dsRow as Record<string, unknown>);
  const rowPayload = validation.normalizedRows.map((r) => ({
    organization_id: params.organizationId,
    dataset_id: dataset.id,
    row_index: r.rowIndex,
    period_label: r.periodLabel,
    category_label: r.categoryLabel,
    values_json: r.values,
  }));

  const { error: rowsErr } = await db.from('pulse_dataset_rows').insert(rowPayload);
  if (rowsErr) {
    throw new Error(rowsErr.message);
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'pulse',
    operation: 'ingest_dataset',
    units: validation.normalizedRows.length,
  });

  return dataset;
}

export async function createPulseKpiAndComputeSnapshots(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  datasetId: string;
  kpiKey: string;
  name: string;
  description?: string | null;
  aggregation: PulseAggregation;
  valueColumn: string;
  denominatorColumn?: string | null;
  periodColumn?: string | null;
  filterColumn?: string | null;
  filterValue?: string | null;
  unit: PulseUnit;
  targetValue?: number | null;
  direction?: PulseDirection;
}): Promise<{
  kpi: PulseKpiDefinitionRecord;
  snapshots: PulseKpiSnapshotRecord[];
}> {
  const db = params.supabase as unknown as SupabaseClient;

  const { data: dsRow, error: dsErr } = await db
    .from('pulse_datasets')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('id', params.datasetId)
    .single();

  if (dsErr || !dsRow) {
    throw new Error('Validated dataset not found in active organization.');
  }
  const dataset = mapDataset(dsRow as Record<string, unknown>);

  // Verify referenced columns exist in dataset schema
  const colNames = new Set(dataset.schema.map((c) => c.name));
  if (!colNames.has(params.valueColumn)) {
    throw new Error(`Value column "${params.valueColumn}" does not exist in dataset "${dataset.name}".`);
  }
  if (params.aggregation === 'ratio' && (!params.denominatorColumn || !colNames.has(params.denominatorColumn))) {
    throw new Error('Ratio KPI requires a valid denominator column from the dataset schema.');
  }

  const sqlFormula = buildSqlFormulaReference(
    {
      aggregation: params.aggregation,
      valueColumn: params.valueColumn,
      denominatorColumn: params.denominatorColumn ?? null,
      filterColumn: params.filterColumn ?? null,
      filterValue: params.filterValue ?? null,
      unit: params.unit,
    },
    dataset.datasetKey,
    null,
  );

  const { data: kpiRow, error: kpiErr } = await db
    .from('pulse_kpis')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      dataset_id: dataset.id,
      kpi_key: params.kpiKey.toLowerCase(),
      name: params.name,
      description: params.description ?? null,
      aggregation: params.aggregation,
      value_column: params.valueColumn,
      denominator_column: params.denominatorColumn ?? null,
      period_column: params.periodColumn ?? null,
      filter_column: params.filterColumn ?? null,
      filter_value: params.filterValue ?? null,
      unit: params.unit,
      target_value: params.targetValue ?? null,
      direction: params.direction ?? 'higher_is_better',
      sql_formula_display: sqlFormula,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (kpiErr || !kpiRow) {
    throw new Error(kpiErr?.message ?? 'Unable to create KPI definition.');
  }

  const kpi = mapKpi(kpiRow as Record<string, unknown>);
  const snapshots = await recomputePulseKpiSnapshots({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    kpiId: kpi.id,
  });

  return { kpi, snapshots };
}

export async function recomputePulseKpiSnapshots(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  kpiId: string;
}): Promise<PulseKpiSnapshotRecord[]> {
  const db = params.supabase as unknown as SupabaseClient;

  const { data: kpiRow, error: kErr } = await db
    .from('pulse_kpis')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('id', params.kpiId)
    .single();
  if (kErr || !kpiRow) {
    throw new Error('KPI definition not found in active organization.');
  }
  const kpi = mapKpi(kpiRow as Record<string, unknown>);

  const [dsRes, rowsRes] = await Promise.all([
    db
      .from('pulse_datasets')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('id', kpi.datasetId)
      .single(),
    db
      .from('pulse_dataset_rows')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('dataset_id', kpi.datasetId)
      .order('row_index', { ascending: true }),
  ]);

  if (dsRes.error || !dsRes.data) {
    throw new Error('Source dataset not found.');
  }
  const dataset = mapDataset(dsRes.data as Record<string, unknown>);
  const rows = ((rowsRes.data ?? []) as Record<string, unknown>[]).map(mapDatasetRow);

  const distinctPeriods = Array.from(
    new Set(rows.map((r) => r.periodLabel).filter((p): p is string => Boolean(p))),
  ).sort();
  const periodsToCompute = distinctPeriods.length > 0 ? distinctPeriods : ['ALL'];

  // Replace existing snapshots for this KPI cleanly
  await db
    .from('pulse_kpi_snapshots')
    .delete()
    .eq('organization_id', params.organizationId)
    .eq('kpi_id', kpi.id);

  const created: PulseKpiSnapshotRecord[] = [];
  let prevValue: number | null = null;

  for (const period of periodsToCompute) {
    // Primary: call PostgreSQL SECURITY INVOKER RPC `compute_pulse_kpi_snapshot`
    let computedValue = 0;
    let rowCount = 0;
    let sqlReference = '';
    let trace: Record<string, unknown> = {};

    const rpcRes = await db.rpc('compute_pulse_kpi_snapshot', {
      p_organization_id: params.organizationId,
      p_kpi_id: kpi.id,
      p_period_label: period === 'ALL' ? null : period,
    });

    if (!rpcRes.error && Array.isArray(rpcRes.data) && rpcRes.data[0]) {
      const first = rpcRes.data[0] as {
        computed_value: number;
        row_count: number;
        sql_reference: string;
      };
      computedValue = Number(first.computed_value);
      rowCount = Number(first.row_count);
      sqlReference = String(first.sql_reference);
      trace = {
        engine: 'postgresql_rpc',
        datasetId: dataset.id,
        datasetKey: dataset.datasetKey,
        checksumSha256: dataset.checksumSha256,
        periodLabel: period,
      };
    } else {
      // Deterministic SQL-equivalent computation over RLS-fetched validated rows
      const det = computeKpiFromDatasetRows(kpi, dataset, rows, period);
      computedValue = det.computedValue;
      rowCount = det.rowCount;
      sqlReference = det.sqlReference;
      trace = { ...det.trace, engine: 'deterministic_sql_fallback' };
    }

    const deltaPct =
      prevValue !== null && prevValue !== 0
        ? Number((((computedValue - prevValue) / Math.abs(prevValue)) * 100).toFixed(2))
        : null;

    const { data: snapRow } = await db
      .from('pulse_kpi_snapshots')
      .insert({
        organization_id: params.organizationId,
        workspace_id: params.workspaceId,
        kpi_id: kpi.id,
        dataset_id: dataset.id,
        period_label: period,
        computed_value: computedValue,
        previous_value: prevValue,
        delta_pct: deltaPct,
        row_count: rowCount,
        sql_reference: sqlReference,
        calculation_trace_json: trace,
        is_demo: false,
      })
      .select('*')
      .single();

    if (snapRow) {
      created.push(mapSnapshot(snapRow as Record<string, unknown>));
    }
    prevValue = computedValue;
  }

  // Mirror latest snapshot into Command Center `business_metrics`
  const latest = created[created.length - 1];
  if (latest) {
    const deltaLabel =
      latest.deltaPct !== null
        ? `${latest.deltaPct > 0 ? '+' : ''}${latest.deltaPct}%`
        : 'Baseline';
    const trend: 'up' | 'down' | 'flat' =
      latest.deltaPct === null || Math.abs(latest.deltaPct) < 0.5
        ? 'flat'
        : latest.deltaPct > 0
          ? 'up'
          : 'down';

    await db.from('business_metrics').insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      metric_key: kpi.kpiKey,
      label: kpi.name,
      value_display: formatPulseValue(latest.computedValue, kpi.unit),
      delta_label: deltaLabel,
      trend,
      period_label: latest.periodLabel,
      is_demo: false,
    });
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'pulse',
    operation: 'compute_kpi_snapshots',
    units: created.length,
  });

  return created;
}

export async function savePulseDashboard(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  dashboardId?: string;
  name: string;
  description?: string | null;
  layout: PulseDashboardWidgetConfig[];
}): Promise<PulseDashboardRecord> {
  const db = params.supabase as unknown as SupabaseClient;

  if (params.dashboardId) {
    const { data, error } = await db
      .from('pulse_dashboards')
      .update({
        name: params.name,
        description: params.description ?? null,
        layout_json: params.layout,
      })
      .eq('organization_id', params.organizationId)
      .eq('id', params.dashboardId)
      .select('*')
      .single();

    if (error || !data) throw new Error(error?.message ?? 'Unable to update dashboard.');
    return mapDashboard(data as Record<string, unknown>);
  }

  const { data, error } = await db
    .from('pulse_dashboards')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      name: params.name,
      description: params.description ?? null,
      layout_json: params.layout,
      is_default: false,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !data) throw new Error(error?.message ?? 'Unable to create dashboard.');
  return mapDashboard(data as Record<string, unknown>);
}

export async function generatePulseReport(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  title: string;
  dashboardId?: string | null;
}): Promise<PulseReportRecord> {
  const workspace = await loadPulseWorkspace(
    params.supabase,
    params.organizationId,
    params.workspaceId,
  );
  const built = buildPulseExecutiveReport({
    title: params.title,
    datasets: workspace.datasets,
    kpis: workspace.kpis,
    trends: workspace.trends,
    snapshots: workspace.snapshots,
  });

  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('pulse_reports')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      dashboard_id: params.dashboardId ?? null,
      title: params.title,
      summary: built.summary,
      metrics_snapshot_json: built.metricsSnapshot,
      trend_findings_json: built.trendFindings,
      calculation_references_json: built.calculationReferences,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !data) throw new Error(error?.message ?? 'Unable to save executive report.');

  // Mirror into Command Center `command_briefings` & notifications
  await db.from('command_briefings').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    briefing_date: new Date().toISOString().slice(0, 10),
    headline: params.title,
    summary: built.summary,
    highlights: built.trendFindings.slice(0, 4),
    is_demo: false,
  });

  await createWorkspaceNotification({
    supabase: params.supabase,
    organizationId: params.organizationId,
    userId: params.userId,
    title: `Slate Pulse Report Published: ${params.title}`,
    body: built.summary,
    severity: 'info',
    linkPath: '/command-center/pulse',
  });

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'pulse',
    operation: 'generate_report',
    units: built.calculationReferences.length,
  });

  return mapReport(data as Record<string, unknown>);
}

export async function runPulseNaturalLanguageQuery(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  question: string;
}): Promise<PulseNlAnalyticsResponse> {
  const startedAt = Date.now();
  const workspace = await loadPulseWorkspace(
    params.supabase,
    params.organizationId,
    params.workspaceId,
  );

  const result = await answerNaturalLanguageAnalytics({
    question: params.question,
    datasets: workspace.datasets,
    kpis: workspace.kpis,
    trends: workspace.trends,
  });

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'pulse',
    operation: 'nl_analytics_query',
    provider: result.response.provider,
    units: Math.max(1, result.response.matchedCalculations.length),
    tokensUsed: result.tokensUsed,
    estimatedCostUsd: result.estimatedCostUsd,
    durationMs: Date.now() - startedAt,
  });

  return result.response;
}
