-- ============================================================================
-- Migration 0010: Shared Slate AI Agents Framework
-- Tables: ai_agents, ai_agent_runs, ai_agent_tool_calls
--
-- Security invariants:
-- - Every agent is tenant-scoped via composite FK (workspace_id, organization_id).
-- - Agents declare explicit model config, authorized tool allowlists, knowledge
--   permissions, execution limits, and approval policies.
-- - Agents NEVER hold unrestricted database or external credentials; all tool
--   invocations are audited in append-only `ai_agent_tool_calls`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ai_agents
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_-]{2,62}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  role_type text NOT NULL CHECK (
    role_type IN (
      'research',
      'knowledge',
      'operations',
      'finance',
      'verification',
      'reporting',
      'monitoring'
    )
  ),
  module text NOT NULL CHECK (module IN ('core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify')),
  objective text NOT NULL CHECK (char_length(trim(objective)) BETWEEN 10 AND 1200),
  model_config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  allowed_tools_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  knowledge_permissions_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  execution_limits_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  approval_policy_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_enabled boolean NOT NULL DEFAULT true,
  is_system_default boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_agents_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT ai_agents_ws_key_unique UNIQUE (workspace_id, key)
);

CREATE INDEX idx_ai_agents_org_ws
  ON public.ai_agents (organization_id, workspace_id, role_type);

CREATE TRIGGER trg_ai_agents_set_updated_at
  BEFORE UPDATE ON public.ai_agents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_agents ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_agents_select_member ON public.ai_agents
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY ai_agents_insert_authorized ON public.ai_agents
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY ai_agents_update_manager ON public.ai_agents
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
-- 2. ai_agent_runs
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES public.ai_agents(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  triggered_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  triggered_by_name text NOT NULL DEFAULT 'Workspace Member',
  flow_run_id uuid,
  goal text NOT NULL CHECK (char_length(trim(goal)) BETWEEN 3 AND 4000),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN (
      'queued',
      'running',
      'waiting_approval',
      'completed',
      'failed',
      'limit_exceeded'
    )
  ),
  provider text NOT NULL DEFAULT 'gemini',
  model_id text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  total_tokens integer NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  latency_ms integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  steps_used integer NOT NULL DEFAULT 0 CHECK (steps_used >= 0),
  tool_calls_used integer NOT NULL DEFAULT 0 CHECK (tool_calls_used >= 0),
  output_json jsonb,
  error_code text,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_agent_runs_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_agent_runs_org_ws_created
  ON public.ai_agent_runs (organization_id, workspace_id, created_at DESC);

CREATE INDEX idx_ai_agent_runs_agent_created
  ON public.ai_agent_runs (agent_id, created_at DESC);

CREATE TRIGGER trg_ai_agent_runs_set_updated_at
  BEFORE UPDATE ON public.ai_agent_runs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_agent_runs ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_agent_runs_select_member ON public.ai_agent_runs
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY ai_agent_runs_insert_runner ON public.ai_agent_runs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY ai_agent_runs_update_runner ON public.ai_agent_runs
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      triggered_by_user_id = auth.uid()
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 3. ai_agent_tool_calls (Immutable Governance Audit Log: SELECT + INSERT only)
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_agent_tool_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_run_id uuid NOT NULL REFERENCES public.ai_agent_runs(id) ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES public.ai_agents(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  tool_name text NOT NULL,
  authorization_status text NOT NULL CHECK (
    authorization_status IN ('authorized', 'denied', 'pending_approval')
  ),
  execution_status text NOT NULL CHECK (
    execution_status IN ('skipped', 'pending_approval', 'completed', 'failed')
  ),
  arguments_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_json jsonb,
  error_message text,
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_agent_tool_calls_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_agent_tool_calls_run
  ON public.ai_agent_tool_calls (agent_run_id, created_at ASC);

CREATE INDEX idx_ai_agent_tool_calls_org_ws
  ON public.ai_agent_tool_calls (organization_id, workspace_id, created_at DESC);

ALTER TABLE public.ai_agent_tool_calls ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_agent_tool_calls_select_member ON public.ai_agent_tool_calls
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'flow.read')
  );

CREATE POLICY ai_agent_tool_calls_insert_runner ON public.ai_agent_tool_calls
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'flow.run')
      OR public.has_org_permission(organization_id, 'flow.manage')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );
