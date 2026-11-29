-- ============================================================================
-- Migration 0012: Slate Scout, Slate Signal, Slate Pulse & Module Usage Tracking
--
-- Multi-tenant isolation:
-- - Every table is scoped by organization_id (and workspace_id where applicable)
--   with strict PostgreSQL Row Level Security (RLS) backed by
--   public.is_org_member() and public.has_org_permission().
-- - Includes SQL-backed deterministic KPI calculation RPC
--   public.compute_pulse_kpi_snapshot() running as SECURITY INVOKER so RLS
--   always enforces organization boundaries.
-- ============================================================================

-- ============================================================================
-- 1. MODULE USAGE TRACKING (Scout, Signal, Pulse, Vault, Verify, Flow, Core)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.module_usage_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES public.workspaces(id) ON DELETE SET NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  module text NOT NULL CHECK (module IN ('core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify')),
  operation text NOT NULL CHECK (char_length(trim(operation)) BETWEEN 2 AND 100),
  provider text NOT NULL DEFAULT 'internal',
  units integer NOT NULL DEFAULT 1 CHECK (units >= 0),
  tokens_used integer NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
  estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'failed', 'skipped')),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_module_usage_org_module_created
  ON public.module_usage_events (organization_id, module, created_at DESC);

ALTER TABLE public.module_usage_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS module_usage_select_member ON public.module_usage_events;
CREATE POLICY module_usage_select_member ON public.module_usage_events
  FOR SELECT USING (public.is_org_member(organization_id));

DROP POLICY IF EXISTS module_usage_insert_member ON public.module_usage_events;
CREATE POLICY module_usage_insert_member ON public.module_usage_events
  FOR INSERT WITH CHECK (public.is_org_member(organization_id));

-- ============================================================================
-- 2. SLATE SCOUT TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.scout_missions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 180),
  objective text NOT NULL CHECK (char_length(trim(objective)) BETWEEN 4 AND 2000),
  mission_type text NOT NULL CHECK (mission_type IN ('market_intelligence', 'competitor_research', 'regulatory_watch', 'technology_radar')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'paused', 'completed', 'archived')),
  schedule_cadence text NOT NULL DEFAULT 'manual' CHECK (schedule_cadence IN ('manual', 'hourly', 'daily', 'weekly')),
  next_run_at timestamptz,
  last_run_at timestamptz,
  competitor_names_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scout_missions_org_ws
  ON public.scout_missions (organization_id, workspace_id, updated_at DESC);

CREATE TRIGGER trg_scout_missions_updated_at
  BEFORE UPDATE ON public.scout_missions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.scout_topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  mission_id uuid NOT NULL REFERENCES public.scout_missions(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 140),
  keywords_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  category text NOT NULL DEFAULT 'market' CHECK (category IN ('market', 'competitor', 'regulatory', 'pricing', 'product', 'supply_chain')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scout_topics_org_mission
  ON public.scout_topics (organization_id, mission_id);

CREATE TRIGGER trg_scout_topics_updated_at
  BEFORE UPDATE ON public.scout_topics
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.scout_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 140),
  source_type text NOT NULL CHECK (source_type IN ('rss_feed', 'json_api', 'gemini_search_grounding', 'manual_verified')),
  endpoint_url text,
  domain text NOT NULL CHECK (char_length(trim(domain)) BETWEEN 2 AND 200),
  trust_tier text NOT NULL DEFAULT 'authorized' CHECK (trust_tier IN ('primary', 'authorized', 'monitored')),
  is_enabled boolean NOT NULL DEFAULT true,
  last_fetched_at timestamptz,
  last_status text NOT NULL DEFAULT 'idle' CHECK (last_status IN ('idle', 'ok', 'error', 'unconfigured')),
  last_error text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scout_sources_org_ws
  ON public.scout_sources (organization_id, workspace_id, is_enabled);

