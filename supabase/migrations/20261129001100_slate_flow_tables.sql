-- ============================================================================
-- Migration 0011: Slate Flow — Versioned Structured Workflows, Async Step
-- Worker Execution State, Idempotency & Human Approval Gates
-- Tables:
--   flow_workflows
--   flow_workflow_versions
--   flow_runs
--   flow_run_steps
--   flow_approvals
--
-- Security & Reliability Invariants:
-- - Every table is tenant-scoped via composite FK (workspace_id, organization_id).
-- - Runs execute against immutable published workflow version snapshots.
-- - Duplicate execution prevention enforced at DB level via
--   UNIQUE (organization_id, workflow_id, idempotency_key) on flow_runs.
-- - Step-level idempotency enforced via UNIQUE (run_id, node_id) on flow_run_steps.
-- - Human approval decisions require `verify.decide` or `org.manage`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. flow_workflows
-- ----------------------------------------------------------------------------
CREATE TABLE public.flow_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_-]{2,80}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 140),
  description text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'operations' CHECK (
    category IN ('document_processing', 'verification', 'operations', 'finance', 'monitoring', 'reporting')
  ),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  current_draft_version integer NOT NULL DEFAULT 1 CHECK (current_draft_version >= 1),
  published_version integer CHECK (published_version IS NULL OR published_version >= 1),
  published_version_id uuid,
  template_key text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT flow_workflows_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT flow_workflows_ws_key_unique UNIQUE (workspace_id, key)
);

CREATE INDEX idx_flow_workflows_org_ws
  ON public.flow_workflows (organization_id, workspace_id, updated_at DESC);

CREATE TRIGGER trg_flow_workflows_set_updated_at
  BEFORE UPDATE ON public.flow_workflows
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.flow_workflows ENABLE ROW LEVEL SECURITY;

CREATE POLICY flow_workflows_select_member ON public.flow_workflows
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY flow_workflows_insert_manager ON public.flow_workflows
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY flow_workflows_update_manager ON public.flow_workflows
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

-- ----------------------------------------------------------------------------
-- 2. flow_workflow_versions
-- ----------------------------------------------------------------------------
CREATE TABLE public.flow_workflow_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES public.flow_workflows(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  graph_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  change_note text,
  published_at timestamptz,
  published_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT flow_workflow_versions_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT flow_workflow_versions_wf_ver_unique UNIQUE (workflow_id, version_number)
);

CREATE INDEX idx_flow_workflow_versions_wf
  ON public.flow_workflow_versions (workflow_id, version_number DESC);

ALTER TABLE public.flow_workflow_versions ENABLE ROW LEVEL SECURITY;

CREATE POLICY flow_workflow_versions_select_member ON public.flow_workflow_versions
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY flow_workflow_versions_insert_manager ON public.flow_workflow_versions
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY flow_workflow_versions_update_manager ON public.flow_workflow_versions
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

-- ----------------------------------------------------------------------------
-- 3. flow_runs (DB-enforced Idempotency per Org + Workflow + Key)
-- ----------------------------------------------------------------------------
CREATE TABLE public.flow_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES public.flow_workflows(id) ON DELETE CASCADE,
  workflow_version_id uuid NOT NULL REFERENCES public.flow_workflow_versions(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(trim(idempotency_key)) BETWEEN 3 AND 160),
  trigger_type text NOT NULL CHECK (trigger_type IN ('manual_trigger', 'document_uploaded_trigger')),
  trigger_payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  context_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled')
  ),
  current_node_id text,
  pending_approval_id uuid,
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  max_retries integer NOT NULL DEFAULT 3 CHECK (max_retries BETWEEN 0 AND 10),
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  triggered_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  triggered_by_name text NOT NULL DEFAULT 'Workspace Member',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT flow_runs_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT flow_runs_idempotency_unique UNIQUE (organization_id, workflow_id, idempotency_key)
);

CREATE INDEX idx_flow_runs_org_ws_status
  ON public.flow_runs (organization_id, workspace_id, status, created_at DESC);

CREATE INDEX idx_flow_runs_workflow_created
  ON public.flow_runs (workflow_id, created_at DESC);

CREATE TRIGGER trg_flow_runs_set_updated_at
  BEFORE UPDATE ON public.flow_runs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.flow_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY flow_runs_select_member ON public.flow_runs
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY flow_runs_insert_runner ON public.flow_runs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY flow_runs_update_authorized ON public.flow_runs
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      triggered_by = auth.uid()
      OR public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 4. flow_run_steps (Step-level Idempotency via UNIQUE (run_id, node_id))
-- ----------------------------------------------------------------------------
CREATE TABLE public.flow_run_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.flow_runs(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES public.flow_workflows(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  node_id text NOT NULL,
  node_type text NOT NULL CHECK (node_type IN ('trigger', 'action', 'condition', 'approval')),
  node_label text NOT NULL,
  sequence_number integer NOT NULL CHECK (sequence_number >= 1),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'running', 'retrying', 'waiting_approval', 'completed', 'failed', 'skipped')
  ),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  idempotency_token text NOT NULL,
  input_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_json jsonb,
  branch_taken text,
  error_message text,
  next_retry_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT flow_run_steps_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT flow_run_steps_run_node_unique UNIQUE (run_id, node_id)
);

CREATE INDEX idx_flow_run_steps_run_seq
  ON public.flow_run_steps (run_id, sequence_number ASC);

CREATE TRIGGER trg_flow_run_steps_set_updated_at
  BEFORE UPDATE ON public.flow_run_steps
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.flow_run_steps ENABLE ROW LEVEL SECURITY;

CREATE POLICY flow_run_steps_select_member ON public.flow_run_steps
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY flow_run_steps_insert_runner ON public.flow_run_steps
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY flow_run_steps_update_runner ON public.flow_run_steps
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 5. flow_approvals (Human Approval Gate Records — requires verify.decide)
-- ----------------------------------------------------------------------------
CREATE TABLE public.flow_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.flow_runs(id) ON DELETE CASCADE,
  step_id uuid NOT NULL REFERENCES public.flow_run_steps(id) ON DELETE CASCADE,
  workflow_id uuid NOT NULL REFERENCES public.flow_workflows(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  node_id text NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 220),
  summary text NOT NULL,
  required_permission text NOT NULL DEFAULT 'verify.decide',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_by_name text NOT NULL DEFAULT 'Slate Flow Worker',
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_by_name text,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT flow_approvals_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT flow_approvals_step_unique UNIQUE (step_id)
);

CREATE INDEX idx_flow_approvals_org_ws_status
  ON public.flow_approvals (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_flow_approvals_set_updated_at
  BEFORE UPDATE ON public.flow_approvals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.flow_approvals ENABLE ROW LEVEL SECURITY;

CREATE POLICY flow_approvals_select_member ON public.flow_approvals
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.read')
      OR public.has_org_permission(organization_id, 'verify.read')
    )
  );

CREATE POLICY flow_approvals_insert_runner ON public.flow_approvals
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY flow_approvals_update_decider ON public.flow_approvals
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );
