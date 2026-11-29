/**
 * Slate Pulse Workspace — Validated Datasets, SQL-Backed KPI Definitions,
 * Historical KPI Snapshots, Interactive SVG Visualizations, Dashboard Builder,
 * Trend Analysis, Executive Reports & Grounded Natural-Language Analytics.
 *
 * Integrity invariants:
 * - Never invents financial or operational figures.
 * - Every metric displays its underlying source dataset, row count, and SQL calculation reference.
 * - NL analytics explicitly distinguishes SQL-verified responses from refused unbacked queries.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Database,
  FileText,
  LayoutGrid,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import type {
  PulseAggregation,
  PulseColumnSchema,
  PulseColumnType,
  PulseDashboardWidgetConfig,
  PulseDirection,
  PulseNlAnalyticsResponse,
  PulseTrendAnalysis,
  PulseUnit,
  PulseWorkspacePayload,
} from '../../../lib/pulse/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { DevDemoTag } from '../widgets/DashboardWidget';

type PulseTab = 'overview' | 'datasets' | 'builder' | 'reports';

function formatMetricValue(value: number, unit: PulseUnit): string {
  if (!Number.isFinite(value)) return '—';
  switch (unit) {
    case 'currency_usd':
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
      }).format(value);
    case 'percent':
      return `${value.toFixed(1)}%`;
    case 'days':
      return `${value.toFixed(1)}d`;
    case 'count':
      return Math.round(value).toLocaleString('en-US');
    default:
      return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
}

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

/* -------------------------------------------------------------------------- */
/* Accessible SVG Historical Trend Chart                                      */
/* -------------------------------------------------------------------------- */

