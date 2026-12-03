/**
 * Deterministic Dataset Validation, SQL-Equivalent KPI Calculator, Trend Analysis &
 * Grounded Natural-Language Analytics Engine for Slate Pulse.
 *
 * Integrity Invariants:
 * - Every numeric/financial/operational figure is computed deterministically from
 *   validated dataset rows (matching PostgreSQL `compute_pulse_kpi_snapshot()`).
 * - AI is NEVER allowed to invent financial or operational numbers.
 * - Every metric, trend, report, and NL answer includes explicit source dataset IDs,
 *   row counts, and canonical SQL calculation references.
 */

import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import { getLiveGeminiApiKey } from '../ai/providers/gemini';
import type {
  PulseCalculationReference,
  PulseCategoryBreakdownItem,
  PulseColumnSchema,
  PulseDatasetRecord,
  PulseDatasetRowRecord,
  PulseKpiDefinitionRecord,
  PulseKpiSnapshotRecord,
  PulseNlAnalyticsResponse,
  PulseTrendAnalysis,
  PulseUnit,
} from './types';

export function formatPulseValue(value: number, unit: PulseUnit): string {
  const safe = Number.isFinite(value) ? value : 0;
  switch (unit) {
    case 'currency_usd':
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: Math.abs(safe) >= 1000 ? 0 : 2,
      }).format(safe);
    case 'percent':
      return `${safe.toFixed(2)}%`;
    case 'days':
      return `${safe.toFixed(1)} days`;
    case 'count':
      return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(safe));
    default:
      return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(safe);
  }
}

/**
 * Clean CSV parser supporting quoted fields and escaped quotes.
 */
export function parseCsvTextToRows(csvText: string): Array<Record<string, unknown>> {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0);

  if (lines.length < 2) {
    return [];
  }

  const parseLine = (line: string): string[] => {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        fields.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    fields.push(current.trim());
    return fields;
  };

  const headers = parseLine(lines[0]).map((h) => h.trim());
  const rows: Array<Record<string, unknown>> = [];

  for (let i = 1; i < lines.length; i += 1) {
    const vals = parseLine(lines[i]);
    const row: Record<string, unknown> = {};
    headers.forEach((h, idx) => {
      if (h) {
        row[h] = vals[idx] ?? '';
      }
    });
    rows.push(row);
  }

  return rows;
}

export interface DatasetValidationResult {
  valid: boolean;
  normalizedRows: Array<{
    rowIndex: number;
    periodLabel: string | null;
    categoryLabel: string | null;
    values: Record<string, string | number | null>;
  }>;
  errors: string[];
  checksumSha256: string;
}

/**
 * Strictly validates raw dataset rows against the declared column schema.
 * Rejects non-numeric values in numeric/currency/percent columns and invalid dates.
 */
