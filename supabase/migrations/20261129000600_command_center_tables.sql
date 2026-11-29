-- ============================================================================
-- Migration 0006: Tenant-Aware Command Center Tables, RLS & Dev Demo Data RPCs
-- Tables: command_briefings, business_activities, approval_requests,
--         workspace_workflows, priority_alerts, workspace_documents,
--         research_discoveries, business_metrics, workspace_tasks,
--         user_notifications
-- Every tenant row carries organization_id, workspace_id, and explicit is_demo flag.
-- ============================================================================

-- 1. command_briefings
CREATE TABLE public.command_briefings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  briefing_date date NOT NULL DEFAULT current_date,
  headline text NOT NULL CHECK (char_length(trim(headline)) BETWEEN 3 AND 200),
  summary text NOT NULL,
  highlights jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_demo boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT command_briefings_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_command_briefings_org_ws_date
  ON public.command_briefings (organization_id, workspace_id, briefing_date DESC);

CREATE TRIGGER trg_command_briefings_updated_at
  BEFORE UPDATE ON public.command_briefings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. business_activities (covers both business activity & AI agent activity)
CREATE TABLE public.business_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'agent', 'workflow', 'system')),
  actor_name text NOT NULL,
  module text NOT NULL CHECK (module IN ('vault', 'scout', 'signal', 'pulse', 'flow', 'verify', 'agents', 'core')),
  action_title text NOT NULL,
  detail text,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'running', 'attention', 'failed')),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_activities_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_business_activities_org_ws_created
  ON public.business_activities (organization_id, workspace_id, created_at DESC);
CREATE INDEX idx_business_activities_actor_type
  ON public.business_activities (organization_id, workspace_id, actor_type, created_at DESC);

-- 3. approval_requests
CREATE TABLE public.approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  title text NOT NULL,
  module text NOT NULL CHECK (module IN ('vault', 'scout', 'signal', 'pulse', 'flow', 'verify', 'agents')),
  requested_by_name text NOT NULL,
  summary text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT approval_requests_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_approval_requests_org_ws_status
  ON public.approval_requests (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_approval_requests_updated_at
  BEFORE UPDATE ON public.approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. workspace_workflows
CREATE TABLE public.workspace_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  trigger_label text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'draft')),
  runs_today integer NOT NULL DEFAULT 0 CHECK (runs_today >= 0),
  success_rate numeric(5,2) NOT NULL DEFAULT 100.00 CHECK (success_rate BETWEEN 0 AND 100),
  last_run_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_workflows_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_workspace_workflows_org_ws
  ON public.workspace_workflows (organization_id, workspace_id, status);

CREATE TRIGGER trg_workspace_workflows_updated_at
  BEFORE UPDATE ON public.workspace_workflows
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5. priority_alerts
CREATE TABLE public.priority_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  title text NOT NULL,
  source_module text NOT NULL CHECK (source_module IN ('signal', 'scout', 'verify', 'vault', 'flow')),
  severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  summary text NOT NULL,
  acknowledged_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT priority_alerts_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_priority_alerts_org_ws_status
  ON public.priority_alerts (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_priority_alerts_updated_at
  BEFORE UPDATE ON public.priority_alerts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 6. workspace_documents
CREATE TABLE public.workspace_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  title text NOT NULL,
  collection_name text NOT NULL DEFAULT 'General',
  file_type text NOT NULL DEFAULT 'PDF',
  status text NOT NULL DEFAULT 'indexed' CHECK (status IN ('indexed', 'processing', 'draft')),
  updated_by_name text NOT NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_documents_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_workspace_documents_org_ws_updated
  ON public.workspace_documents (organization_id, workspace_id, updated_at DESC);

CREATE TRIGGER trg_workspace_documents_updated_at
  BEFORE UPDATE ON public.workspace_documents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 7. research_discoveries
CREATE TABLE public.research_discoveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  title text NOT NULL,
  source_domain text NOT NULL,
  category text NOT NULL,
  summary text NOT NULL,
  confidence numeric(4,2) NOT NULL DEFAULT 0.85 CHECK (confidence BETWEEN 0 AND 1),
  is_demo boolean NOT NULL DEFAULT false,
  discovered_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT research_discoveries_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_research_discoveries_org_ws_time
  ON public.research_discoveries (organization_id, workspace_id, discovered_at DESC);

-- 8. business_metrics
CREATE TABLE public.business_metrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  metric_key text NOT NULL,
  label text NOT NULL,
  value_display text NOT NULL,
  delta_label text NOT NULL,
  delta_direction text NOT NULL DEFAULT 'neutral' CHECK (delta_direction IN ('up', 'down', 'neutral')),
  period_label text NOT NULL DEFAULT 'Last 30 days',
  is_demo boolean NOT NULL DEFAULT false,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_metrics_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT business_metrics_unique_key UNIQUE (organization_id, workspace_id, metric_key)
);

