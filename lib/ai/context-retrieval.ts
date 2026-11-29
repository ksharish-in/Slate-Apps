/**
 * Server-Side Context Retrieval Service for Slate AI Core.
 *
 * Queries ONLY the authenticated user's server-resolved organization & workspace via
 * their RLS-scoped Supabase client, ranks relevant records against the user's query,
 * assigns stable citation IDs (DOC-1, ALT-1, BRF-1, etc.), and produces an honest
 * TenantCapabilitiesSnapshot declaring both connected Supabase modules and unconfigured
 * external integrations.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../supabase/types';
import { loadCommandCenterData } from '../../server/command-center';
import type {
  RetrievedContextItem,
  TenantCapabilitiesSnapshot,
} from './types';

export const UNCONFIGURED_EXTERNAL_INTEGRATIONS: ReadonlyArray<string> = [
  'Google Drive',
  'Gmail',
  'Google Calendar',
  'Slack',
  'Jira',
  'Salesforce / CRM',
  'External ERP / Accounting',
];

export const CONFIGURED_PLATFORM_SOURCES: ReadonlyArray<string> = [
  'Supabase Tenant Database (Slate Vault documents, Slate Scout discoveries, Slate Signal alerts, Slate Pulse briefings & metrics, Slate Flow workflows, Slate Verify approvals, Workspace tasks)',
];

function scoreRelevance(queryTerms: string[], ...fields: Array<string | null | undefined>): number {
  if (queryTerms.length === 0) return 1;
  const combined = fields
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  let score = 0;
  for (const term of queryTerms) {
    if (combined.includes(term)) {
      score += 2;
    }
  }
  return score;
}

export async function retrieveWorkspaceContext(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  organizationName: string;
  workspaceId: string;
  workspaceName: string;
  userRoleKey: string;
  userRoleName: string;
  permissions: ReadonlyArray<string>;
  query: string;
  maxItems?: number;
}): Promise<{
  snapshot: TenantCapabilitiesSnapshot;
  items: RetrievedContextItem[];
}> {
  const cc = await loadCommandCenterData(
    params.supabase,
    params.organizationId,
    params.workspaceId,
  );

  const snapshot: TenantCapabilitiesSnapshot = {
    organizationId: params.organizationId,
    organizationName: params.organizationName,
    workspaceId: params.workspaceId,
    workspaceName: params.workspaceName,
    userRoleKey: params.userRoleKey,
    userRoleName: params.userRoleName,
    permissions: params.permissions,
    migrationPending: cc.migrationPending,
    hasDemoData: cc.hasDemoData,
    recordCounts: {
      briefings: cc.briefing ? 1 : 0,
      metrics: cc.metrics.length,
      documents: cc.documents.length,
      discoveries: cc.discoveries.length,
      alerts: cc.alerts.length,
      workflows: cc.workflows.length,
      approvals: cc.approvals.length,
      tasks: cc.tasks.length,
    },
    configuredIntegrations: CONFIGURED_PLATFORM_SOURCES,
    unconfiguredIntegrations: UNCONFIGURED_EXTERNAL_INTEGRATIONS,
  };

  if (cc.migrationPending) {
    return { snapshot, items: [] };
  }

  const queryTerms = params.query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3)
    .slice(0, 12);

  const candidates: Array<{ item: RetrievedContextItem; score: number }> = [];

  if (cc.briefing) {
    const highlights = Array.isArray(cc.briefing.highlights)
      ? (cc.briefing.highlights as unknown[]).filter((x): x is string => typeof x === 'string')
      : [];
    const excerpt = [
      cc.briefing.summary,
      highlights.length > 0 ? `Highlights: ${highlights.join(' | ')}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    candidates.push({
      item: {
        sourceId: 'BRF-1',
        sourceType: 'briefing',
        recordId: cc.briefing.id,
        title: `Daily Briefing (${cc.briefing.briefing_date}): ${cc.briefing.headline}`,
        module: 'pulse',
        excerpt,
        updatedAt: cc.briefing.updated_at,
        isDemo: cc.briefing.is_demo,
      },
      // Always give daily briefing baseline priority so executive questions stay grounded
      score: 3 + scoreRelevance(queryTerms, cc.briefing.headline, excerpt),
    });
  }

  cc.metrics.forEach((m, idx) => {
    const excerpt = `${m.label}: ${m.value_display} (${m.delta_label} ${m.period_label})`;
    candidates.push({
      item: {
        sourceId: `MTR-${idx + 1}`,
        sourceType: 'metric',
        recordId: m.id,
        title: m.label,
        module: 'pulse',
        excerpt,
        updatedAt: m.recorded_at,
        isDemo: m.is_demo,
      },
      score: 1 + scoreRelevance(queryTerms, m.label, excerpt),
    });
  });

  cc.alerts.forEach((a, idx) => {
    const excerpt = `Alert ID: ${a.id} | Severity: ${a.severity} | Status: ${a.status} | Module: ${a.source_module} | Summary: ${a.summary}`;
    candidates.push({
      item: {
        sourceId: `ALT-${idx + 1}`,
        sourceType: 'alert',
        recordId: a.id,
        title: a.title,
        module: 'signal',
        excerpt,
        updatedAt: a.updated_at,
        isDemo: a.is_demo,
      },
      score: (a.status === 'open' ? 2 : 0) + scoreRelevance(queryTerms, a.title, a.summary, a.severity),
    });
  });

  cc.approvals.forEach((ap, idx) => {
    const excerpt = `Approval ID: ${ap.id} | Status: ${ap.status} | Module: ${ap.module} | Requested by: ${ap.requested_by_name} | Summary: ${ap.summary}`;
    candidates.push({
      item: {
        sourceId: `APR-${idx + 1}`,
        sourceType: 'approval',
        recordId: ap.id,
        title: ap.title,
        module: 'verify',
        excerpt,
        updatedAt: ap.updated_at,
        isDemo: ap.is_demo,
      },
      score: (ap.status === 'pending' ? 2 : 0) + scoreRelevance(queryTerms, ap.title, ap.summary, ap.module),
    });
  });

  cc.documents.forEach((doc, idx) => {
    const excerpt = `Collection: ${doc.collection_name} | Type: ${doc.file_type} | Status: ${doc.status} | Updated by: ${doc.updated_by_name}`;
    candidates.push({
      item: {
        sourceId: `DOC-${idx + 1}`,
        sourceType: 'document',
        recordId: doc.id,
        title: doc.title,
        module: 'vault',
        excerpt,
        updatedAt: doc.updated_at,
        isDemo: doc.is_demo,
      },
      score: 1 + scoreRelevance(queryTerms, doc.title, doc.collection_name, doc.file_type),
    });
  });

  cc.discoveries.forEach((d, idx) => {
    const excerpt = `Category: ${d.category} | Source: ${d.source_domain} | Confidence: ${Math.round(Number(d.confidence) * 100)}% | Summary: ${d.summary}`;
    candidates.push({
      item: {
        sourceId: `DSC-${idx + 1}`,
        sourceType: 'discovery',
        recordId: d.id,
        title: d.title,
        module: 'scout',
        excerpt,
        updatedAt: d.discovered_at,
        isDemo: d.is_demo,
      },
      score: 1 + scoreRelevance(queryTerms, d.title, d.summary, d.category, d.source_domain),
    });
  });

  cc.workflows.forEach((wf, idx) => {
    const excerpt = `Trigger: ${wf.trigger_label} | Status: ${wf.status} | Runs today: ${wf.runs_today} | Success rate: ${Number(wf.success_rate).toFixed(1)}%`;
    candidates.push({
      item: {
        sourceId: `WFL-${idx + 1}`,
        sourceType: 'workflow',
        recordId: wf.id,
        title: wf.name,
        module: 'flow',
        excerpt,
        updatedAt: wf.updated_at,
        isDemo: wf.is_demo,
      },
      score: scoreRelevance(queryTerms, wf.name, wf.trigger_label, wf.status),
    });
  });

  cc.tasks.forEach((t, idx) => {
    const excerpt = `Status: ${t.status} | Priority: ${t.priority} | Module: ${t.module}${t.due_date ? ` | Due: ${t.due_date}` : ''}`;
    candidates.push({
      item: {
        sourceId: `TSK-${idx + 1}`,
        sourceType: 'task',
        recordId: t.id,
        title: t.title,
        module: t.module,
        excerpt,
        updatedAt: t.updated_at,
        isDemo: t.is_demo,
      },
      score: scoreRelevance(queryTerms, t.title, t.module, t.priority, t.status),
    });
  });

  // Enrich Ask Slate context with deep BI tables (Scout findings, Signal alerts, Pulse SQL KPI snapshots)
  const rawDb = params.supabase as unknown as SupabaseClient;
  try {
    const [scoutRes, sigAlertsRes, pulseSnapsRes] = await Promise.all([
      rawDb
        .from('scout_findings')
        .select('id, title, summary, source_domain, source_url, finding_type, created_at, is_demo')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .order('created_at', { ascending: false })
        .limit(6),
      rawDb
        .from('signal_alerts')
        .select('id, title, summary, origin, priority, status, rule_expression, observed_value, updated_at, is_demo')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .order('created_at', { ascending: false })
        .limit(6),
      rawDb
        .from('pulse_kpi_snapshots')
        .select('id, kpi_id, period_label, computed_value, delta_pct, row_count, sql_reference, computed_at, is_demo')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .order('computed_at', { ascending: false })
        .limit(6),
    ]);

    const scoutRows = (scoutRes.data ?? []) as Array<Record<string, unknown>>;
    scoutRows.forEach((f, idx) => {
      const title = String(f.title ?? 'Scout Finding');
      const excerpt = `Type: ${String(f.finding_type ?? 'market')} | Source: ${String(f.source_domain ?? '')} (${String(f.source_url ?? '')}) | ${String(f.summary ?? '')}`;
      candidates.push({
        item: {
          sourceId: `SCT-${idx + 1}`,
          sourceType: 'discovery',
          recordId: String(f.id),
          title,
          module: 'scout',
          excerpt,
          updatedAt: String(f.created_at ?? new Date().toISOString()),
          isDemo: Boolean(f.is_demo),
        },
        score: 2 + scoreRelevance(queryTerms, title, excerpt),
      });
    });

    const signalRows = (sigAlertsRes.data ?? []) as Array<Record<string, unknown>>;
    signalRows.forEach((a, idx) => {
      const originLabel =
        a.origin === 'rule_based' ? 'Deterministic Rule Alert' : 'AI-Generated Observation';
      const title = `[${originLabel}] ${String(a.title ?? 'Signal Alert')}`;
      const excerpt = `Origin: ${originLabel} | Priority: ${String(a.priority ?? 'medium')} | Status: ${String(a.status ?? 'open')} | Observed: ${String(a.observed_value ?? 'n/a')} | Rule: ${String(a.rule_expression ?? 'non-rule')} | ${String(a.summary ?? '')}`;
      candidates.push({
        item: {
          sourceId: `SIG-${idx + 1}`,
          sourceType: 'alert',
          recordId: String(a.id),
          title,
          module: 'signal',
          excerpt,
          updatedAt: String(a.updated_at ?? new Date().toISOString()),
          isDemo: Boolean(a.is_demo),
        },
        score: (a.status !== 'resolved' ? 2 : 0) + scoreRelevance(queryTerms, title, excerpt),
      });
    });

    const pulseRows = (pulseSnapsRes.data ?? []) as Array<Record<string, unknown>>;
    pulseRows.forEach((s, idx) => {
      const title = `SQL KPI Snapshot (${String(s.period_label ?? 'ALL')})`;
      const excerpt = `Computed Value: ${String(s.computed_value ?? 0)} | Delta: ${s.delta_pct !== null && s.delta_pct !== undefined ? `${String(s.delta_pct)}%` : 'baseline'} | Rows: ${String(s.row_count ?? 0)} | SQL: ${String(s.sql_reference ?? '')}`;
      candidates.push({
        item: {
          sourceId: `PLS-${idx + 1}`,
          sourceType: 'metric',
          recordId: String(s.id),
          title,
          module: 'pulse',
          excerpt,
          updatedAt: String(s.computed_at ?? new Date().toISOString()),
          isDemo: Boolean(s.is_demo),
        },
        score: 2 + scoreRelevance(queryTerms, title, excerpt),
      });
    });
  } catch {
    // Non-fatal when migration 0012 has not yet been applied
  }

  const maxItems = params.maxItems ?? 22;
  candidates.sort((a, b) => b.score - a.score);

  return {
    snapshot,
    items: candidates.slice(0, maxItems).map((c) => c.item),
  };
}