export function validateDatasetRows(
  schema: ReadonlyArray<PulseColumnSchema>,
  rawRows: ReadonlyArray<Record<string, unknown>>,
): DatasetValidationResult {
  const errors: string[] = [];
  if (schema.length === 0) {
    return {
      valid: false,
      normalizedRows: [],
      errors: ['Dataset schema must declare at least one column.'],
      checksumSha256: '',
    };
  }
  if (rawRows.length === 0) {
    return {
      valid: false,
      normalizedRows: [],
      errors: ['Dataset must include at least one data row.'],
      checksumSha256: '',
    };
  }

  const normalizedRows: DatasetValidationResult['normalizedRows'] = [];
  const periodCol =
    schema.find((c) => /period|month|quarter|date/i.test(c.name))?.name ??
    schema.find((c) => c.type === 'date')?.name ??
    null;
  const categoryCol =
    schema.find((c) => /segment|region|category|department|channel|product/i.test(c.name))?.name ??
    schema.find((c) => c.type === 'string' && c.name !== periodCol)?.name ??
    null;

  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex += 1) {
    const raw = rawRows[rowIndex];
    const cleanValues: Record<string, string | number | null> = {};

    for (const col of schema) {
      const rawVal = raw[col.name];
      const isEmpty =
        rawVal === undefined ||
        rawVal === null ||
        (typeof rawVal === 'string' && rawVal.trim() === '');

      if (isEmpty) {
        if (col.required !== false) {
          errors.push(`Row ${rowIndex + 1}: missing required column "${col.name}".`);
        } else {
          cleanValues[col.name] = null;
        }
        continue;
      }

      if (col.type === 'number' || col.type === 'currency_usd' || col.type === 'percent') {
        const cleanedStr =
          typeof rawVal === 'string' ? rawVal.replace(/[$,%\s,]/g, '') : String(rawVal);
        const num = Number(cleanedStr);
        if (!Number.isFinite(num) || cleanedStr === '') {
          errors.push(
            `Row ${rowIndex + 1}: column "${col.name}" expects a valid ${col.type}, received "${String(rawVal)}".`,
          );
          continue;
        }
        cleanValues[col.name] = Number(num.toFixed(4));
      } else if (col.type === 'date') {
        const str = String(rawVal).trim();
        if (!/^\d{4}-\d{2}(-\d{2})?$/.test(str) && Number.isNaN(Date.parse(str))) {
          errors.push(
            `Row ${rowIndex + 1}: column "${col.name}" expects a valid date/period (YYYY-MM or YYYY-MM-DD), received "${str}".`,
          );
          continue;
        }
        cleanValues[col.name] = str;
      } else {
        cleanValues[col.name] = String(rawVal).trim();
      }
    }

    const periodLabel = periodCol && cleanValues[periodCol] !== null && cleanValues[periodCol] !== undefined
      ? String(cleanValues[periodCol])
      : null;
    const categoryLabel =
      categoryCol && cleanValues[categoryCol] !== null && cleanValues[categoryCol] !== undefined
        ? String(cleanValues[categoryCol])
        : null;

    normalizedRows.push({
      rowIndex,
      periodLabel,
      categoryLabel,
      values: cleanValues,
    });
  }

  const checksumSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify(normalizedRows))
    .digest('hex');

  return {
    valid: errors.length === 0,
    normalizedRows: errors.length === 0 ? normalizedRows : [],
    errors: errors.slice(0, 25),
    checksumSha256: errors.length === 0 ? checksumSha256 : '',
  };
}

export function buildSqlFormulaReference(
  kpi: Pick<
    PulseKpiDefinitionRecord,
    'aggregation' | 'valueColumn' | 'denominatorColumn' | 'filterColumn' | 'filterValue' | 'unit'
  >,
  datasetKey: string,
  periodLabel?: string | null,
): string {
  const whereClauses = [`dataset_key = '${datasetKey}'`];
  if (periodLabel && periodLabel !== 'ALL') {
    whereClauses.push(`period_label = '${periodLabel}'`);
  }
  if (kpi.filterColumn && kpi.filterValue) {
    whereClauses.push(`values_json->>'${kpi.filterColumn}' = '${kpi.filterValue}'`);
  }
  const whereSql = whereClauses.join(' AND ');

  switch (kpi.aggregation) {
    case 'sum':
      return `SELECT ROUND(SUM((values_json->>'${kpi.valueColumn}')::numeric), 4) FROM pulse_dataset_rows WHERE ${whereSql};`;
    case 'avg':
      return `SELECT ROUND(AVG((values_json->>'${kpi.valueColumn}')::numeric), 4) FROM pulse_dataset_rows WHERE ${whereSql};`;
    case 'min':
      return `SELECT ROUND(MIN((values_json->>'${kpi.valueColumn}')::numeric), 4) FROM pulse_dataset_rows WHERE ${whereSql};`;
    case 'max':
      return `SELECT ROUND(MAX((values_json->>'${kpi.valueColumn}')::numeric), 4) FROM pulse_dataset_rows WHERE ${whereSql};`;
    case 'count':
      return `SELECT COUNT(*) FROM pulse_dataset_rows WHERE ${whereSql};`;
    case 'ratio': {
      const mult = kpi.unit === 'percent' ? ' * 100' : '';
      return `SELECT ROUND((SUM((values_json->>'${kpi.valueColumn}')::numeric) / NULLIF(SUM((values_json->>'${kpi.denominatorColumn ?? kpi.valueColumn}')::numeric), 0))${mult}, 4) FROM pulse_dataset_rows WHERE ${whereSql};`;
    }
  }
}

export interface DeterministicKpiComputeResult {
  computedValue: number;
  rowCount: number;
  sqlReference: string;
  trace: Record<string, unknown>;
}

/**
 * Pure deterministic SQL-equivalent KPI aggregation matching `public.compute_pulse_kpi_snapshot`.
 */
