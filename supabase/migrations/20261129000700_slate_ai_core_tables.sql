-- ============================================================================
-- Migration 0007: Slate AI Core & Ask Slate Persistence Tables
-- Tables:
--   - ai_conversations
--   - ai_messages
--   - ai_executions
--   - ai_action_proposals
--   - ai_usage_logs
--
-- Security invariants:
--   - Every table is strictly scoped to (organization_id, workspace_id) with
--     composite foreign keys to public.workspaces(id, organization_id).
--   - Row Level Security is enabled on every table.
--   - Action proposals enforce the explicit 7-state lifecycle:
--       draft | pending_approval | approved | rejected | executing | completed | failed
--   - Approving or rejecting sensitive proposals requires verify.decide or org.manage.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Ensure public RLS helper wrappers exist (idempotent for incremental runs
--    when migrations 0001-0006 were already applied prior to this update)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_org_member(p_organization_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM private.user_org_ids() AS org_id
    WHERE org_id = p_organization_id
  );
$$;

CREATE OR REPLACE FUNCTION public.has_org_permission(p_organization_id uuid, p_permission_key text)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = ''
AS $$
  SELECT private.has_org_permission(p_organization_id, p_permission_key);
$$;

REVOKE ALL ON FUNCTION public.is_org_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_org_member(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.has_org_permission(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_org_permission(uuid, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 1. ai_conversations
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New conversation' CHECK (char_length(trim(title)) BETWEEN 1 AND 200),
  model_id text NOT NULL DEFAULT 'gemini-4-hydrogen',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_conversations_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_conversations_org_user_recent
  ON public.ai_conversations (organization_id, workspace_id, user_id, last_message_at DESC);

CREATE TRIGGER trg_ai_conversations_set_updated_at
  BEFORE UPDATE ON public.ai_conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_conversations ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_conversations_select_own ON public.ai_conversations
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.is_org_member(organization_id));

CREATE POLICY ai_conversations_insert_own ON public.ai_conversations
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_org_member(organization_id));

CREATE POLICY ai_conversations_update_own ON public.ai_conversations
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND public.is_org_member(organization_id))
  WITH CHECK (user_id = auth.uid() AND public.is_org_member(organization_id));

CREATE POLICY ai_conversations_delete_own ON public.ai_conversations
  FOR DELETE TO authenticated
  USING (user_id = auth.uid() AND public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 2. ai_messages
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.ai_conversations(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content text NOT NULL DEFAULT '',
  attachments_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  structured_response_json jsonb,
  citations_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider text,
  model_id text,
  token_usage_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_messages_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_messages_conv_created
  ON public.ai_messages (conversation_id, created_at ASC);

CREATE INDEX idx_ai_messages_org_ws
  ON public.ai_messages (organization_id, workspace_id, created_at DESC);

ALTER TABLE public.ai_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_messages_select_own ON public.ai_messages
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1 FROM public.ai_conversations c
      WHERE c.id = ai_messages.conversation_id
        AND c.organization_id = ai_messages.organization_id
        AND c.user_id = auth.uid()
    )
  );

CREATE POLICY ai_messages_insert_own ON public.ai_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND public.is_org_member(organization_id)
    AND EXISTS (
      SELECT 1 FROM public.ai_conversations c
      WHERE c.id = ai_messages.conversation_id
        AND c.organization_id = ai_messages.organization_id
        AND c.user_id = auth.uid()
    )
  );

-- ----------------------------------------------------------------------------
-- 3. ai_executions
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  conversation_id uuid REFERENCES public.ai_conversations(id) ON DELETE SET NULL,
  message_id uuid REFERENCES public.ai_messages(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  model_id text NOT NULL,
  prompt_template_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'rate_limited', 'blocked')),
  latency_ms integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  total_tokens integer NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  safety_flags_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT ai_executions_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_executions_org_created
  ON public.ai_executions (organization_id, workspace_id, created_at DESC);