CREATE INDEX idx_business_metrics_org_ws
  ON public.business_metrics (organization_id, workspace_id);

-- 9. workspace_tasks
CREATE TABLE public.workspace_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 180),
  module text NOT NULL DEFAULT 'core',
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed')),
  due_date date,
  assignee_name text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_tasks_ws_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_workspace_tasks_org_ws_status
  ON public.workspace_tasks (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_workspace_tasks_updated_at
  BEFORE UPDATE ON public.workspace_tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 10. user_notifications
CREATE TABLE public.user_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  module text NOT NULL DEFAULT 'core',
  read_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_notifications_user_org_created
  ON public.user_notifications (user_id, organization_id, created_at DESC);

-- ============================================================================
-- Enable Row Level Security on ALL 10 New Tables
-- ============================================================================
ALTER TABLE public.command_briefings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.priority_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_discoveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;

-- Tenant-scoped SELECT policies
CREATE POLICY "command_briefings_select_org_member"
  ON public.command_briefings FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "business_activities_select_org_member"
  ON public.business_activities FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "approval_requests_select_org_member"
  ON public.approval_requests FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "approval_requests_update_decider"
  ON public.approval_requests FOR UPDATE TO authenticated
  USING (private.has_org_permission(organization_id, 'verify.decide'))
  WITH CHECK (private.has_org_permission(organization_id, 'verify.decide'));

CREATE POLICY "workspace_workflows_select_org_member"
  ON public.workspace_workflows FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "priority_alerts_select_org_member"
  ON public.priority_alerts FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "priority_alerts_update_triager"
  ON public.priority_alerts FOR UPDATE TO authenticated
  USING (private.has_org_permission(organization_id, 'signal.triage'))
  WITH CHECK (private.has_org_permission(organization_id, 'signal.triage'));

CREATE POLICY "workspace_documents_select_org_member"
  ON public.workspace_documents FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "research_discoveries_select_org_member"
  ON public.research_discoveries FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "business_metrics_select_org_member"
  ON public.business_metrics FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "workspace_tasks_select_org_member"
  ON public.workspace_tasks FOR SELECT TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "workspace_tasks_insert_contributor"
  ON public.workspace_tasks FOR INSERT TO authenticated
  WITH CHECK (
    private.has_org_role(organization_id, ARRAY['owner', 'admin', 'analyst', 'member'])
    AND (created_by IS NULL OR created_by = auth.uid())
  );

CREATE POLICY "workspace_tasks_update_contributor"
  ON public.workspace_tasks FOR UPDATE TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin', 'analyst', 'member']))
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin', 'analyst', 'member']));

CREATE POLICY "user_notifications_select_own"
  ON public.user_notifications FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "user_notifications_update_own"
  ON public.user_notifications FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND organization_id IN (SELECT private.user_org_ids()))
  WITH CHECK (user_id = auth.uid() AND organization_id IN (SELECT private.user_org_ids()));