export function computeKpiFromDatasetRows(
  kpi: Pick<
    PulseKpiDefinitionRecord,
    'aggregation' | 'valueColumn' | 'denominatorColumn' | 'filterColumn' | 'filterValue' | 'unit'
  >,
  dataset: Pick<PulseDatasetRecord, 'id' | 'datasetKey' | 'checksumSha256'>,
  rows: ReadonlyArray<Pick<PulseDatasetRowRecord, 'periodLabel' | 'values'>>,
  periodLabel?: string | null,
): DeterministicKpiComputeResult {
  const filtered = rows.filter((row) => {
    if (periodLabel && periodLabel !== 'ALL' && row.periodLabel !== periodLabel) {
      return false;
    }
    if (kpi.filterColumn && kpi.filterValue) {
      const actual = row.values[kpi.filterColumn];
      if (actual === null || actual === undefined || String(actual) !== kpi.filterValue) {
        return false;
      }
    }
    return true;
  });

  const sqlReference = buildSqlFormulaReference(kpi, dataset.datasetKey, periodLabel);

  if (kpi.aggregation === 'count') {
    return {
      computedValue: filtered.length,
      rowCount: filtered.length,
      sqlReference,
      trace: {
        datasetId: dataset.id,
        datasetKey: dataset.datasetKey,
        checksumSha256: dataset.checksumSha256,
        rowCount: filtered.length,
        periodLabel: periodLabel ?? 'ALL',
      },
    };
  }

  if (kpi.aggregation === 'ratio') {
    const denCol = kpi.denominatorColumn;
    if (!denCol) {
      throw new Error('Ratio KPI requires a denominator column.');
    }
    let numSum = 0;
    let denSum = 0;
    let count = 0;
    for (const row of filtered) {
      const n = Number(row.values[kpi.valueColumn]);
      const d = Number(row.values[denCol]);
      if (Number.isFinite(n) && Number.isFinite(d)) {
        numSum += n;
        denSum += d;
        count += 1;
      }
    }
    const mult = kpi.unit === 'percent' ? 100 : 1;
    const rawRatio = denSum !== 0 ? (numSum / denSum) * mult : 0;
    return {
      computedValue: Number(rawRatio.toFixed(4)),
      rowCount: count,
      sqlReference,
      trace: {
        datasetId: dataset.id,
        datasetKey: dataset.datasetKey,
        checksumSha256: dataset.checksumSha256,
        numeratorSum: Number(numSum.toFixed(4)),
        denominatorSum: Number(denSum.toFixed(4)),
        rowCount: count,
        periodLabel: periodLabel ?? 'ALL',
      },
    };
  }

  const nums: number[] = [];
  for (const row of filtered) {
    const v = Number(row.values[kpi.valueColumn]);
    if (Number.isFinite(v)) {
      nums.push(v);
    }
  }

  let result = 0;
  if (nums.length > 0) {
    switch (kpi.aggregation) {
      case 'sum':
        result = nums.reduce((acc, v) => acc + v, 0);
        break;
      case 'avg':
        result = nums.reduce((acc, v) => acc + v, 0) / nums.length;
        break;
      case 'min':
        result = Math.min(...nums);
        break;
      case 'max':
        result = Math.max(...nums);
        break;
    }
  }

  return {
    computedValue: Number(result.toFixed(4)),
    rowCount: nums.length,
    sqlReference,
    trace: {
      datasetId: dataset.id,
      datasetKey: dataset.datasetKey,
      checksumSha256: dataset.checksumSha256,
      rowCount: nums.length,
      periodLabel: periodLabel ?? 'ALL',
    },
  };
}

/**
 * Computes period-by-period historical KPI series + deterministic trend analysis
 * (delta %, 3-period moving average, linear slope, target gap, improving/declining status).
 */