function PulseTrendSvgChart({
  trend,
  targetValue,
}: {
  trend: PulseTrendAnalysis;
  targetValue: number | null;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const series = trend.series;

  if (series.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-xs text-zinc-500 dark:text-zinc-400">
        No historical snapshots available for this KPI.
      </div>
    );
  }

  const width = 620;
  const height = 210;
  const padLeft = 64;
  const padRight = 24;
  const padTop = 18;
  const padBottom = 32;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const allValues = series.map((s) => s.value);
  if (targetValue !== null) allValues.push(targetValue);
  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const span = rawMax - rawMin || Math.abs(rawMax) * 0.2 || 1;
  const yMin = Math.max(0, rawMin - span * 0.15);
  const yMax = rawMax + span * 0.15;
  const yRange = yMax - yMin || 1;

  const xAt = (idx: number) =>
    series.length === 1 ? padLeft + innerW / 2 : padLeft + (idx / (series.length - 1)) * innerW;
  const yAt = (val: number) => padTop + innerH - ((val - yMin) / yRange) * innerH;

  const linePath = series
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yAt(pt.value).toFixed(1)}`)
    .join(' ');
  const areaPath =
    series.length > 1
      ? `${linePath} L ${xAt(series.length - 1).toFixed(1)} ${(padTop + innerH).toFixed(1)} L ${xAt(0).toFixed(1)} ${(padTop + innerH).toFixed(1)} Z`
      : '';

  const yTicks = [0, 0.33, 0.66, 1].map((t) => yMin + t * yRange);
  const activePoint = hoveredIdx !== null ? series[hoveredIdx] : series[series.length - 1];

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-mono font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {activePoint.periodLabel}: {formatMetricValue(activePoint.value, trend.unit)}
          </span>
          <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
            ({activePoint.rowCount} validated rows)
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
          {trend.movingAverage3 !== null && (
            <span>3P Avg: {formatMetricValue(trend.movingAverage3, trend.unit)}</span>
          )}
          {trend.slopePerPeriod !== null && (
            <span>
              Slope: {trend.slopePerPeriod >= 0 ? '+' : ''}
              {formatMetricValue(trend.slopePerPeriod, trend.unit)}/period
            </span>
          )}
          {targetValue !== null && (
            <span>Target: {formatMetricValue(targetValue, trend.unit)}</span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-52 w-full overflow-visible"
        role="img"
        aria-label={`Historical trend chart for ${trend.kpiName}`}
      >
        {/* Y-axis gridlines */}
        {yTicks.map((tick, i) => {
          const y = yAt(tick);
          return (
            <g key={i}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                className="stroke-zinc-200 dark:stroke-zinc-800"
                strokeWidth="1"
              />
              <text
                x={padLeft - 8}
                y={y + 3.5}
                textAnchor="end"
                className="fill-zinc-500 dark:fill-zinc-400 font-mono text-[10px]"
              >
                {formatMetricValue(tick, trend.unit)}
              </text>
            </g>
          );
        })}

        {/* Target reference line */}
        {targetValue !== null && (
          <line
            x1={padLeft}
            y1={yAt(targetValue)}
            x2={width - padRight}
            y2={yAt(targetValue)}
            stroke="#86BC25"
            strokeWidth="1.25"
            strokeDasharray="4 4"
            opacity="0.7"
          />
        )}

        {/* Area fill */}
        {areaPath && <path d={areaPath} fill="#86BC25" opacity="0.1" />}

        {/* Trend line */}
        <path
          d={linePath}
          fill="none"
          stroke="#86BC25"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Interactive points + X-axis labels */}
        {series.map((pt, i) => {
          const cx = xAt(i);
          const cy = yAt(pt.value);
          const isActive = hoveredIdx === i || (hoveredIdx === null && i === series.length - 1);
          return (
            <g
              key={pt.periodLabel}
              onMouseEnter={() => setHoveredIdx(i)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="cursor-pointer"
            >
              <circle
                cx={cx}
                cy={cy}
                r={isActive ? 5 : 3.5}
                fill={isActive ? '#86BC25' : '#0C0E12'}
                stroke="#86BC25"
                strokeWidth="2"
              />
              <text
                x={cx}
                y={height - 8}
                textAnchor="middle"
                className="fill-zinc-500 dark:fill-zinc-400 font-mono text-[10px]"
              >
                {pt.periodLabel}
              </text>
            </g>
          );
        })}
      </svg>

      <p className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400" title={trend.sqlReference}>
        SQL: {trend.sqlReference}
      </p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main Slate Pulse Workspace                                                 */
/* -------------------------------------------------------------------------- */

export function SlatePulseWorkspace({
  organizationName,
  workspaceName,
  permissions,
  initialTab = 'overview',
  onWorkspaceMutated,
}: {
  organizationName: string;
  workspaceName: string;
  permissions: ReadonlyArray<string>;
  initialTab?: PulseTab;
  onWorkspaceMutated?: () => Promise<void>;
}) {
  const canManage = permissions.includes('pulse.manage') || permissions.includes('org.manage');

  const [tab, setTab] = useState<PulseTab>(initialTab);
  const [data, setData] = useState<PulseWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // NL Analytics state
  const [nlQuestion, setNlQuestion] = useState('');
  const [nlResult, setNlResult] = useState<PulseNlAnalyticsResponse | null>(null);
  const [queryingNl, setQueryingNl] = useState(false);

  // Trend chart selector
  const [selectedTrendKpiId, setSelectedTrendKpiId] = useState<string>('');
  const [recomputingKpiId, setRecomputingKpiId] = useState<string | null>(null);

  // Dataset creation (CSV) state
  const [dsName, setDsName] = useState('');
  const [dsKey, setDsKey] = useState('');
  const [dsSourceSystem, setDsSourceSystem] = useState('csv_upload');
  const [dsSchemaSpec, setDsSchemaSpec] = useState(
    'period:string:required, region:string:required, revenue_usd:currency_usd:required, operating_cost_usd:currency_usd:required',
  );
  const [dsCsvText, setDsCsvText] = useState(
    'period,region,revenue_usd,operating_cost_usd\n2026-Q1,North America,420000,195000\n2026-Q1,EMEA,285000,142000\n2026-Q2,North America,468000,204000\n2026-Q2,EMEA,312000,149000',
  );
  const [creatingDataset, setCreatingDataset] = useState(false);

  // KPI definition creation state
  const [kpiDatasetId, setKpiDatasetId] = useState('');
  const [kpiName, setKpiName] = useState('');
  const [kpiKey, setKpiKey] = useState('');
  const [kpiAgg, setKpiAgg] = useState<PulseAggregation>('sum');
  const [kpiValueCol, setKpiValueCol] = useState('');
  const [kpiDenomCol, setKpiDenomCol] = useState('');
  const [kpiPeriodCol, setKpiPeriodCol] = useState('period');
  const [kpiUnit, setKpiUnit] = useState<PulseUnit>('currency_usd');
  const [kpiTarget, setKpiTarget] = useState('');
  const [kpiDirection, setKpiDirection] = useState<PulseDirection>('higher_is_better');
  const [creatingKpi, setCreatingKpi] = useState(false);

  // Dashboard builder state
  const [builderDashboardId, setBuilderDashboardId] = useState<string | undefined>(undefined);
  const [builderName, setBuilderName] = useState('Executive Operations Board');
  const [builderWidgets, setBuilderWidgets] = useState<PulseDashboardWidgetConfig[]>([]);
  const [savingDashboard, setSavingDashboard] = useState(false);

  // Report generation state
  const [reportTitle, setReportTitle] = useState('');
  const [generatingReport, setGeneratingReport] = useState(false);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setError(null);
    try {
      const payload = await slateApi.getPulseWorkspace();
      setData(payload);
      if (payload.trends.length > 0 && !selectedTrendKpiId) {
        setSelectedTrendKpiId(payload.trends[0].kpiId);
      }
      if (payload.datasets.length > 0 && !kpiDatasetId) {
        const firstDs = payload.datasets[0];
        setKpiDatasetId(firstDs.id);
        const numCol = firstDs.schema.find((c) => c.type === 'currency_usd' || c.type === 'number');
        if (numCol) setKpiValueCol(numCol.name);
      }
      if (payload.dashboards.length > 0 && builderWidgets.length === 0) {
        const def = payload.dashboards.find((d) => d.isDefault) ?? payload.dashboards[0];
        setBuilderDashboardId(def.id);
        setBuilderName(def.name);
        setBuilderWidgets(def.layout);
      }
      if (payload.reports.length > 0 && !selectedReportId) {
        setSelectedReportId(payload.reports[0].id);
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate Pulse workspace.');
    } finally {
      setLoading(false);
    }
  }, [builderWidgets.length, kpiDatasetId, selectedReportId, selectedTrendKpiId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const activeTrend = useMemo(() => {
    if (!data || data.trends.length === 0) return null;
    return data.trends.find((t) => t.kpiId === selectedTrendKpiId) ?? data.trends[0];
  }, [data, selectedTrendKpiId]);

  const activeTrendKpi = useMemo(
    () => (data && activeTrend ? data.kpis.find((k) => k.id === activeTrend.kpiId) ?? null : null),
    [data, activeTrend],
  );

  const selectedDatasetForKpi = useMemo(
    () => data?.datasets.find((d) => d.id === kpiDatasetId) ?? null,
    [data, kpiDatasetId],
  );

  const activeReport = useMemo(() => {
    if (!data || data.reports.length === 0) return null;
    return data.reports.find((r) => r.id === selectedReportId) ?? data.reports[0];
  }, [data, selectedReportId]);

  const handleNlQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (nlQuestion.trim().length < 3) return;
    setError(null);
    setQueryingNl(true);
    try {
      const res = await slateApi.queryPulseAnalytics(nlQuestion.trim());
      setNlResult(res);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to run analytics query.');
    } finally {
      setQueryingNl(false);
    }
  };

  const handleCreateDataset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setError(null);
    setSuccess(null);
    setCreatingDataset(true);
    try {
      const schema: PulseColumnSchema[] = dsSchemaSpec
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => {
          const [name, rawType, req] = part.split(':').map((s) => s.trim());
          const validTypes: PulseColumnType[] = ['string', 'number', 'currency_usd', 'percent', 'date'];
          const type: PulseColumnType = validTypes.includes(rawType as PulseColumnType)
            ? (rawType as PulseColumnType)
            : 'string';
          return { name, type, required: req === 'required' };
        });

      const res = await slateApi.createPulseDataset({
        name: dsName.trim(),
        datasetKey: dsKey.trim().toLowerCase(),
        sourceSystem: dsSourceSystem.trim() || 'csv_upload',
        schema,
        csvText: dsCsvText,
      });
      setDsName('');
      setDsKey('');
      setKpiDatasetId(res.dataset.id);
      setSuccess(
        `Dataset "${res.dataset.name}" validated (${res.dataset.rowCount} rows, SHA-256 ${res.dataset.checksumSha256.slice(0, 10)}).`,
      );
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Dataset validation failed.');
    } finally {
      setCreatingDataset(false);
    }
  };

  const handleCreateKpi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || !kpiDatasetId) return;
    setError(null);
    setSuccess(null);
    setCreatingKpi(true);
    try {
      const res = await slateApi.createPulseKpi({
        datasetId: kpiDatasetId,
        kpiKey: kpiKey.trim().toLowerCase(),
        name: kpiName.trim(),
        aggregation: kpiAgg,
        valueColumn: kpiValueCol.trim(),
        denominatorColumn: kpiAgg === 'ratio' ? kpiDenomCol.trim() || null : null,
        periodColumn: kpiPeriodCol.trim() || null,
        unit: kpiUnit,
        targetValue: kpiTarget.trim() !== '' ? Number(kpiTarget) : null,
        direction: kpiDirection,
      });
      setKpiName('');
      setKpiKey('');
      setKpiTarget('');
      setSelectedTrendKpiId(res.kpi.id);
      setSuccess(
        `SQL-backed KPI "${res.kpi.name}" created with ${res.snapshots.length} historical snapshot(s).`,
      );
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create KPI.');
    } finally {
      setCreatingKpi(false);
    }
  };

  const handleRecomputeKpi = async (kpiId: string) => {
    if (!canManage) return;
    setError(null);
    setRecomputingKpiId(kpiId);
    try {
      const res = await slateApi.recomputePulseKpi(kpiId);
      setSuccess(`Recomputed ${res.snapshots.length} SQL-backed snapshot(s).`);
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to recompute KPI snapshots.');
    } finally {
      setRecomputingKpiId(null);
    }
  };

  const handleAddBuilderWidget = (widgetType: PulseDashboardWidgetConfig['widgetType']) => {
    const firstKpi = data?.kpis[0];
    const firstDs = data?.datasets[0];
    const next: PulseDashboardWidgetConfig = {
      id: `w_${Date.now().toString(36)}`,
      widgetType,
      title:
        widgetType === 'kpi_card'
          ? firstKpi?.name ?? 'KPI Metric Card'
          : widgetType === 'trend_line'
            ? `${firstKpi?.name ?? 'KPI'} Trend`
            : widgetType === 'category_bar'
              ? `${firstDs?.name ?? 'Dataset'} Breakdown`
              : 'SQL Snapshot Ledger',
      kpiId: firstKpi?.id ?? null,
      datasetId: firstDs?.id ?? null,
      span: widgetType === 'kpi_card' ? 1 : 2,
    };
    setBuilderWidgets((prev) => [...prev, next]);
  };

  const handleSaveDashboard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || builderWidgets.length === 0) return;
    setError(null);
    setSuccess(null);
    setSavingDashboard(true);
    try {
      const res = await slateApi.savePulseDashboard({
        dashboardId: builderDashboardId,
        name: builderName.trim(),
        layout: builderWidgets,
      });
      setBuilderDashboardId(res.dashboard.id);
      setSuccess(`Dashboard layout "${res.dashboard.name}" saved (${res.dashboard.layout.length} widgets).`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to save dashboard.');
    } finally {
      setSavingDashboard(false);
    }
  };

  const handleGenerateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setError(null);
    setSuccess(null);
    setGeneratingReport(true);
    try {
      const res = await slateApi.generatePulseReport({
        title: reportTitle.trim(),
        dashboardId: builderDashboardId ?? null,
      });
      setReportTitle('');
      setSelectedReportId(res.report.id);
      setSuccess(`SQL-verified executive report "${res.report.title}" generated.`);
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to generate executive report.');
    } finally {
      setGeneratingReport(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2.5 py-12 text-sm text-zinc-500 dark:text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Loading Slate Pulse analytics workspace...</span>
      </div>
    );
  }

  const hasDemo =
    data?.datasets.some((d) => d.isDemo) || data?.kpis.some((k) => k.isDemo) || false;
  const maxCategoryValue = Math.max(
    ...(data?.categoryBreakdowns.map((c) => Math.abs(c.value)) ?? [1]),
    1,
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              Slate Pulse
            </h1>
            {hasDemo && <DevDemoTag label="Includes review demo data" />}
          </div>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Validated datasets, SQL-backed KPI calculations, trend visualizations, and grounded natural-language analytics for{' '}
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
          message="Slate Pulse database tables are not yet applied in Supabase. Apply migration 20261129001200_slate_scout_signal_pulse_tables.sql to enable persistent SQL-backed KPI snapshots."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {success && <FeedbackBanner variant="success" message={success} />}

      {/* Natural-Language Analytics Bar */}
      <div className="rounded-lg border border-zinc-200 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-[#13161B]">
        <form onSubmit={handleNlQuery} className="flex flex-wrap items-center gap-2.5">
          <div className="relative min-w-[260px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={nlQuestion}
              onChange={(e) => setNlQuestion(e.target.value)}
              placeholder="Ask Slate Pulse about validated KPIs (e.g. 'What is our latest Monthly Revenue and Gross Margin trend?')"
              className="h-9 w-full rounded-md border border-zinc-300 bg-white pl-9 pr-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </div>
          <button
            type="submit"
            disabled={queryingNl || nlQuestion.trim().length < 3}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
          >
            {queryingNl ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Query SQL metrics</span>
          </button>
        </form>

        {nlResult && (
          <div className="rounded-md border border-zinc-200 bg-zinc-50 p-4 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-mono font-semibold uppercase">
                <ShieldCheck
                  className={`h-3.5 w-3.5 ${
                    nlResult.refusedUnbackedClaim
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-[#4B6E10] dark:text-[#86BC25]'
                  }`}
                  aria-hidden="true"
                />
                {nlResult.refusedUnbackedClaim
                  ? 'Unbacked Metric Refused (Zero Invented Figures)'
                  : `SQL-Verified Answer · ${nlResult.provider}`}
              </span>
              <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                {nlResult.matchedCalculations.length} calculation reference(s)
              </span>
            </div>

            <p className="text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
              {nlResult.answer}
            </p>

            {nlResult.matchedCalculations.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Source data &amp; SQL calculation references
                </p>
                <ul className="space-y-1">
                  {nlResult.matchedCalculations.map((ref) => (
                    <li
                      key={`${ref.kpiId}-${ref.periodLabel}`}
                      className="rounded border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-[#13161B]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-zinc-900 dark:text-zinc-100">
                          {ref.kpiName} ({ref.periodLabel}):{' '}
                          <span className="font-mono tabular-nums">{ref.formattedValue}</span>
                        </span>
                        <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                          Dataset: {ref.datasetName} · {ref.rowCount} rows
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-zinc-500 break-all dark:text-zinc-400">
                        {ref.sqlReference}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {nlResult.dataLimitations.length > 0 && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Note: {nlResult.dataLimitations.join(' ')}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="inline-flex flex-wrap rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {(
            [
              { id: 'overview', label: `Analytics & Trends (${data?.trends.length ?? 0})` },
              {
                id: 'datasets',
                label: `Datasets & KPIs (${data?.datasets.length ?? 0} / ${data?.kpis.length ?? 0})`,
              },
              { id: 'builder', label: `Dashboard Builder (${data?.dashboards.length ?? 0})` },
              { id: 'reports', label: `Reports (${data?.reports.length ?? 0})` },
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

        <p className="font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
          30d queries: {data?.usage.requests30d ?? 0} · {data?.snapshots.length ?? 0} SQL snapshots
        </p>
      </div>

      {/* TAB 1: OVERVIEW & VISUALIZATIONS */}
      {tab === 'overview' && (
        <div className="space-y-6">
          {/* KPI Cards */}
          {data && data.trends.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {data.trends.map((trend) => {
                const isSelected = activeTrend?.kpiId === trend.kpiId;
                const DeltaIcon =
                  trend.deltaPct === null
                    ? Minus
                    : trend.deltaPct >= 0
                      ? ArrowUpRight
                      : ArrowDownRight;
                const statusColor =
                  trend.trendStatus === 'improving'
                    ? 'text-[#4B6E10] dark:text-[#86BC25]'
                    : trend.trendStatus === 'declining'
                      ? 'text-red-700 dark:text-red-400'
                      : 'text-zinc-500 dark:text-zinc-400';

                return (
                  <button
                    key={trend.kpiId}
                    type="button"
                    onClick={() => setSelectedTrendKpiId(trend.kpiId)}
                    className={`rounded-lg border p-4 text-left transition-colors ${
                      isSelected
                        ? 'border-[#86BC25] bg-white dark:bg-[#13161B]'
                        : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-[#13161B] dark:hover:border-zinc-700'
                    }`}
                  >
                    <p className="truncate text-xs font-medium text-zinc-600 dark:text-zinc-400">
                      {trend.kpiName}
                    </p>
                    <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                      {trend.latestFormatted}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                      <span className={`inline-flex items-center gap-0.5 font-mono tabular-nums ${statusColor}`}>
                        <DeltaIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        {trend.deltaPct !== null
                          ? `${trend.deltaPct >= 0 ? '+' : ''}${trend.deltaPct.toFixed(1)}%`
                          : 'First period'}
                      </span>
                      <span className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {trend.trendStatus.replace('_', ' ')}
                      </span>
                    </div>
                    <p className="mt-1.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                      Source: {trend.datasetName}
                    </p>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-zinc-200 bg-white px-5 py-10 text-center dark:border-zinc-800 dark:bg-[#13161B]">
              <TrendingUp className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                No validated KPI snapshots yet
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Upload a validated CSV dataset and define a SQL-backed KPI in the Datasets &amp; KPIs tab.
              </p>
            </div>
          )}

          {/* Visualizations Row */}
          {activeTrend && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              {/* Historical Trend Chart */}
              <div className="lg:col-span-2 rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Historical KPI trend — {activeTrend.kpiName}
                    </h2>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Dataset: {activeTrend.datasetName} · Deterministic SQL aggregation across{' '}
                      <span className="font-mono tabular-nums">{activeTrend.series.length}</span> period(s)
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Select KPI for trend chart"
                      value={activeTrend.kpiId}
                      onChange={(e) => setSelectedTrendKpiId(e.target.value)}
                      className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                    >
                      {data?.trends.map((t) => (
                        <option key={t.kpiId} value={t.kpiId}>
                          {t.kpiName}
                        </option>
                      ))}
                    </select>
                    {canManage && (
                      <button
                        type="button"
                        disabled={recomputingKpiId === activeTrend.kpiId}
                        onClick={() => void handleRecomputeKpi(activeTrend.kpiId)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        {recomputingKpiId === activeTrend.kpiId ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>Recompute</span>
                      </button>
                    )}
                  </div>
                </div>

                <PulseTrendSvgChart
                  trend={activeTrend}
                  targetValue={activeTrendKpi?.targetValue ?? null}
                />
              </div>

              {/* Category Breakdown Bar Visualization */}
              <div className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]">
                <div>
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Category breakdown
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    SQL GROUP BY totals across validated rows
                  </p>
                </div>

                {!data || data.categoryBreakdowns.length === 0 ? (
                  <p className="py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    No category breakdown data available.
                  </p>
                ) : (
                  <ul className="space-y-3">
                    {data.categoryBreakdowns.slice(0, 6).map((item) => {
                      const pct = Math.max(4, Math.round((Math.abs(item.value) / maxCategoryValue) * 100));
                      return (
                        <li key={`${item.datasetId}-${item.category}`} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                              {item.category}
                            </span>
                            <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300 shrink-0">
                              {item.value.toLocaleString('en-US', { maximumFractionDigits: 1 })}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-sm bg-zinc-100 dark:bg-zinc-800">
                            <div
                              className="h-full bg-[#86BC25]"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <p className="truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                            {item.datasetName} · {item.rowCount} rows
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* SQL Snapshots Ledger */}
          {data && data.snapshots.length > 0 && (
            <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
              <div className="border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Historical KPI snapshots &amp; SQL calculation ledger
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">KPI</th>
                      <th className="px-4 py-2.5 font-medium">Period</th>
                      <th className="px-4 py-2.5 font-medium text-right">Value</th>
                      <th className="px-4 py-2.5 font-medium text-right">Delta</th>
                      <th className="px-4 py-2.5 font-medium text-right">Rows</th>
                      <th className="px-4 py-2.5 font-medium">SQL reference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {data.snapshots.slice(0, 14).map((snap) => {
                      const kpi = data.kpis.find((k) => k.id === snap.kpiId);
                      return (
                        <tr key={snap.id}>
                          <td className="px-4 py-2.5 font-medium text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                            {kpi?.name ?? snap.kpiId}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                            {snap.periodLabel}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-zinc-950 dark:text-zinc-50 whitespace-nowrap">
                            {formatMetricValue(snap.computedValue, kpi?.unit ?? 'number')}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                            {snap.deltaPct !== null
                              ? `${snap.deltaPct >= 0 ? '+' : ''}${snap.deltaPct.toFixed(1)}%`
                              : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                            {snap.rowCount}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-zinc-500 max-w-md truncate dark:text-zinc-400" title={snap.sqlReference}>
                            {snap.sqlReference}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: DATASETS & KPI DEFINITIONS */}
      {tab === 'datasets' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Validated Datasets List */}
            <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
              <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Validated datasets ({data?.datasets.length ?? 0})
                </h2>
                <Database className="h-4 w-4 text-zinc-400" aria-hidden="true" />
              </div>
              {!data || data.datasets.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                  No validated datasets yet.
                </div>
              ) : (
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.datasets.map((ds) => (
                    <li key={ds.id} className="px-5 py-4 space-y-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                              {ds.name}
                            </p>
                            {ds.isDemo && <DevDemoTag label="Demo" />}
                          </div>
                          <p className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                            key: {ds.datasetKey} · {ds.rowCount} rows · sha256:{ds.checksumSha256.slice(0, 12)}
                          </p>
                        </div>
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-[#4B6E10] dark:text-[#86BC25]">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          {ds.validationStatus}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-600 dark:text-zinc-400">
                        Schema: {ds.schema.map((c) => `${c.name} (${c.type})`).join(', ')}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* KPI Definitions List */}
            <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
              <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  SQL-backed KPI definitions ({data?.kpis.length ?? 0})
                </h2>
                <BarChart3 className="h-4 w-4 text-zinc-400" aria-hidden="true" />
              </div>
              {!data || data.kpis.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                  No KPI definitions created yet.
                </div>
              ) : (
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.kpis.map((kpi) => (
                    <li key={kpi.id} className="px-5 py-4 space-y-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                            {kpi.name}
                          </p>
                          <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                            {kpi.aggregation.toUpperCase()}({kpi.valueColumn}
                            {kpi.denominatorColumn ? ` / ${kpi.denominatorColumn}` : ''}) · unit:{' '}
                            {kpi.unit}
                            {kpi.targetValue !== null
                              ? ` · target: ${formatMetricValue(kpi.targetValue, kpi.unit)}`
                              : ''}
                          </p>
                        </div>
                        {canManage && (
                          <button
                            type="button"
                            disabled={recomputingKpiId === kpi.id}
                            onClick={() => void handleRecomputeKpi(kpi.id)}
                            className="inline-flex h-7 items-center gap-1 rounded border border-zinc-200 px-2 text-xs text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                          >
                            <RefreshCw className="h-3 w-3" aria-hidden="true" />
                            <span>Compute</span>
                          </button>
                        )}
                      </div>
                      <p className="font-mono text-[11px] text-zinc-500 break-all dark:text-zinc-400">
                        {kpi.sqlFormulaDisplay}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {canManage && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Upload Validated Dataset */}
              <form
                onSubmit={handleCreateDataset}
                className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3.5 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <div>
                  <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    Ingest &amp; validate CSV dataset
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Every row is strictly type-checked against the schema and hashed with SHA-256 before persistence.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="pulse-ds-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Dataset name
                    </label>
                    <input
                      id="pulse-ds-name"
                      type="text"
                      required
                      value={dsName}
                      onChange={(e) => setDsName(e.target.value)}
                      placeholder="Regional Revenue Ledger"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pulse-ds-key" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Dataset key
                    </label>
                    <input
                      id="pulse-ds-key"
                      type="text"
                      required
                      value={dsKey}
                      onChange={(e) => setDsKey(e.target.value)}
                      placeholder="regional_revenue_ledger"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="pulse-ds-schema" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Schema definition (name:type[:required])
                  </label>
                  <input
                    id="pulse-ds-schema"
                    type="text"
                    required
                    value={dsSchemaSpec}
                    onChange={(e) => setDsSchemaSpec(e.target.value)}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="pulse-ds-csv" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    CSV rows
                  </label>
                  <textarea
                    id="pulse-ds-csv"
                    rows={5}
                    required
                    value={dsCsvText}
                    onChange={(e) => setDsCsvText(e.target.value)}
                    className="w-full rounded-md border border-zinc-300 bg-white p-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                <div className="flex items-center justify-between gap-3">
                  <input
                    aria-label="Source system"
                    type="text"
                    value={dsSourceSystem}
                    onChange={(e) => setDsSourceSystem(e.target.value)}
                    className="h-9 w-40 rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
                  />
                  <button
                    type="submit"
                    disabled={creatingDataset}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {creatingDataset && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>Validate &amp; save dataset</span>
                  </button>
                </div>
              </form>

              {/* Define KPI */}
              <form
                onSubmit={handleCreateKpi}
                className="rounded-lg border border-zinc-200 bg-white p-5 space-y-3.5 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Define SQL-backed KPI
                </h2>

                <div className="space-y-1">
                  <label htmlFor="pulse-kpi-ds" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Validated dataset
                  </label>
                  <select
                    id="pulse-kpi-ds"
                    required
                    value={kpiDatasetId}
                    onChange={(e) => {
                      setKpiDatasetId(e.target.value);
                      const ds = data?.datasets.find((d) => d.id === e.target.value);
                      const numCol = ds?.schema.find((c) => c.type === 'currency_usd' || c.type === 'number');
                      if (numCol) setKpiValueCol(numCol.name);
                    }}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {data?.datasets.map((ds) => (
                      <option key={ds.id} value={ds.id}>
                        {ds.name} ({ds.rowCount} rows)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      KPI name
                    </label>
                    <input
                      id="pulse-kpi-name"
                      type="text"
                      required
                      value={kpiName}
                      onChange={(e) => setKpiName(e.target.value)}
                      placeholder="Quarterly Gross Revenue"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-key" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      KPI key
                    </label>
                    <input
                      id="pulse-kpi-key"
                      type="text"
                      required
                      value={kpiKey}
                      onChange={(e) => setKpiKey(e.target.value)}
                      placeholder="quarterly_gross_revenue"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-agg" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      SQL Aggregation
                    </label>
                    <select
                      id="pulse-kpi-agg"
                      value={kpiAgg}
                      onChange={(e) => setKpiAgg(e.target.value as PulseAggregation)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="sum">SUM</option>
                      <option value="avg">AVG</option>
                      <option value="min">MIN</option>
                      <option value="max">MAX</option>
                      <option value="count">COUNT</option>
                      <option value="ratio">RATIO (A/B)</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-col" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Value column
                    </label>
                    <select
                      id="pulse-kpi-col"
                      value={kpiValueCol}
                      onChange={(e) => setKpiValueCol(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      {(selectedDatasetForKpi?.schema ?? []).map((col) => (
                        <option key={col.name} value={col.name}>
                          {col.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-unit" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Unit
                    </label>
                    <select
                      id="pulse-kpi-unit"
                      value={kpiUnit}
                      onChange={(e) => setKpiUnit(e.target.value as PulseUnit)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="currency_usd">USD ($)</option>
                      <option value="percent">Percent (%)</option>
                      <option value="number">Number</option>
                      <option value="count">Count</option>
                      <option value="days">Days</option>
                    </select>
                  </div>
                </div>

                {kpiAgg === 'ratio' && (
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-denom" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Denominator column
                    </label>
                    <select
                      id="pulse-kpi-denom"
                      value={kpiDenomCol}
                      onChange={(e) => setKpiDenomCol(e.target.value)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="">Select column...</option>
                      {(selectedDatasetForKpi?.schema ?? []).map((col) => (
                        <option key={col.name} value={col.name}>
                          {col.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-period" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Period col
                    </label>
                    <input
                      id="pulse-kpi-period"
                      type="text"
                      value={kpiPeriodCol}
                      onChange={(e) => setKpiPeriodCol(e.target.value)}
                      placeholder="period"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-target" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Target value
                    </label>
                    <input
                      id="pulse-kpi-target"
                      type="number"
                      step="any"
                      value={kpiTarget}
                      onChange={(e) => setKpiTarget(e.target.value)}
                      placeholder="750000"
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="pulse-kpi-dir" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Direction
                    </label>
                    <select
                      id="pulse-kpi-dir"
                      value={kpiDirection}
                      onChange={(e) => setKpiDirection(e.target.value as PulseDirection)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="higher_is_better">Higher is better</option>
                      <option value="lower_is_better">Lower is better</option>
                    </select>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={creatingKpi || !kpiDatasetId}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                >
                  {creatingKpi && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  <span>Create KPI &amp; compute snapshots</span>
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DASHBOARD BUILDER */}
      {tab === 'builder' && (
        <form onSubmit={handleSaveDashboard} className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="min-w-[220px] flex-1 space-y-1">
              <label htmlFor="pulse-dash-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Dashboard title
              </label>
              <input
                id="pulse-dash-name"
                type="text"
                required
                disabled={!canManage}
                value={builderName}
                onChange={(e) => setBuilderName(e.target.value)}
                className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { type: 'kpi_card', label: '+ KPI card' },
                    { type: 'trend_line', label: '+ Trend chart' },
                    { type: 'category_bar', label: '+ Category bar' },
                    { type: 'snapshot_table', label: '+ SQL table' },
                  ] as const
                ).map((btn) => (
                  <button
                    key={btn.type}
                    type="button"
                    onClick={() => handleAddBuilderWidget(btn.type)}
                    className="inline-flex h-9 items-center rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    {btn.label}
                  </button>
                ))}
                <button
                  type="submit"
                  disabled={savingDashboard || builderWidgets.length === 0}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                >
                  {savingDashboard ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Save layout</span>
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {builderWidgets.map((widget, idx) => (
              <div
                key={widget.id}
                className={`rounded-lg border border-zinc-200 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-[#13161B] ${
                  widget.span === 2 ? 'md:col-span-2' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase text-zinc-500 dark:text-zinc-400">
                    {widget.widgetType.replace('_', ' ')} · {widget.span === 2 ? 'Full width' : 'Half width'}
                  </span>
                  {canManage && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setBuilderWidgets((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, span: w.span === 2 ? 1 : 2 } : w)),
                          )
                        }
                        className="rounded border border-zinc-200 px-2 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300"
                      >
                        Toggle width
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBuilderWidgets((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label={`Remove ${widget.title}`}
                        className="rounded p-1 text-zinc-400 hover:text-red-600 dark:hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    disabled={!canManage}
                    value={widget.title}
                    onChange={(e) =>
                      setBuilderWidgets((prev) =>
                        prev.map((w, i) => (i === idx ? { ...w, title: e.target.value } : w)),
                      )
                    }
                    className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                  {(widget.widgetType === 'kpi_card' || widget.widgetType === 'trend_line') && (
                    <select
                      disabled={!canManage}
                      value={widget.kpiId ?? ''}
                      onChange={(e) =>
                        setBuilderWidgets((prev) =>
                          prev.map((w, i) => (i === idx ? { ...w, kpiId: e.target.value || null } : w)),
                        )
                      }
                      className="h-8 rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="">Select KPI...</option>
                      {data?.kpis.map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            ))}
          </div>
        </form>
      )}

      {/* TAB 4: EXECUTIVE REPORTS */}
      {tab === 'reports' && (
        <div className="space-y-6">
          {canManage && (
            <form
              onSubmit={handleGenerateReport}
              className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[240px] flex-1 space-y-1">
                  <label htmlFor="pulse-rep-title" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Generate SQL-verified executive report
                  </label>
                  <input
                    id="pulse-rep-title"
                    type="text"
                    required
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    placeholder="Q3 Board Financial & Operational Metrics Report"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={generatingReport}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
                >
                  {generatingReport ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Generate report</span>
                </button>
              </div>
            </form>
          )}

          {!data || data.reports.length === 0 ? (
            <div className="rounded-lg border border-zinc-200 bg-white px-5 py-10 text-center dark:border-zinc-800 dark:bg-[#13161B]">
              <FileText className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                No executive reports generated yet
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Generate a report above to capture SQL-verified KPI values, period deltas, and full query references.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Saved reports ({data.reports.length})
                  </h2>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.reports.map((rep) => (
                    <li key={rep.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedReportId(rep.id)}
                        className={`w-full px-4 py-3 text-left transition-colors ${
                          activeReport?.id === rep.id
                            ? 'bg-zinc-100 dark:bg-zinc-800/70'
                            : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                        }`}
                      >
                        <p className="text-sm font-medium text-zinc-950 dark:text-zinc-100">
                          {rep.title}
                        </p>
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                          {rep.calculationReferences.length} SQL refs · {formatDateTime(rep.createdAt)}
                        </p>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              {activeReport && (
                <div className="lg:col-span-2 rounded-lg border border-zinc-200 bg-white p-6 space-y-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="border-b border-zinc-200 pb-4 dark:border-zinc-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                        {activeReport.title}
                      </h3>
                      {activeReport.isDemo && <DevDemoTag label="Demo" />}
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                      Generated {formatDateTime(activeReport.createdAt)} ·{' '}
                      {activeReport.calculationReferences.length} verified SQL calculation(s)
                    </p>
                  </div>

                  <p className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                    {activeReport.summary}
                  </p>

                  {activeReport.metricsSnapshot.length > 0 && (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {activeReport.metricsSnapshot.map((m) => (
                        <div
                          key={`${m.kpiName}-${m.periodLabel}`}
                          className="rounded-md border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/60"
                        >
                          <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">{m.kpiName}</p>
                          <p className="mt-1 font-mono text-lg font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                            {m.formattedValue}
                          </p>
                          <p className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                            {m.periodLabel}
                            {m.deltaPct !== null
                              ? ` · ${m.deltaPct >= 0 ? '+' : ''}${m.deltaPct.toFixed(1)}%`
                              : ''}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeReport.trendFindings.length > 0 && (
                    <div className="space-y-1.5">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Deterministic trend findings
                      </h4>
                      <ul className="space-y-1 text-sm text-zinc-700 dark:text-zinc-300">
                        {activeReport.trendFindings.map((f, idx) => (
                          <li key={idx}>· {f}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                      Audit calculation references
                    </h4>
                    <ul className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                      {activeReport.calculationReferences.map((ref, idx) => (
                        <li key={`${ref.kpiId}-${idx}`} className="px-3.5 py-2.5 text-xs space-y-0.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-medium text-zinc-900 dark:text-zinc-100">
                              {ref.kpiName} ({ref.periodLabel}) ={' '}
                              <span className="font-mono tabular-nums">{ref.formattedValue}</span>
                            </span>
                            <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                              {ref.datasetName} · {ref.rowCount} rows
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-zinc-500 break-all dark:text-zinc-400">
                            {ref.sqlReference}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
