-- ============================================================================
-- Migration 0009: Slate Verify — Templates, Verification Rules, Jobs,
-- Findings, Human Review Decisions & Immutable Audit History
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. verify_templates
-- ----------------------------------------------------------------------------
CREATE TABLE public.verify_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_-]{2,62}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  description text NOT NULL,
  source_doc_label text NOT NULL DEFAULT 'Invoice',
  target_doc_label text NOT NULL DEFAULT 'Purchase Order',
  schema_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  rules_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_system_default boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT verify_templates_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT verify_templates_ws_key_unique UNIQUE (workspace_id, key)
);

CREATE INDEX idx_verify_templates_org_ws
  ON public.verify_templates (organization_id, workspace_id, created_at ASC);

CREATE TRIGGER trg_verify_templates_set_updated_at
  BEFORE UPDATE ON public.verify_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.verify_templates ENABLE ROW LEVEL SECURITY;

CREATE POLICY verify_templates_select_member ON public.verify_templates
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'verify.read')
  );

CREATE POLICY verify_templates_insert_authorized ON public.verify_templates
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.manage_policies')
      OR public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY verify_templates_update_authorized ON public.verify_templates
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.manage_policies')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.manage_policies')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

-- ----------------------------------------------------------------------------
-- 2. verify_jobs
-- ----------------------------------------------------------------------------
CREATE TABLE public.verify_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  template_id uuid REFERENCES public.verify_templates(id) ON DELETE SET NULL,
  template_key text NOT NULL DEFAULT 'invoice_vs_po_v1',
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 220),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN (
      'queued',
      'extracting',
      'comparing',
      'needs_human_review',
      'approved',
      'rejected',
      'failed'
    )
  ),
  source_document_id uuid REFERENCES public.vault_documents(id) ON DELETE SET NULL,
  target_document_id uuid REFERENCES public.vault_documents(id) ON DELETE SET NULL,
  source_document_title text NOT NULL,
  target_document_title text NOT NULL,
  source_extracted_json jsonb,
  target_extracted_json jsonb,
  overall_result text NOT NULL DEFAULT 'pending' CHECK (
    overall_result IN ('pending', 'passed', 'passed_with_warnings', 'discrepancies_found', 'failed')
  ),
  requires_human_review boolean NOT NULL DEFAULT true,
  review_reason text,
  ai_model_id text,
  ai_confidence_summary numeric(4, 3) CHECK (
    ai_confidence_summary IS NULL OR (ai_confidence_summary >= 0 AND ai_confidence_summary <= 1)
  ),
  finding_counts_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  review_notes text,
  error_message text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT verify_jobs_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_verify_jobs_org_ws_status
  ON public.verify_jobs (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_verify_jobs_set_updated_at
  BEFORE UPDATE ON public.verify_jobs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.verify_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY verify_jobs_select_member ON public.verify_jobs
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'verify.read')
  );

CREATE POLICY verify_jobs_insert_member ON public.verify_jobs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'vault.write')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY verify_jobs_update_authorized ON public.verify_jobs
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.decide')
      OR created_by = auth.uid()
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 3. verify_findings
-- ----------------------------------------------------------------------------
CREATE TABLE public.verify_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.verify_jobs(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  rule_key text NOT NULL,
  field_name text NOT NULL,
  category text NOT NULL CHECK (
    category IN ('mismatch', 'missing_info', 'inconsistency', 'arithmetic', 'low_confidence', 'match')
  ),
  severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low', 'info')),
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'accepted', 'overridden', 'resolved', 'rejected')
  ),
  requires_human_review boolean NOT NULL DEFAULT false,
  title text NOT NULL,
  description text NOT NULL,
  source_value text,
  target_value text,
  expected_rule text NOT NULL,
  ai_confidence numeric(4, 3) CHECK (
    ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1)
  ),
  source_reference_json jsonb,
  target_reference_json jsonb,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT verify_findings_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_verify_findings_job
  ON public.verify_findings (job_id, severity, created_at ASC);

CREATE TRIGGER trg_verify_findings_set_updated_at
  BEFORE UPDATE ON public.verify_findings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.verify_findings ENABLE ROW LEVEL SECURITY;

CREATE POLICY verify_findings_select_member ON public.verify_findings
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'verify.read')
  );

CREATE POLICY verify_findings_insert_authorized ON public.verify_findings
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'vault.write')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY verify_findings_update_decider ON public.verify_findings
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

-- ----------------------------------------------------------------------------
-- 4. verify_audit_logs (Immutable Audit Trail: SELECT + INSERT only)
-- ----------------------------------------------------------------------------
CREATE TABLE public.verify_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.verify_jobs(id) ON DELETE CASCADE,
  finding_id uuid REFERENCES public.verify_findings(id) ON DELETE SET NULL,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  event_type text NOT NULL CHECK (
    event_type IN (
      'job_created',
      'extraction_completed',
      'comparison_completed',
      'finding_reviewed',
      'job_approved',
      'job_rejected',
      'job_failed'
    )
  ),
  summary text NOT NULL,
  details_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT verify_audit_logs_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_verify_audit_logs_job
  ON public.verify_audit_logs (job_id, created_at DESC);

CREATE INDEX idx_verify_audit_logs_org_ws
  ON public.verify_audit_logs (organization_id, workspace_id, created_at DESC);

ALTER TABLE public.verify_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY verify_audit_logs_select_member ON public.verify_audit_logs
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'verify.read')
  );

CREATE POLICY verify_audit_logs_insert_member ON public.verify_audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (actor_user_id IS NULL OR actor_user_id = auth.uid())
  );