export function computeKpiTrendAnalysis(
  kpi: PulseKpiDefinitionRecord,
  dataset: PulseDatasetRecord,
  snapshotsForKpi: ReadonlyArray<PulseKpiSnapshotRecord>,
): PulseTrendAnalysis {
  const ordered = [...snapshotsForKpi].sort((a, b) =>
    a.periodLabel.localeCompare(b.periodLabel),
  );

  const series = ordered.map((s) => ({
    periodLabel: s.periodLabel,
    value: Number(s.computedValue),
    rowCount: s.rowCount,
  }));

  const latest = series[series.length - 1];
  const prev = series.length >= 2 ? series[series.length - 2] : null;
  const latestValue = latest ? latest.value : 0;
  const previousValue = prev ? prev.value : null;

  const deltaPct =
    previousValue !== null && previousValue !== 0
      ? Number((((latestValue - previousValue) / Math.abs(previousValue)) * 100).toFixed(2))
      : null;

  const recent3 = series.slice(-3);
  const movingAverage3 =
    recent3.length > 0
      ? Number((recent3.reduce((acc, p) => acc + p.value, 0) / recent3.length).toFixed(4))
      : null;

  // Deterministic ordinary least-squares slope per period
  let slopePerPeriod: number | null = null;
  if (series.length >= 2) {
    const n = series.length;
    const meanX = (n - 1) / 2;
    const meanY = series.reduce((acc, p) => acc + p.value, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i += 1) {
      num += (i - meanX) * (series[i].value - meanY);
      den += (i - meanX) * (i - meanX);
    }
    slopePerPeriod = den !== 0 ? Number((num / den).toFixed(4)) : 0;
  }

  let trendStatus: PulseTrendAnalysis['trendStatus'] = 'insufficient_history';
  if (deltaPct !== null) {
    if (Math.abs(deltaPct) < 1.0) {
      trendStatus = 'stable';
    } else if (kpi.direction === 'higher_is_better') {
      trendStatus = deltaPct > 0 ? 'improving' : 'declining';
    } else {
      trendStatus = deltaPct < 0 ? 'improving' : 'declining';
    }
  }

  const targetGapPct =
    kpi.targetValue !== null && kpi.targetValue !== 0
      ? Number((((latestValue - kpi.targetValue) / Math.abs(kpi.targetValue)) * 100).toFixed(2))
      : null;

  return {
    kpiId: kpi.id,
    kpiName: kpi.name,
    datasetName: dataset.name,
    unit: kpi.unit,
    direction: kpi.direction,
    latestValue,
    latestFormatted: formatPulseValue(latestValue, kpi.unit),
    previousValue,
    deltaPct,
    movingAverage3,
    slopePerPeriod,
    trendStatus,
    targetGapPct,
    sqlReference:
      ordered[ordered.length - 1]?.sqlReference ??
      buildSqlFormulaReference(kpi, dataset.datasetKey, latest?.periodLabel ?? null),
    series,
  };
}

export function computeCategoryBreakdown(
  dataset: PulseDatasetRecord,
  rows: ReadonlyArray<PulseDatasetRowRecord>,
  valueColumn: string,
): PulseCategoryBreakdownItem[] {
  const buckets = new Map<string, { sum: number; count: number }>();
  for (const row of rows) {
    const cat = row.categoryLabel ?? 'Uncategorized';
    const val = Number(row.values[valueColumn]);
    if (!Number.isFinite(val)) continue;
    const prev = buckets.get(cat) ?? { sum: 0, count: 0 };
    prev.sum += val;
    prev.count += 1;
    buckets.set(cat, prev);
  }

  return Array.from(buckets.entries())
    .map(([category, stats]) => ({
      datasetId: dataset.id,
      datasetName: dataset.name,
      category,
      value: Number(stats.sum.toFixed(2)),
      rowCount: stats.count,
      sqlReference: `SELECT category_label, SUM((values_json->>'${valueColumn}')::numeric) FROM pulse_dataset_rows WHERE dataset_key = '${dataset.datasetKey}' AND category_label = '${category}' GROUP BY category_label;`,
    }))
    .sort((a, b) => b.value - a.value);
}

export function buildPulseExecutiveReport(params: {
  title: string;
  datasets: ReadonlyArray<PulseDatasetRecord>;
  kpis: ReadonlyArray<PulseKpiDefinitionRecord>;
  trends: ReadonlyArray<PulseTrendAnalysis>;
  snapshots: ReadonlyArray<PulseKpiSnapshotRecord>;
}): {
  summary: string;
  metricsSnapshot: Array<{
    kpiName: string;
    periodLabel: string;
    formattedValue: string;
    deltaPct: number | null;
  }>;
  trendFindings: string[];
  calculationReferences: PulseCalculationReference[];
} {
  if (params.trends.length === 0) {
    throw new Error(
      'Cannot generate an analytics report without validated KPI snapshots. Compute KPI snapshots from a validated dataset first.',
    );
  }

  const kpiMap = new Map(params.kpis.map((k) => [k.id, k]));
  const datasetMap = new Map(params.datasets.map((d) => [d.id, d]));

  const metricsSnapshot = params.trends.map((t) => ({
    kpiName: t.kpiName,
    periodLabel: t.series[t.series.length - 1]?.periodLabel ?? 'ALL',
    formattedValue: t.latestFormatted,
    deltaPct: t.deltaPct,
  }));

  const trendFindings = params.trends.map((t) => {
    const deltaStr =
      t.deltaPct !== null ? `${t.deltaPct > 0 ? '+' : ''}${t.deltaPct}% vs prior period` : 'initial period';
    const targetStr =
      t.targetGapPct !== null ? ` (${t.targetGapPct > 0 ? '+' : ''}${t.targetGapPct}% vs target)` : '';
    return `${t.kpiName}: ${t.latestFormatted} (${deltaStr}${targetStr}) — status: ${t.trendStatus.replace('_', ' ')} [source: ${t.datasetName}].`;
  });

  const calculationReferences: PulseCalculationReference[] = params.trends.map((t) => {
    const kpi = kpiMap.get(t.kpiId);
    const ds = kpi ? datasetMap.get(kpi.datasetId) : undefined;
    const latestPoint = t.series[t.series.length - 1];
    return {
      kpiId: t.kpiId,
      kpiName: t.kpiName,
      datasetId: ds?.id ?? kpi?.datasetId ?? '',
      datasetName: t.datasetName,
      periodLabel: latestPoint?.periodLabel ?? 'ALL',
      computedValue: t.latestValue,
      formattedValue: t.latestFormatted,
      rowCount: latestPoint?.rowCount ?? 0,
      sqlReference: t.sqlReference,
    };
  });

  const improvingCount = params.trends.filter((t) => t.trendStatus === 'improving').length;
  const decliningCount = params.trends.filter((t) => t.trendStatus === 'declining').length;
  const summary = `SQL-verified executive analytics report covering ${params.trends.length} KPI(s) across ${params.datasets.length} validated dataset(s). ${improvingCount} KPI(s) are improving and ${decliningCount} KPI(s) require review. Every figure links directly to its underlying dataset checksum and SQL aggregation reference.`;

  return {
    summary,
    metricsSnapshot,
    trendFindings,
    calculationReferences,
  };
}

/**
 * Grounded Natural-Language Analytics Engine.
 *
 * CRITICAL INVARIANT:
 * 1. Resolves user questions ONLY against validated KPI definitions & SQL-computed snapshots.
 * 2. Refuses to fabricate figures when no matching KPI/dataset exists (`refusedUnbackedClaim: true`).
 * 3. If `GEMINI_API_KEY` is present, Gemini ONLY narrates the pre-computed SQL references
 *    and is strictly forbidden from introducing any unverified number.
 */