-- ============================================================================
-- Trusted Development Demo Data RPCs (is_demo = true on every seeded record)
-- Restricted strictly to org owners/admins (org.manage permission).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.seed_development_demo_data(
  p_organization_id uuid,
  p_workspace_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.has_org_permission(p_organization_id, 'org.manage') THEN
    RAISE EXCEPTION 'Forbidden: only owners or admins can load development demo data' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.workspaces w
    WHERE w.id = p_workspace_id
      AND w.organization_id = p_organization_id
      AND w.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Workspace does not belong to organization' USING ERRCODE = '23503';
  END IF;

  -- Clear existing demo rows for this workspace first to stay idempotent
  DELETE FROM public.command_briefings WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.business_activities WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.approval_requests WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.workspace_workflows WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.priority_alerts WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.workspace_documents WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.research_discoveries WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.business_metrics WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.workspace_tasks WHERE organization_id = p_organization_id AND workspace_id = p_workspace_id AND is_demo = true;
  DELETE FROM public.user_notifications WHERE organization_id = p_organization_id AND user_id = v_user_id AND is_demo = true;

  INSERT INTO public.command_briefings (organization_id, workspace_id, briefing_date, headline, summary, highlights, is_demo, created_by)
  VALUES (
    p_organization_id,
    p_workspace_id,
    current_date,
    'EU AI compliance disclosures and supplier pricing shifts require analyst review',
    'Three external regulatory updates surfaced overnight across monitored sources while Vault ingestion completed for Q4 vendor contracts. Two verification gates are awaiting sign-off before weekly executive distribution.',
    '["Supplier tier-2 component lead times widened by 14% across APAC hubs", "Two Slate Verify citation audits reached 94% confidence and await final sign-off", "Slate Flow automated 18 scheduled intelligence runs with zero failed steps"]'::jsonb,
    true,
    v_user_id
  );

  INSERT INTO public.business_metrics (organization_id, workspace_id, metric_key, label, value_display, delta_label, delta_direction, period_label, is_demo)
  VALUES
    (p_organization_id, p_workspace_id, 'verified_claims_rate', 'Verified citation rate', '96.4%', '+2.1% vs prior 30d', 'up', 'Last 30 days', true),
    (p_organization_id, p_workspace_id, 'vault_indexed_docs', 'Indexed Vault documents', '1,284', '+48 this week', 'up', 'Current workspace', true),
    (p_organization_id, p_workspace_id, 'median_signal_triage', 'Median signal triage', '18 min', '-6 min faster', 'up', 'Last 14 days', true),
    (p_organization_id, p_workspace_id, 'active_flow_runs', 'Automated workflow runs', '342', '99.1% completion', 'neutral', 'Last 7 days', true)
  ON CONFLICT (organization_id, workspace_id, metric_key) DO UPDATE
    SET value_display = EXCLUDED.value_display,
        delta_label = EXCLUDED.delta_label,
        is_demo = true;

  INSERT INTO public.approval_requests (organization_id, workspace_id, title, module, requested_by_name, summary, status, is_demo)
  VALUES
    (p_organization_id, p_workspace_id, 'Publish Q4 Competitive Landscape Brief', 'verify', 'Scout Synthesis Agent', '12 extracted claims matched against Vault contracts; 1 pricing claim requires analyst sign-off.', 'pending', true),
    (p_organization_id, p_workspace_id, 'Enable Outbound Webhook for Critical Signals', 'flow', 'Operations Automation', 'Workflow requests permission to dispatch signed payloads to ERP incident channel.', 'pending', true),
    (p_organization_id, p_workspace_id, 'Promote Regulatory Memo to Executive Digest', 'pulse', 'Compliance Review Queue', 'Verified EU AI Act Annex III summary prepared for Monday leadership briefing.', 'pending', true);

  INSERT INTO public.priority_alerts (organization_id, workspace_id, title, source_module, severity, status, summary, is_demo)
  VALUES
    (p_organization_id, p_workspace_id, 'Key semiconductor vendor revised SLA force-majeure terms', 'signal', 'critical', 'open', 'Detected clause delta between 2025 MSA and newly ingested renewal addendum.', true),
    (p_organization_id, p_workspace_id, 'Competitor announced enterprise SOC 2 Type II pricing tier', 'scout', 'high', 'open', 'Captured from public pricing page monitor; overlaps 3 active renewal accounts.', true),
    (p_organization_id, p_workspace_id, 'Unverified statistic flagged in draft investor brief', 'verify', 'medium', 'open', 'Claimed 38% market share figure lacks matching primary citation in Slate Vault.', true);

  INSERT INTO public.workspace_workflows (organization_id, workspace_id, name, trigger_label, status, runs_today, success_rate, last_run_at, is_demo)
  VALUES
    (p_organization_id, p_workspace_id, 'Regulatory Filing Monitor -> Vault Index', 'Schedule · Every 6h', 'active', 4, 100.00, now() - interval '42 minutes', true),
    (p_organization_id, p_workspace_id, 'High-Severity Signal -> Verify Gate -> Digest', 'Event · Signal Critical', 'active', 7, 98.40, now() - interval '18 minutes', true),
    (p_organization_id, p_workspace_id, 'Vendor Contract Upload -> Clause Risk Audit', 'Event · Vault Indexed', 'active', 12, 99.20, now() - interval '9 minutes', true);

  INSERT INTO public.business_activities (organization_id, workspace_id, actor_type, actor_name, module, action_title, detail, status, is_demo, created_at)
  VALUES
    (p_organization_id, p_workspace_id, 'agent', 'Vault Ingestion Agent', 'vault', 'Indexed 42 semantic chunks from Q4 Supplier Addendum.pdf', 'Embeddings stored and linked to Procurement collection.', 'completed', true, now() - interval '14 minutes'),
    (p_organization_id, p_workspace_id, 'agent', 'Scout Horizon Agent', 'scout', 'Captured 5 new regulatory disclosures across EMEA feeds', 'Ranked 2 disclosures above 0.85 relevance threshold.', 'completed', true, now() - interval '35 minutes'),
    (p_organization_id, p_workspace_id, 'agent', 'Verify Citation Auditor', 'verify', 'Cross-checked 14 claims in Weekly Market Brief', '13 supported by primary Vault sources; 1 escalated for human review.', 'attention', true, now() - interval '55 minutes'),
    (p_organization_id, p_workspace_id, 'workflow', 'Contract Risk Pipeline', 'flow', 'Completed automated clause comparison run #418', 'Flagged 1 renewal deviation and routed alert to Signal.', 'completed', true, now() - interval '1 hour'),
    (p_organization_id, p_workspace_id, 'user', 'Workspace Lead', 'pulse', 'Published Weekly Intelligence Pulse digest', 'Shared internally with executive leadership viewers.', 'completed', true, now() - interval '3 hours');

  INSERT INTO public.workspace_documents (organization_id, workspace_id, title, collection_name, file_type, status, updated_by_name, is_demo, updated_at)
  VALUES
    (p_organization_id, p_workspace_id, 'Q4 Supplier Renewal Addendum.pdf', 'Procurement', 'PDF', 'indexed', 'Vault Ingestion Agent', true, now() - interval '14 minutes'),
    (p_organization_id, p_workspace_id, 'EU AI Act Governance Checklist v2.docx', 'Compliance', 'DOCX', 'indexed', 'Legal Operations', true, now() - interval '2 hours'),
    (p_organization_id, p_workspace_id, 'APAC Logistics Lead-Time Dataset.csv', 'Supply Chain', 'CSV', 'indexed', 'Market Analytics', true, now() - interval '5 hours'),
    (p_organization_id, p_workspace_id, 'Enterprise Pricing Benchmark Notes.md', 'Strategy', 'MD', 'processing', 'Scout Brief Promotion', true, now() - interval '25 minutes');

  INSERT INTO public.research_discoveries (organization_id, workspace_id, title, source_domain, category, summary, confidence, is_demo, discovered_at)
  VALUES
    (p_organization_id, p_workspace_id, 'Updated EU AI transparency guidance for enterprise SaaS', 'digital-strategy.ec.europa.eu', 'Regulatory', 'Clarifies documentation obligations for multi-tenant AI deployments handling customer corpora.', 0.94, true, now() - interval '48 minutes'),
    (p_organization_id, p_workspace_id, 'Tier-1 cloud GPU spot capacity tightening in Q1 forecasts', 'semianalysis.com', 'Infrastructure', 'Industry analysts project 11-15% longer provisioning windows for dedicated inference clusters.', 0.87, true, now() - interval '2 hours'),
    (p_organization_id, p_workspace_id, 'Peer vendor introduces automated procurement audit module', 'techcrunch.com', 'Competitive', 'Bundled compliance verification feature positioned for mid-market financial institutions.', 0.91, true, now() - interval '4 hours');

  INSERT INTO public.workspace_tasks (organization_id, workspace_id, title, module, priority, status, due_date, assignee_name, created_by, is_demo)
  VALUES
    (p_organization_id, p_workspace_id, 'Review force-majeure SLA variance with legal counsel', 'signal', 'high', 'open', current_date + 1, 'Workspace Owner', v_user_id, true),
    (p_organization_id, p_workspace_id, 'Approve Q4 Competitive Landscape Brief citations', 'verify', 'high', 'in_progress', current_date + 2, 'Lead Analyst', v_user_id, true),
    (p_organization_id, p_workspace_id, 'Connect quarterly procurement PDFs to Slate Vault', 'vault', 'medium', 'open', current_date + 4, 'Operations Team', v_user_id, true);

  INSERT INTO public.user_notifications (organization_id, user_id, title, body, module, is_demo, created_at)
  VALUES
    (p_organization_id, v_user_id, 'Approval requested in Slate Verify', 'Q4 Competitive Landscape Brief has 1 claim waiting for analyst decision.', 'verify', true, now() - interval '20 minutes'),
    (p_organization_id, v_user_id, 'Critical signal detected', 'Semiconductor vendor revised SLA force-majeure language.', 'signal', true, now() - interval '1 hour');

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_development_demo_data(
  p_organization_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.has_org_permission(p_organization_id, 'org.manage') THEN
    RAISE EXCEPTION 'Forbidden: only owners or admins can clear development demo data' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.command_briefings WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.business_activities WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.approval_requests WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.workspace_workflows WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.priority_alerts WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.workspace_documents WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.research_discoveries WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.business_metrics WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.workspace_tasks WHERE organization_id = p_organization_id AND is_demo = true;
  DELETE FROM public.user_notifications WHERE organization_id = p_organization_id AND is_demo = true;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_development_demo_data(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.seed_development_demo_data(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.clear_development_demo_data(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.clear_development_demo_data(uuid) TO authenticated, service_role;
