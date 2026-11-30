-- ============================================================================
-- Slate AI — Commercial SaaS Subscriptions, Billing, Usage, Org Admin &
-- Platform Super Admin Foundation
-- Migration: 20261129001300_commercial_saas_billing_and_admin.sql
--
-- Security invariants:
-- 1. All pricing & entitlements are database-backed in `subscription_plans`.
-- 2. Platform administration (`platform_administrators`) is strictly separated
--    from organization-level roles (`organization_members` / `roles`).
-- 3. RLS is enabled on every single table.
-- 4. Browser users can NEVER grant themselves platform admin privileges,
--    forge paid invoices, or mutate webhook records directly.
-- ============================================================================

-- 1. Platform Administrators (Strictly separated from organization roles)
CREATE TABLE IF NOT EXISTS public.platform_administrators (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  admin_role text NOT NULL DEFAULT 'super_admin'
    CHECK (admin_role IN ('super_admin', 'support_admin', 'billing_admin')),
  is_active boolean NOT NULL DEFAULT true,
  granted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  notes text,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_platform_admins_active
  ON public.platform_administrators (is_active) WHERE is_active = true;

ALTER TABLE public.platform_administrators ENABLE ROW LEVEL SECURITY;

-- Users may inspect ONLY their own platform_administrators record; writes are service-role only.
CREATE POLICY platform_admins_select_self
  ON public.platform_administrators
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() AND is_active = true);

-- Helper function (SECURITY INVOKER — evaluates against caller's own row via RLS)
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.platform_administrators pa
    WHERE pa.user_id = auth.uid()
      AND pa.is_active = true
  );
$$;

-- 2. Database-Backed Subscription Plans (Configurable pricing & entitlements)
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_key text NOT NULL UNIQUE CHECK (plan_key ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  is_public boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 100,
  monthly_price_cents integer NOT NULL CHECK (monthly_price_cents >= 0),
  annual_price_cents integer NOT NULL CHECK (annual_price_cents >= 0),
  currency text NOT NULL DEFAULT 'usd' CHECK (currency ~ '^[a-z]{3}$'),
  trial_days integer NOT NULL DEFAULT 14 CHECK (trial_days >= 0 AND trial_days <= 90),
  max_users integer NOT NULL CHECK (max_users >= 1),
  max_workspaces integer NOT NULL DEFAULT 3 CHECK (max_workspaces >= 1),
  ai_tokens_monthly_limit bigint NOT NULL CHECK (ai_tokens_monthly_limit >= 0),
  ai_requests_monthly_limit integer NOT NULL CHECK (ai_requests_monthly_limit >= 0),
  storage_limit_mb integer NOT NULL CHECK (storage_limit_mb >= 1),
  workflow_runs_monthly_limit integer NOT NULL CHECK (workflow_runs_monthly_limit >= 0),
  module_entitlements_json jsonb NOT NULL DEFAULT '{
    "vault": true,
    "scout": true,
    "signal": true,
    "pulse": true,
    "flow": true,
    "verify": true,
    "agents": true
  }'::jsonb,
  stripe_monthly_price_id text,
  stripe_annual_price_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;

-- Authenticated users can read active public plans; platform admins can read all plans
CREATE POLICY subscription_plans_select_authenticated
  ON public.subscription_plans
  FOR SELECT
  TO authenticated
  USING (is_active = true OR public.is_platform_admin());

-- Only platform admins can manage plan catalog (service-role bypasses RLS for server-verified admin routes)
CREATE POLICY subscription_plans_manage_platform_admin
  ON public.subscription_plans
  FOR ALL
  TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());