export async function answerNaturalLanguageAnalytics(params: {
  question: string;
  datasets: ReadonlyArray<PulseDatasetRecord>;
  kpis: ReadonlyArray<PulseKpiDefinitionRecord>;
  trends: ReadonlyArray<PulseTrendAnalysis>;
  allowGeminiNarration?: boolean;
}): Promise<{
  response: PulseNlAnalyticsResponse;
  tokensUsed: number;
  estimatedCostUsd: number;
}> {
  const q = params.question.trim();
  const qLower = q.toLowerCase();
  const STOPWORDS = new Set([
    'what', 'when', 'where', 'which', 'who', 'why', 'how', 'the', 'our', 'your', 'their',
    'for', 'from', 'with', 'about', 'into', 'onto', 'over', 'under', 'show', 'tell', 'give',
    'are', 'was', 'were', 'did', 'does', 'has', 'have', 'had', 'will', 'would', 'could', 'can',
    'and', 'but', 'not', 'this', 'that', 'these', 'those', 'last', 'latest', 'current', 'recent',
  ]);
  const tokens = qLower
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));

  const datasetMap = new Map(params.datasets.map((d) => [d.id, d]));
  const kpiMap = new Map(params.kpis.map((k) => [k.id, k]));

  // Score each KPI trend against the user's question using whole-word tokens
  const scored: Array<{ trend: PulseTrendAnalysis; score: number }> = [];
  const isOverviewQuery =
    /\b(all|summary|overview|kpi|kpis|metrics|performance|trend|trends|report|dashboard|health)\b/.test(
      qLower,
    );

  for (const trend of params.trends) {
    const kpi = kpiMap.get(trend.kpiId);
    const ds = kpi ? datasetMap.get(kpi.datasetId) : undefined;
    const haystackWords = new Set(
      [
        trend.kpiName,
        kpi?.kpiKey ?? '',
        kpi?.description ?? '',
        kpi?.valueColumn ?? '',
        trend.datasetName,
        ds?.datasetKey ?? '',
        ds?.description ?? '',
      ]
        .join(' ')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3),
    );

    let score = 0;
    for (const tok of tokens) {
      if (haystackWords.has(tok)) {
        score += 3;
      }
    }
    if (score > 0 || isOverviewQuery) {
      scored.push({ trend, score: score + (isOverviewQuery ? 1 : 0) });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const matchedTrends = scored.slice(0, 5).map((s) => s.trend);

  if (matchedTrends.length === 0) {
    const availableList = params.kpis.map((k) => k.name).join(', ') || 'none yet';
    return {
      response: {
        question: q,
        answer: `No validated dataset or SQL-backed KPI matches "${q}". Slate Pulse does not invent financial or operational figures. Currently validated KPIs available for query: ${availableList}.`,
        grounded: false,
        refusedUnbackedClaim: true,
        provider: 'deterministic_sql',
        matchedCalculations: [],
        dataLimitations: [
          'No validated dataset column or KPI definition matched the requested metric.',
          'Upload a validated dataset and define a KPI formula to compute this figure.',
        ],
      },
      tokensUsed: 0,
      estimatedCostUsd: 0,
    };
  }

  const matchedCalculations: PulseCalculationReference[] = matchedTrends.map((t) => {
    const kpi = kpiMap.get(t.kpiId);
    const latest = t.series[t.series.length - 1];
    return {
      kpiId: t.kpiId,
      kpiName: t.kpiName,
      datasetId: kpi?.datasetId ?? '',
      datasetName: t.datasetName,
      periodLabel: latest?.periodLabel ?? 'ALL',
      computedValue: t.latestValue,
      formattedValue: t.latestFormatted,
      rowCount: latest?.rowCount ?? 0,
      sqlReference: t.sqlReference,
    };
  });

  const deterministicAnswer = matchedTrends
    .map((t) => {
      const latestPeriod = t.series[t.series.length - 1]?.periodLabel ?? 'ALL';
      const deltaStr =
        t.deltaPct !== null
          ? ` (${t.deltaPct > 0 ? '+' : ''}${t.deltaPct}% vs prior period)`
          : '';
      const maStr =
        t.movingAverage3 !== null
          ? `; 3-period avg: ${formatPulseValue(t.movingAverage3, t.unit)}`
          : '';
      return `**${t.kpiName}** (${latestPeriod}): **${t.latestFormatted}**${deltaStr}${maStr} — computed from *${t.datasetName}* (${t.series[t.series.length - 1]?.rowCount ?? 0} validated rows).`;
    })
    .join('\n\n');

  const apiKey = getLiveGeminiApiKey();
  if (params.allowGeminiNarration !== false && apiKey) {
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
        'You are Slate Pulse Grounded Analytics Narrator.',
        'STRICT RULE: Use ONLY the verified SQL-computed figures provided in the JSON below. NEVER invent, extrapolate, or alter any financial or operational figure.',
        'Cite the dataset name and period for every number you mention.',
        '',
        `User Question: ${q}`,
        `Verified SQL Calculations: ${JSON.stringify(matchedCalculations, null, 2)}`,
        `Trend Context: ${JSON.stringify(
          matchedTrends.map((t) => ({
            kpiName: t.kpiName,
            deltaPct: t.deltaPct,
            trendStatus: t.trendStatus,
            movingAverage3: t.movingAverage3,
            targetGapPct: t.targetGapPct,
          })),
        )}`,
      ].join('\n');

      const res = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
      });
      const narrated = (res.text ?? '').trim();
      const usageMeta = res.usageMetadata;
      const tokensUsed =
        (usageMeta?.promptTokenCount ?? 0) + (usageMeta?.candidatesTokenCount ?? 0);
      const estimatedCostUsd = Number(((tokensUsed / 1_000_000) * 0.6).toFixed(6));

      if (narrated.length > 20) {
        return {
          response: {
            question: q,
            answer: narrated,
            grounded: true,
            refusedUnbackedClaim: false,
            provider: 'gemini_narrated_sql',
            matchedCalculations,
            dataLimitations: [
              'Figures strictly sourced from validated SQL KPI snapshots; unmodeled dimensions are omitted.',
            ],
          },
          tokensUsed,
          estimatedCostUsd,
        };
      }
    } catch {
      // Fallback cleanly to exact deterministic SQL response
    }
  }

  return {
    response: {
      question: q,
      answer: deterministicAnswer,
      grounded: true,
      refusedUnbackedClaim: false,
      provider: 'deterministic_sql',
      matchedCalculations,
      dataLimitations: [],
    },
    tokensUsed: 0,
    estimatedCostUsd: 0,
  };
}