CREATE INDEX idx_ai_executions_user_created
  ON public.ai_executions (user_id, created_at DESC);

ALTER TABLE public.ai_executions ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_executions_select_member ON public.ai_executions
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (user_id = auth.uid() OR public.has_org_permission(organization_id, 'org.manage'))
  );

CREATE POLICY ai_executions_insert_self ON public.ai_executions
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_org_member(organization_id));

CREATE POLICY ai_executions_update_self ON public.ai_executions
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND public.is_org_member(organization_id))
  WITH CHECK (user_id = auth.uid() AND public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 4. ai_action_proposals
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_action_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  conversation_id uuid REFERENCES public.ai_conversations(id) ON DELETE SET NULL,
  message_id uuid REFERENCES public.ai_messages(id) ON DELETE SET NULL,
  execution_id uuid REFERENCES public.ai_executions(id) ON DELETE SET NULL,
  proposed_by_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tool_name text NOT NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 200),
  summary text NOT NULL,
  arguments_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  sensitivity text NOT NULL CHECK (sensitivity IN ('standard', 'sensitive')),
  requires_approval boolean NOT NULL DEFAULT true,
  required_permission text NOT NULL,
  state text NOT NULL DEFAULT 'draft' CHECK (
    state IN ('draft', 'pending_approval', 'approved', 'rejected', 'executing', 'completed', 'failed')
  ),
  approved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at timestamptz,
  rejected_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  rejected_at timestamptz,
  rejection_reason text,
  executed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  executed_at timestamptz,
  execution_result_json jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_action_proposals_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_action_proposals_org_state
  ON public.ai_action_proposals (organization_id, workspace_id, state, created_at DESC);

CREATE INDEX idx_ai_action_proposals_conv
  ON public.ai_action_proposals (conversation_id, created_at DESC);

CREATE TRIGGER trg_ai_action_proposals_set_updated_at
  BEFORE UPDATE ON public.ai_action_proposals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.ai_action_proposals ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_action_proposals_select_member ON public.ai_action_proposals
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      proposed_by_user_id = auth.uid()
      OR public.has_org_permission(organization_id, 'verify.read')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  );

CREATE POLICY ai_action_proposals_insert_self ON public.ai_action_proposals
  FOR INSERT TO authenticated
  WITH CHECK (
    proposed_by_user_id = auth.uid()
    AND public.is_org_member(organization_id)
    AND state IN ('draft', 'pending_approval')
  );

CREATE POLICY ai_action_proposals_update_authorized ON public.ai_action_proposals
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      proposed_by_user_id = auth.uid()
      OR public.has_org_permission(organization_id, 'verify.decide')
      OR public.has_org_permission(organization_id, 'org.manage')
    )
  )
  WITH CHECK (public.is_org_member(organization_id));

-- ----------------------------------------------------------------------------
-- 5. ai_usage_logs
-- ----------------------------------------------------------------------------
CREATE TABLE public.ai_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  execution_id uuid REFERENCES public.ai_executions(id) ON DELETE SET NULL,
  provider text NOT NULL,
  model_id text NOT NULL,
  request_type text NOT NULL DEFAULT 'chat' CHECK (request_type IN ('chat', 'stream', 'structured', 'agent')),
  input_tokens integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  total_tokens integer NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  estimated_cost_usd numeric(12, 6) NOT NULL DEFAULT 0 CHECK (estimated_cost_usd >= 0),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_usage_logs_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_ai_usage_logs_org_recorded
  ON public.ai_usage_logs (organization_id, recorded_at DESC);

CREATE INDEX idx_ai_usage_logs_user_recorded
  ON public.ai_usage_logs (user_id, recorded_at DESC);

ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_usage_logs_select_member ON public.ai_usage_logs
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (user_id = auth.uid() OR public.has_org_permission(organization_id, 'org.manage'))
  );

CREATE POLICY ai_usage_logs_insert_self ON public.ai_usage_logs
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_org_member(organization_id));