-- Seed configurable default commercial plans (idempotent)
INSERT INTO public.subscription_plans (
  plan_key, name, description, is_active, is_public, sort_order,
  monthly_price_cents, annual_price_cents, currency, trial_days,
  max_users, max_workspaces, ai_tokens_monthly_limit, ai_requests_monthly_limit,
  storage_limit_mb, workflow_runs_monthly_limit, module_entitlements_json
)
VALUES
  (
    'starter',
    'Starter',
    'Core knowledge vault, grounded Ask Slate, and baseline verification for focused teams.',
    true, true, 10,
    9900, 99000, 'usd', 14,
    10, 3, 2000000, 2500, 10240, 250,
    '{"vault": true, "scout": true, "signal": false, "pulse": true, "flow": false, "verify": true, "agents": false}'::jsonb
  ),
  (
    'growth',
    'Growth',
    'Full six-module intelligence suite with autonomous workflows, real-time monitoring, and AI agents.',
    true, true, 20,
    29900, 299000, 'usd', 14,
    50, 15, 15000000, 20000, 102400, 5000,
    '{"vault": true, "scout": true, "signal": true, "pulse": true, "flow": true, "verify": true, "agents": true}'::jsonb
  ),
  (
    'enterprise',
    'Enterprise',
    'High-scale multi-workspace governance, custom entitlement overrides, and priority SLA monitoring.',
    true, true, 30,
    99900, 999000, 'usd', 14,
    500, 100, 100000000, 150000, 1048576, 50000,
    '{"vault": true, "scout": true, "signal": true, "pulse": true, "flow": true, "verify": true, "agents": true}'::jsonb
  )
ON CONFLICT (plan_key) DO NOTHING;

-- 3. Organization Subscriptions
CREATE TABLE IF NOT EXISTS public.organization_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL UNIQUE REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES public.subscription_plans(id),
  status text NOT NULL DEFAULT 'trialing'
    CHECK (status IN ('trialing', 'pending_payment', 'active', 'past_due', 'canceled', 'paused', 'expired')),
  billing_interval text NOT NULL DEFAULT 'monthly'
    CHECK (billing_interval IN ('monthly', 'annual')),
  provider_key text NOT NULL DEFAULT 'unconfigured'
    CHECK (provider_key IN ('stripe', 'manual_invoice', 'unconfigured')),
  provider_customer_id text,
  provider_subscription_id text,
  trial_starts_at timestamptz,
  trial_ends_at timestamptz,
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  canceled_at timestamptz,
  entitlement_overrides_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_org_subscriptions_status
  ON public.organization_subscriptions (status);

ALTER TABLE public.organization_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE POLICY org_subscriptions_select_member
  ON public.organization_subscriptions
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id) OR public.is_platform_admin());

-- Mutations only via billing.manage (for non-payment transitions like trial start / cancel-at-period-end) or platform admin
CREATE POLICY org_subscriptions_update_authorized
  ON public.organization_subscriptions
  FOR UPDATE
  TO authenticated
  USING (
    public.has_org_permission(organization_id, 'billing.manage')
    OR public.has_org_permission(organization_id, 'org.manage')
    OR public.is_platform_admin()
  )
  WITH CHECK (
    public.has_org_permission(organization_id, 'billing.manage')
    OR public.has_org_permission(organization_id, 'org.manage')
    OR public.is_platform_admin()
  );

CREATE POLICY org_subscriptions_insert_authorized
  ON public.organization_subscriptions
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_org_permission(organization_id, 'billing.manage')
    OR public.has_org_permission(organization_id, 'org.manage')
    OR public.is_platform_admin()
  );

-- 4. Metered Billing Usage Records
CREATE TABLE IF NOT EXISTS public.billing_usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  active_users_count integer NOT NULL DEFAULT 0 CHECK (active_users_count >= 0),
  ai_tokens_used bigint NOT NULL DEFAULT 0 CHECK (ai_tokens_used >= 0),
  ai_requests_count integer NOT NULL DEFAULT 0 CHECK (ai_requests_count >= 0),
  storage_used_mb numeric(12, 2) NOT NULL DEFAULT 0 CHECK (storage_used_mb >= 0),
  workflow_runs_count integer NOT NULL DEFAULT 0 CHECK (workflow_runs_count >= 0),
  estimated_ai_cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
  source_breakdown_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  computed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_billing_usage_org_period
  ON public.billing_usage_records (organization_id, computed_at DESC);