CREATE TRIGGER trg_scout_sources_updated_at
  BEFORE UPDATE ON public.scout_sources
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.scout_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  mission_id uuid REFERENCES public.scout_missions(id) ON DELETE SET NULL,
  topic_id uuid REFERENCES public.scout_topics(id) ON DELETE SET NULL,
  source_id uuid REFERENCES public.scout_sources(id) ON DELETE SET NULL,
  finding_type text NOT NULL CHECK (finding_type IN ('market_intelligence', 'competitor_move', 'regulatory_update', 'pricing_shift', 'product_launch')),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 240),
  summary text NOT NULL CHECK (char_length(trim(summary)) BETWEEN 8 AND 4000),
  competitor_name text,
  source_provider text NOT NULL CHECK (source_provider IN ('rss_feed', 'json_api', 'gemini_search_grounding', 'manual_verified')),
  source_title text NOT NULL,
  source_url text NOT NULL,
  source_domain text NOT NULL,
  published_at timestamptz,
  confidence numeric(4, 3) NOT NULL DEFAULT 0.850 CHECK (confidence >= 0 AND confidence <= 1),
  citations_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scout_findings_org_mission
  ON public.scout_findings (organization_id, mission_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.scout_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  mission_id uuid REFERENCES public.scout_missions(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 220),
  executive_summary text NOT NULL,
  key_takeaways_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  competitor_matrix_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  citations_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  finding_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  generated_by_provider text NOT NULL DEFAULT 'deterministic',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scout_reports_org_ws
  ON public.scout_reports (organization_id, workspace_id, created_at DESC);

-- RLS for Slate Scout
ALTER TABLE public.scout_missions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scout_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scout_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scout_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scout_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS scout_missions_select ON public.scout_missions;
CREATE POLICY scout_missions_select ON public.scout_missions
  FOR SELECT USING (public.has_org_permission(organization_id, 'scout.read'));
DROP POLICY IF EXISTS scout_missions_write ON public.scout_missions;
CREATE POLICY scout_missions_write ON public.scout_missions
  FOR ALL USING (public.has_org_permission(organization_id, 'scout.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'scout.manage'));

DROP POLICY IF EXISTS scout_topics_select ON public.scout_topics;
CREATE POLICY scout_topics_select ON public.scout_topics
  FOR SELECT USING (public.has_org_permission(organization_id, 'scout.read'));
DROP POLICY IF EXISTS scout_topics_write ON public.scout_topics;
CREATE POLICY scout_topics_write ON public.scout_topics
  FOR ALL USING (public.has_org_permission(organization_id, 'scout.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'scout.manage'));

DROP POLICY IF EXISTS scout_sources_select ON public.scout_sources;
CREATE POLICY scout_sources_select ON public.scout_sources
  FOR SELECT USING (public.has_org_permission(organization_id, 'scout.read'));
DROP POLICY IF EXISTS scout_sources_write ON public.scout_sources;
CREATE POLICY scout_sources_write ON public.scout_sources
  FOR ALL USING (public.has_org_permission(organization_id, 'scout.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'scout.manage'));

DROP POLICY IF EXISTS scout_findings_select ON public.scout_findings;
CREATE POLICY scout_findings_select ON public.scout_findings
  FOR SELECT USING (public.has_org_permission(organization_id, 'scout.read'));
DROP POLICY IF EXISTS scout_findings_write ON public.scout_findings;
CREATE POLICY scout_findings_write ON public.scout_findings
  FOR ALL USING (public.has_org_permission(organization_id, 'scout.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'scout.manage'));

DROP POLICY IF EXISTS scout_reports_select ON public.scout_reports;
CREATE POLICY scout_reports_select ON public.scout_reports
  FOR SELECT USING (public.has_org_permission(organization_id, 'scout.read'));
DROP POLICY IF EXISTS scout_reports_write ON public.scout_reports;
CREATE POLICY scout_reports_write ON public.scout_reports
  FOR ALL USING (public.has_org_permission(organization_id, 'scout.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'scout.manage'));

-- ============================================================================
-- 3. SLATE SIGNAL TABLES
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.signal_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 140),
  source_key text NOT NULL CHECK (source_key ~ '^[a-z0-9][a-z0-9_.-]{1,63}$'),
  source_type text NOT NULL CHECK (source_type IN ('webhook', 'api_poll', 'internal_module', 'kpi_threshold', 'manual_ingest')),
  description text,
  is_enabled boolean NOT NULL DEFAULT true,
  last_event_at timestamptz,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, source_key)
);

CREATE INDEX IF NOT EXISTS idx_signal_sources_org_ws
  ON public.signal_sources (organization_id, workspace_id);

CREATE TRIGGER trg_signal_sources_updated_at
  BEFORE UPDATE ON public.signal_sources
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.signal_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  source_id uuid REFERENCES public.signal_sources(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 160),
  description text,
  metric_key text NOT NULL CHECK (char_length(trim(metric_key)) BETWEEN 1 AND 100),
  operator text NOT NULL CHECK (operator IN ('gt', 'gte', 'lt', 'lte', 'eq', 'neq', 'contains', 'pct_change_gt')),
  threshold_value numeric(18, 4),
  threshold_text text,
  priority text NOT NULL DEFAULT 'high' CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  escalation_target text,
  escalation_sla_minutes integer NOT NULL DEFAULT 60 CHECK (escalation_sla_minutes BETWEEN 5 AND 10080),
  is_enabled boolean NOT NULL DEFAULT true,
  last_triggered_at timestamptz,
  trigger_count integer NOT NULL DEFAULT 0 CHECK (trigger_count >= 0),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_rules_org_enabled
  ON public.signal_rules (organization_id, workspace_id, is_enabled);

CREATE TRIGGER trg_signal_rules_updated_at
  BEFORE UPDATE ON public.signal_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.signal_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  source_id uuid NOT NULL REFERENCES public.signal_sources(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (char_length(trim(event_type)) BETWEEN 2 AND 100),
  metric_key text NOT NULL CHECK (char_length(trim(metric_key)) BETWEEN 1 AND 100),
  metric_value numeric(18, 4),
  previous_value numeric(18, 4),
  text_value text,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  evaluated_rules_count integer NOT NULL DEFAULT 0,
  triggered_alerts_count integer NOT NULL DEFAULT 0,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_events_org_occurred
  ON public.signal_events (organization_id, workspace_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.signal_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  source_id uuid REFERENCES public.signal_sources(id) ON DELETE SET NULL,
  rule_id uuid REFERENCES public.signal_rules(id) ON DELETE SET NULL,
  event_id uuid REFERENCES public.signal_events(id) ON DELETE SET NULL,
  origin text NOT NULL CHECK (origin IN ('rule_based', 'ai_observation')),
  priority text NOT NULL CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'escalated', 'resolved')),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 220),
  summary text NOT NULL CHECK (char_length(trim(summary)) BETWEEN 4 AND 3000),
  rule_expression text,
  observed_value text,
  threshold_display text,
  assigned_to_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  assigned_to_name text,
  escalated_to text,
  escalation_level integer NOT NULL DEFAULT 0 CHECK (escalation_level >= 0),
  escalated_at timestamptz,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  resolution_note text,
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_alerts_org_status
  ON public.signal_alerts (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_signal_alerts_updated_at
  BEFORE UPDATE ON public.signal_alerts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.signal_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  alert_id uuid REFERENCES public.signal_alerts(id) ON DELETE CASCADE,
  rule_id uuid REFERENCES public.signal_rules(id) ON DELETE SET NULL,
  event_id uuid REFERENCES public.signal_events(id) ON DELETE SET NULL,
  action_type text NOT NULL CHECK (action_type IN ('event_ingested', 'rule_triggered', 'ai_observation_created', 'assigned', 'acknowledged', 'escalated', 'resolved', 'rule_updated')),
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name text NOT NULL DEFAULT 'System',
  detail text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signal_history_org_created
  ON public.signal_history (organization_id, workspace_id, created_at DESC);

-- RLS for Slate Signal
ALTER TABLE public.signal_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.signal_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS signal_sources_select ON public.signal_sources;
CREATE POLICY signal_sources_select ON public.signal_sources
  FOR SELECT USING (public.has_org_permission(organization_id, 'signal.read'));
DROP POLICY IF EXISTS signal_sources_write ON public.signal_sources;
CREATE POLICY signal_sources_write ON public.signal_sources
  FOR ALL USING (public.has_org_permission(organization_id, 'signal.manage_rules'))
  WITH CHECK (public.has_org_permission(organization_id, 'signal.manage_rules'));

DROP POLICY IF EXISTS signal_rules_select ON public.signal_rules;
CREATE POLICY signal_rules_select ON public.signal_rules
  FOR SELECT USING (public.has_org_permission(organization_id, 'signal.read'));
DROP POLICY IF EXISTS signal_rules_write ON public.signal_rules;
CREATE POLICY signal_rules_write ON public.signal_rules
  FOR ALL USING (public.has_org_permission(organization_id, 'signal.manage_rules'))
  WITH CHECK (public.has_org_permission(organization_id, 'signal.manage_rules'));

DROP POLICY IF EXISTS signal_events_select ON public.signal_events;
CREATE POLICY signal_events_select ON public.signal_events
  FOR SELECT USING (public.has_org_permission(organization_id, 'signal.read'));
DROP POLICY IF EXISTS signal_events_insert ON public.signal_events;
CREATE POLICY signal_events_insert ON public.signal_events
  FOR INSERT WITH CHECK (public.has_org_permission(organization_id, 'signal.manage_rules'));

DROP POLICY IF EXISTS signal_alerts_select ON public.signal_alerts;
CREATE POLICY signal_alerts_select ON public.signal_alerts
  FOR SELECT USING (public.has_org_permission(organization_id, 'signal.read'));
DROP POLICY IF EXISTS signal_alerts_insert ON public.signal_alerts;
CREATE POLICY signal_alerts_insert ON public.signal_alerts
  FOR INSERT WITH CHECK (
    public.has_org_permission(organization_id, 'signal.manage_rules')
    OR public.has_org_permission(organization_id, 'signal.triage')
  );
DROP POLICY IF EXISTS signal_alerts_update ON public.signal_alerts;
CREATE POLICY signal_alerts_update ON public.signal_alerts
  FOR UPDATE USING (public.has_org_permission(organization_id, 'signal.triage'))
  WITH CHECK (public.has_org_permission(organization_id, 'signal.triage'));

DROP POLICY IF EXISTS signal_history_select ON public.signal_history;
CREATE POLICY signal_history_select ON public.signal_history
  FOR SELECT USING (public.has_org_permission(organization_id, 'signal.read'));
DROP POLICY IF EXISTS signal_history_insert ON public.signal_history;
CREATE POLICY signal_history_insert ON public.signal_history
  FOR INSERT WITH CHECK (
    public.has_org_permission(organization_id, 'signal.triage')
    OR public.has_org_permission(organization_id, 'signal.manage_rules')
  );

-- ============================================================================
-- 4. SLATE PULSE TABLES & SQL-BACKED KPI CALCULATION FUNCTION
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.pulse_datasets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 160),
  dataset_key text NOT NULL CHECK (dataset_key ~ '^[a-z0-9][a-z0-9_.-]{1,63}$'),
  description text,
  source_system text NOT NULL DEFAULT 'manual_csv',
  schema_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  row_count integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  validation_status text NOT NULL DEFAULT 'validated' CHECK (validation_status IN ('validated', 'invalid', 'pending')),
  validation_errors_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  checksum_sha256 text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, dataset_key)
);

CREATE INDEX IF NOT EXISTS idx_pulse_datasets_org_ws
  ON public.pulse_datasets (organization_id, workspace_id, updated_at DESC);

CREATE TRIGGER trg_pulse_datasets_updated_at
  BEFORE UPDATE ON public.pulse_datasets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.pulse_dataset_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  dataset_id uuid NOT NULL REFERENCES public.pulse_datasets(id) ON DELETE CASCADE,
  row_index integer NOT NULL CHECK (row_index >= 0),
  period_label text,
  category_label text,
  values_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pulse_dataset_rows_org_ds
  ON public.pulse_dataset_rows (organization_id, dataset_id, row_index);

CREATE TABLE IF NOT EXISTS public.pulse_kpis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  dataset_id uuid NOT NULL REFERENCES public.pulse_datasets(id) ON DELETE CASCADE,
  kpi_key text NOT NULL CHECK (kpi_key ~ '^[a-z0-9][a-z0-9_.-]{1,63}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 160),
  description text,
  aggregation text NOT NULL CHECK (aggregation IN ('sum', 'avg', 'min', 'max', 'count', 'ratio')),
  value_column text NOT NULL CHECK (value_column ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,63}$'),
  denominator_column text CHECK (denominator_column IS NULL OR denominator_column ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,63}$'),
  period_column text CHECK (period_column IS NULL OR period_column ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,63}$'),
  filter_column text CHECK (filter_column IS NULL OR filter_column ~ '^[a-zA-Z_][a-zA-Z0-9_]{0,63}$'),
  filter_value text,
  unit text NOT NULL DEFAULT 'number' CHECK (unit IN ('currency_usd', 'percent', 'number', 'count', 'days')),
  target_value numeric(18, 4),
  direction text NOT NULL DEFAULT 'higher_is_better' CHECK (direction IN ('higher_is_better', 'lower_is_better')),
  sql_formula_display text NOT NULL DEFAULT '',
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, kpi_key)
);

CREATE INDEX IF NOT EXISTS idx_pulse_kpis_org_ws
  ON public.pulse_kpis (organization_id, workspace_id);

CREATE TRIGGER trg_pulse_kpis_updated_at
  BEFORE UPDATE ON public.pulse_kpis
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.pulse_kpi_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  kpi_id uuid NOT NULL REFERENCES public.pulse_kpis(id) ON DELETE CASCADE,
  dataset_id uuid NOT NULL REFERENCES public.pulse_datasets(id) ON DELETE CASCADE,
  period_label text NOT NULL,
  computed_value numeric(18, 4) NOT NULL,
  previous_value numeric(18, 4),
  delta_pct numeric(10, 4),
  row_count integer NOT NULL DEFAULT 0,
  sql_reference text NOT NULL,
  calculation_trace_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  computed_at timestamptz NOT NULL DEFAULT now(),
  is_demo boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_pulse_kpi_snapshots_org_kpi
  ON public.pulse_kpi_snapshots (organization_id, kpi_id, computed_at DESC);

CREATE TABLE IF NOT EXISTS public.pulse_dashboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 160),
  description text,
  layout_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pulse_dashboards_org_ws
  ON public.pulse_dashboards (organization_id, workspace_id);

CREATE TRIGGER trg_pulse_dashboards_updated_at
  BEFORE UPDATE ON public.pulse_dashboards
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.pulse_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  dashboard_id uuid REFERENCES public.pulse_dashboards(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 220),
  summary text NOT NULL,
  metrics_snapshot_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  trend_findings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  calculation_references_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pulse_reports_org_ws
  ON public.pulse_reports (organization_id, workspace_id, created_at DESC);

-- RLS for Slate Pulse
ALTER TABLE public.pulse_datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pulse_dataset_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pulse_kpis ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pulse_kpi_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pulse_dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pulse_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pulse_datasets_select ON public.pulse_datasets;
CREATE POLICY pulse_datasets_select ON public.pulse_datasets
  FOR SELECT USING (public.has_org_permission(organization_id, 'pulse.read'));
DROP POLICY IF EXISTS pulse_datasets_write ON public.pulse_datasets;
CREATE POLICY pulse_datasets_write ON public.pulse_datasets
  FOR ALL USING (public.has_org_permission(organization_id, 'pulse.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'pulse.manage'));

DROP POLICY IF EXISTS pulse_dataset_rows_select ON public.pulse_dataset_rows;
CREATE POLICY pulse_dataset_rows_select ON public.pulse_dataset_rows
  FOR SELECT USING (public.has_org_permission(organization_id, 'pulse.read'));
DROP POLICY IF EXISTS pulse_dataset_rows_write ON public.pulse_dataset_rows;
CREATE POLICY pulse_dataset_rows_write ON public.pulse_dataset_rows
  FOR ALL USING (public.has_org_permission(organization_id, 'pulse.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'pulse.manage'));

DROP POLICY IF EXISTS pulse_kpis_select ON public.pulse_kpis;
CREATE POLICY pulse_kpis_select ON public.pulse_kpis
  FOR SELECT USING (public.has_org_permission(organization_id, 'pulse.read'));
DROP POLICY IF EXISTS pulse_kpis_write ON public.pulse_kpis;
CREATE POLICY pulse_kpis_write ON public.pulse_kpis
  FOR ALL USING (public.has_org_permission(organization_id, 'pulse.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'pulse.manage'));

DROP POLICY IF EXISTS pulse_kpi_snapshots_select ON public.pulse_kpi_snapshots;
CREATE POLICY pulse_kpi_snapshots_select ON public.pulse_kpi_snapshots
  FOR SELECT USING (public.has_org_permission(organization_id, 'pulse.read'));
DROP POLICY IF EXISTS pulse_kpi_snapshots_write ON public.pulse_kpi_snapshots;
CREATE POLICY pulse_kpi_snapshots_write ON public.pulse_kpi_snapshots
  FOR ALL USING (public.has_org_permission(organization_id, 'pulse.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'pulse.manage'));

DROP POLICY IF EXISTS pulse_dashboards_select ON public.pulse_dashboards;
CREATE POLICY pulse_dashboards_select ON public.pulse_dashboards
  FOR SELECT USING (public.has_org_permission(organization_id, 'pulse.read'));
DROP POLICY IF EXISTS pulse_dashboards_write ON public.pulse_dashboards;
CREATE POLICY pulse_dashboards_write ON public.pulse_dashboards
  FOR ALL USING (public.has_org_permission(organization_id, 'pulse.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'pulse.manage'));

DROP POLICY IF EXISTS pulse_reports_select ON public.pulse_reports;
CREATE POLICY pulse_reports_select ON public.pulse_reports
  FOR SELECT USING (public.has_org_permission(organization_id, 'pulse.read'));
DROP POLICY IF EXISTS pulse_reports_write ON public.pulse_reports;
CREATE POLICY pulse_reports_write ON public.pulse_reports
  FOR ALL USING (public.has_org_permission(organization_id, 'pulse.manage'))
  WITH CHECK (public.has_org_permission(organization_id, 'pulse.manage'));

-- ============================================================================
-- 5. PARAMETERIZED SQL-BACKED KPI AGGREGATION RPC (SECURITY INVOKER)
--    Computes deterministic SQL aggregates directly over validated JSONB rows
--    strictly inside the caller's RLS-enforced organization boundary.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.compute_pulse_kpi_snapshot(
  p_organization_id uuid,
  p_kpi_id uuid,
  p_period_label text DEFAULT NULL
)
RETURNS TABLE (
  computed_value numeric,
  row_count integer,
  sql_reference text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_kpi public.pulse_kpis%ROWTYPE;
  v_val numeric := 0;
  v_cnt integer := 0;
  v_num numeric := 0;
  v_den numeric := 0;
  v_sql_ref text;
BEGIN
  IF NOT public.has_org_permission(p_organization_id, 'pulse.read') THEN
    RAISE EXCEPTION 'Forbidden: missing pulse.read permission';
  END IF;

  SELECT * INTO v_kpi
  FROM public.pulse_kpis
  WHERE id = p_kpi_id AND organization_id = p_organization_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'KPI not found in organization';
  END IF;

  IF v_kpi.aggregation = 'sum' THEN
    SELECT COALESCE(SUM((r.values_json ->> v_kpi.value_column)::numeric), 0), COUNT(*)::integer
    INTO v_val, v_cnt
    FROM public.pulse_dataset_rows r
    WHERE r.organization_id = p_organization_id
      AND r.dataset_id = v_kpi.dataset_id
      AND (p_period_label IS NULL OR r.period_label = p_period_label)
      AND (v_kpi.filter_column IS NULL OR (r.values_json ->> v_kpi.filter_column) = v_kpi.filter_value)
      AND (r.values_json ->> v_kpi.value_column) ~ '^-?[0-9]+(\.[0-9]+)?$';
    v_sql_ref := format('SELECT SUM((values_json->>%L)::numeric) FROM pulse_dataset_rows WHERE dataset_id = %L', v_kpi.value_column, v_kpi.dataset_id);
  ELSIF v_kpi.aggregation = 'avg' THEN
    SELECT COALESCE(AVG((r.values_json ->> v_kpi.value_column)::numeric), 0), COUNT(*)::integer
    INTO v_val, v_cnt
    FROM public.pulse_dataset_rows r
    WHERE r.organization_id = p_organization_id
      AND r.dataset_id = v_kpi.dataset_id
      AND (p_period_label IS NULL OR r.period_label = p_period_label)
      AND (v_kpi.filter_column IS NULL OR (r.values_json ->> v_kpi.filter_column) = v_kpi.filter_value)
      AND (r.values_json ->> v_kpi.value_column) ~ '^-?[0-9]+(\.[0-9]+)?$';
    v_sql_ref := format('SELECT AVG((values_json->>%L)::numeric) FROM pulse_dataset_rows WHERE dataset_id = %L', v_kpi.value_column, v_kpi.dataset_id);
  ELSIF v_kpi.aggregation = 'min' THEN
    SELECT COALESCE(MIN((r.values_json ->> v_kpi.value_column)::numeric), 0), COUNT(*)::integer
    INTO v_val, v_cnt
    FROM public.pulse_dataset_rows r
    WHERE r.organization_id = p_organization_id
      AND r.dataset_id = v_kpi.dataset_id
      AND (p_period_label IS NULL OR r.period_label = p_period_label)
      AND (v_kpi.filter_column IS NULL OR (r.values_json ->> v_kpi.filter_column) = v_kpi.filter_value)
      AND (r.values_json ->> v_kpi.value_column) ~ '^-?[0-9]+(\.[0-9]+)?$';
    v_sql_ref := format('SELECT MIN((values_json->>%L)::numeric) FROM pulse_dataset_rows WHERE dataset_id = %L', v_kpi.value_column, v_kpi.dataset_id);
  ELSIF v_kpi.aggregation = 'max' THEN
    SELECT COALESCE(MAX((r.values_json ->> v_kpi.value_column)::numeric), 0), COUNT(*)::integer
    INTO v_val, v_cnt
    FROM public.pulse_dataset_rows r
    WHERE r.organization_id = p_organization_id
      AND r.dataset_id = v_kpi.dataset_id
      AND (p_period_label IS NULL OR r.period_label = p_period_label)
      AND (v_kpi.filter_column IS NULL OR (r.values_json ->> v_kpi.filter_column) = v_kpi.filter_value)
      AND (r.values_json ->> v_kpi.value_column) ~ '^-?[0-9]+(\.[0-9]+)?$';
    v_sql_ref := format('SELECT MAX((values_json->>%L)::numeric) FROM pulse_dataset_rows WHERE dataset_id = %L', v_kpi.value_column, v_kpi.dataset_id);
  ELSIF v_kpi.aggregation = 'count' THEN
    SELECT COUNT(*)::numeric, COUNT(*)::integer
    INTO v_val, v_cnt
    FROM public.pulse_dataset_rows r
    WHERE r.organization_id = p_organization_id
      AND r.dataset_id = v_kpi.dataset_id
      AND (p_period_label IS NULL OR r.period_label = p_period_label)
      AND (v_kpi.filter_column IS NULL OR (r.values_json ->> v_kpi.filter_column) = v_kpi.filter_value);
    v_sql_ref := format('SELECT COUNT(*) FROM pulse_dataset_rows WHERE dataset_id = %L', v_kpi.dataset_id);
  ELSIF v_kpi.aggregation = 'ratio' THEN
    SELECT
      COALESCE(SUM((r.values_json ->> v_kpi.value_column)::numeric), 0),
      COALESCE(SUM((r.values_json ->> v_kpi.denominator_column)::numeric), 0),
      COUNT(*)::integer
    INTO v_num, v_den, v_cnt
    FROM public.pulse_dataset_rows r
    WHERE r.organization_id = p_organization_id
      AND r.dataset_id = v_kpi.dataset_id
      AND (p_period_label IS NULL OR r.period_label = p_period_label)
      AND (v_kpi.filter_column IS NULL OR (r.values_json ->> v_kpi.filter_column) = v_kpi.filter_value)
      AND (r.values_json ->> v_kpi.value_column) ~ '^-?[0-9]+(\.[0-9]+)?$'
      AND (r.values_json ->> v_kpi.denominator_column) ~ '^-?[0-9]+(\.[0-9]+)?$';
    IF v_den <> 0 THEN
      v_val := ROUND((v_num / v_den) * CASE WHEN v_kpi.unit = 'percent' THEN 100 ELSE 1 END, 4);
    ELSE
      v_val := 0;
    END IF;
    v_sql_ref := format('SELECT SUM((values_json->>%L)::numeric) / NULLIF(SUM((values_json->>%L)::numeric), 0) FROM pulse_dataset_rows WHERE dataset_id = %L', v_kpi.value_column, v_kpi.denominator_column, v_kpi.dataset_id);
  END IF;

  RETURN QUERY SELECT ROUND(v_val, 4), v_cnt, v_sql_ref;
END;
$$;
