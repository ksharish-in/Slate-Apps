-- ============================================================================
-- Development Seed Script — Slate AI (LOCAL DEVELOPMENT ONLY)
--
-- IMPORTANT:
--   - Executed automatically ONLY by `supabase db reset` on a local Supabase CLI
--     instance (configured in supabase/config.toml).
--   - NEVER execute this script against a staging or production database.
--   - Does NOT insert real user passwords or production secrets; instead, it
--     seeds sample organizations, workspaces, and teams ONLY if corresponding
--     local dev users already exist in auth.users, OR creates deterministic
--     local-only synthetic accounts when running on local Supabase.
-- ============================================================================

DO $$
DECLARE
  v_org_alpha_id uuid := '11111111-1111-4111-8111-111111111111';
  v_org_beta_id  uuid := '22222222-2222-4222-8222-222222222222';
  v_ws_alpha_id  uuid := '33333333-3333-4333-8333-333333333333';
  v_ws_beta_id   uuid := '44444444-4444-4444-8444-444444444444';
  v_team_alpha   uuid := '55555555-5555-4555-8555-555555555555';
  v_team_beta    uuid := '66666666-6666-4666-8666-666666666666';
  v_owner_role   uuid;
  v_analyst_role uuid;
  v_member_role  uuid;
  v_first_user   uuid;
BEGIN
  -- Guard: verify canonical roles exist from Migration 0001
  SELECT id INTO v_owner_role   FROM public.roles WHERE key = 'owner';
  SELECT id INTO v_analyst_role FROM public.roles WHERE key = 'analyst';
  SELECT id INTO v_member_role  FROM public.roles WHERE key = 'member';

  IF v_owner_role IS NULL THEN
    RAISE NOTICE 'Roles not seeded yet; skipping dev seed.';
    RETURN;
  END IF;

  -- Seed two isolated sample organizations (idempotent)
  INSERT INTO public.organizations (id, name, slug, plan_tier)
  VALUES
    (v_org_alpha_id, 'Acme Intelligence', 'acme-intel', 'pro'),
    (v_org_beta_id,  'Beacon Analytics',  'beacon-analytics', 'starter')
  ON CONFLICT (slug) DO NOTHING;

  -- Seed default workspaces for each organization
  INSERT INTO public.workspaces (id, organization_id, name, slug, description, is_default)
  VALUES
    (v_ws_alpha_id, v_org_alpha_id, 'Core Intelligence', 'core-intel', 'Primary intelligence workspace for Acme', true),
    (v_ws_beta_id,  v_org_beta_id,  'Market Research',   'market-research', 'Primary workspace for Beacon', true)
  ON CONFLICT (organization_id, slug) DO NOTHING;

  -- Seed one team per organization
  INSERT INTO public.teams (id, organization_id, workspace_id, name, slug, description)
  VALUES
    (v_team_alpha, v_org_alpha_id, v_ws_alpha_id, 'Risk & Verification', 'risk-verify', 'Handles Slate Signal triage and Slate Verify reviews'),
    (v_team_beta,  v_org_beta_id,  v_ws_beta_id,  'Competitive Scout',   'comp-scout',  'Runs external Slate Scout monitors')
  ON CONFLICT (organization_id, slug) DO NOTHING;

  -- If a developer has already signed up locally via Supabase Auth, attach them to Acme as owner
  SELECT id INTO v_first_user FROM auth.users ORDER BY created_at ASC LIMIT 1;
  IF v_first_user IS NOT NULL THEN
    INSERT INTO public.organization_members (organization_id, user_id, role_id, status)
    VALUES (v_org_alpha_id, v_first_user, v_owner_role, 'active')
    ON CONFLICT (organization_id, user_id) DO NOTHING;

    INSERT INTO public.workspace_members (organization_id, workspace_id, user_id, role_id)
    VALUES (v_org_alpha_id, v_ws_alpha_id, v_first_user, v_analyst_role)
    ON CONFLICT (workspace_id, user_id) DO NOTHING;

    INSERT INTO public.team_members (organization_id, team_id, user_id, role_id)
    VALUES (v_org_alpha_id, v_team_alpha, v_first_user, v_member_role)
    ON CONFLICT (team_id, user_id) DO NOTHING;
  END IF;
END $$;