ALTER TABLE public.billing_usage_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY billing_usage_select_member
  ON public.billing_usage_records
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id) OR public.is_platform_admin());

CREATE POLICY billing_usage_insert_org_manage
  ON public.billing_usage_records
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_org_permission(organization_id, 'billing.manage')
    OR public.has_org_permission(organization_id, 'org.manage')
    OR public.is_platform_admin()
  );

-- 5. Billing History / Invoices
CREATE TABLE IF NOT EXISTS public.billing_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.organization_subscriptions(id) ON DELETE SET NULL,
  invoice_number text NOT NULL,
  provider_key text NOT NULL DEFAULT 'unconfigured',
  provider_invoice_id text UNIQUE,
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('draft', 'open', 'pending_payment', 'paid', 'failed', 'void', 'uncollectible')),
  billing_interval text NOT NULL DEFAULT 'monthly'
    CHECK (billing_interval IN ('monthly', 'annual')),
  amount_due_cents integer NOT NULL CHECK (amount_due_cents >= 0),
  amount_paid_cents integer NOT NULL DEFAULT 0 CHECK (amount_paid_cents >= 0),
  currency text NOT NULL DEFAULT 'usd',
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  hosted_invoice_url text,
  failure_reason text,
  issued_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_billing_invoices_org
  ON public.billing_invoices (organization_id, issued_at DESC);

ALTER TABLE public.billing_invoices ENABLE ROW LEVEL SECURITY;

CREATE POLICY billing_invoices_select_member
  ON public.billing_invoices
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id) OR public.is_platform_admin());

-- Paid invoice state transitions are performed strictly by verified webhooks or platform billing admins via service role.
CREATE POLICY billing_invoices_manage_platform
  ON public.billing_invoices
  FOR ALL
  TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());

-- 6. Payment Webhook Events (Signature Verification & Idempotency Ledger)
CREATE TABLE IF NOT EXISTS public.billing_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_key text NOT NULL,
  provider_event_id text NOT NULL UNIQUE,
  event_type text NOT NULL,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  signature_verified boolean NOT NULL DEFAULT false,
  processing_status text NOT NULL DEFAULT 'received'
    CHECK (processing_status IN ('received', 'processed', 'ignored', 'failed')),
  payload_sha256 text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_billing_webhooks_received
  ON public.billing_webhook_events (received_at DESC);

ALTER TABLE public.billing_webhook_events ENABLE ROW LEVEL SECURITY;

-- Only platform admins can inspect webhook deliveries; ingestion uses server service role after HMAC verification.
CREATE POLICY billing_webhooks_select_platform
  ON public.billing_webhook_events
  FOR SELECT
  TO authenticated
  USING (public.is_platform_admin());

-- 7. Billing & Entitlement Audit Logs (Append-only)
CREATE TABLE IF NOT EXISTS public.billing_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  subscription_id uuid REFERENCES public.organization_subscriptions(id) ON DELETE SET NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('user', 'webhook', 'platform_admin', 'system')),
  actor_id text,
  actor_label text NOT NULL,
  event_type text NOT NULL,
  previous_state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  new_state_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_billing_audit_org
  ON public.billing_audit_logs (organization_id, created_at DESC);

ALTER TABLE public.billing_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY billing_audit_select_authorized
  ON public.billing_audit_logs
  FOR SELECT
  TO authenticated
  USING (
    public.has_org_permission(organization_id, 'billing.manage')
    OR public.has_org_permission(organization_id, 'org.manage')
    OR public.is_platform_admin()
  );

CREATE POLICY billing_audit_insert_authorized
  ON public.billing_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_org_permission(organization_id, 'billing.manage')
    OR public.has_org_permission(organization_id, 'org.manage')
    OR public.is_platform_admin()
  );

-- 8. Organization Departments (Complementing existing `teams` & `team_members`)
CREATE TABLE IF NOT EXISTS public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9_-]{2,24}$'),
  description text,
  lead_name text,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);

CREATE INDEX IF NOT EXISTS idx_departments_org
  ON public.departments (organization_id);

ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;

CREATE POLICY departments_select_member
  ON public.departments
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id) OR public.is_platform_admin());

CREATE POLICY departments_manage_org_admin
  ON public.departments
  FOR ALL
  TO authenticated
  USING (public.has_org_permission(organization_id, 'org.manage') OR public.is_platform_admin())
  WITH CHECK (public.has_org_permission(organization_id, 'org.manage') OR public.is_platform_admin());

-- Optionally link teams to departments
ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL;

-- 9. Organization Integrations & Health Status (Non-secret config metadata only)
CREATE TABLE IF NOT EXISTS public.organization_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  integration_key text NOT NULL CHECK (integration_key ~ '^[a-z0-9][a-z0-9_-]{1,63}$'),
  display_name text NOT NULL,
  category text NOT NULL CHECK (category IN ('storage', 'identity', 'billing', 'messaging', 'analytics', 'webhook')),
  status text NOT NULL DEFAULT 'unconfigured'
    CHECK (status IN ('connected', 'degraded', 'disconnected', 'unconfigured')),
  endpoint_host text,
  config_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_checked_at timestamptz,
  last_error text,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, integration_key)
);

CREATE INDEX IF NOT EXISTS idx_org_integrations_org
  ON public.organization_integrations (organization_id);

ALTER TABLE public.organization_integrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY org_integrations_select_member
  ON public.organization_integrations
  FOR SELECT
  TO authenticated
  USING (public.is_org_member(organization_id) OR public.is_platform_admin());

CREATE POLICY org_integrations_manage_org_admin
  ON public.organization_integrations
  FOR ALL
  TO authenticated
  USING (public.has_org_permission(organization_id, 'org.manage') OR public.is_platform_admin())
  WITH CHECK (public.has_org_permission(organization_id, 'org.manage') OR public.is_platform_admin());

-- 10. Organization Admin Audit Logs
CREATE TABLE IF NOT EXISTS public.organization_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_label text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text,
  summary text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_org_audit_logs_org
  ON public.organization_audit_logs (organization_id, created_at DESC);

ALTER TABLE public.organization_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY org_audit_logs_select_admin
  ON public.organization_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.has_org_permission(organization_id, 'org.manage') OR public.is_platform_admin());

CREATE POLICY org_audit_logs_insert_admin
  ON public.organization_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_org_member(organization_id) OR public.is_platform_admin());

-- 11. Platform Super Admin Audit Logs & Support Notes
CREATE TABLE IF NOT EXISTS public.platform_admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  admin_email text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  summary text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_audit_created
  ON public.platform_admin_audit_logs (created_at DESC);

ALTER TABLE public.platform_admin_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY platform_audit_select_admin
  ON public.platform_admin_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.is_platform_admin());

CREATE POLICY platform_audit_insert_admin
  ON public.platform_admin_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_platform_admin());

CREATE TABLE IF NOT EXISTS public.platform_support_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  author_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  author_email text NOT NULL,
  category text NOT NULL DEFAULT 'support'
    CHECK (category IN ('support', 'billing', 'security', 'escalation')),
  note text NOT NULL,
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_platform_support_notes_org
  ON public.platform_support_notes (organization_id, created_at DESC);

ALTER TABLE public.platform_support_notes ENABLE ROW LEVEL SECURITY;

CREATE POLICY platform_support_notes_admin_only
  ON public.platform_support_notes
  FOR ALL
  TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());

-- Seed billing.manage permission idempotently for owner and admin roles
INSERT INTO public.permissions (key, module, description)
VALUES ('billing.manage', 'core', 'Manage organization subscription plans, trials, and billing settings')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.key = 'billing.manage'
WHERE r.key IN ('owner', 'admin')
ON CONFLICT (role_id, permission_id) DO NOTHING;

