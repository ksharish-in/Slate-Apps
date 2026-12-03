-- ============================================================================
-- Migration 0016: Ensure Authenticated Schema/Table/Function Grants & Trigger-Safe
--                 Onboarding Provisioning (Zero RLS Weakening)
--
-- Fixes PostgreSQL 42501 ("permission denied for table/schema/function") during
-- Email OTP verification and onboarding when tables/schemas were created without
-- explicit grants for the `authenticated` role, while keeping Row-Level Security
-- strictly enforced across every table.
-- ============================================================================

-- 1. Ensure `public`, `private`, and `extensions` schema usage and object grants
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- Grant table & sequence privileges to `authenticated` (all rows remain strictly
-- protected by Row-Level Security policies enabled on every table).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated, service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

-- Grant execute on RLS helper functions in `private` and trusted RPCs in `public`
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA private TO authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO authenticated, service_role;

-- Keep future tables/sequences consistent
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO authenticated, service_role;

-- 2. Allow authenticated users to always read their own membership rows directly
--    (in addition to co-members in organizations they belong to).
DROP POLICY IF EXISTS "organization_members_select_same_org" ON public.organization_members;
CREATE POLICY "organization_members_select_same_org"
  ON public.organization_members FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR organization_id IN (SELECT private.user_org_ids())
  );

-- 3. Allow authenticated users to initialize their own non-privileged profile row
--    if they signed up before `on_auth_user_created` was installed.
DROP POLICY IF EXISTS "profiles_insert_self_non_privileged" ON public.profiles;
CREATE POLICY "profiles_insert_self_non_privileged"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (
    id = auth.uid()
    AND is_platform_super_admin = false
  );

-- 4. Backfill missing `profiles` and `user_preferences` rows for any existing auth.users
INSERT INTO public.profiles (id, email, full_name, avatar_url, is_platform_super_admin)
SELECT
  u.id,
  lower(coalesce(nullif(u.email, ''), u.id::text || '@slateai.local')),
  coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name'),
  u.raw_user_meta_data ->> 'avatar_url',
  false
FROM auth.users u
LEFT JOIN public.profiles p ON p.id = u.id
WHERE p.id IS NULL
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.user_preferences (user_id)
SELECT u.id
FROM auth.users u
LEFT JOIN public.user_preferences up ON up.user_id = u.id
WHERE up.user_id IS NULL
ON CONFLICT (user_id) DO NOTHING;

-- 5. Harden `create_organization_with_owner` so it guarantees `profiles` exists
--    before inserting `organization_members` (prevents FK violation if auth trigger
--    did not fire before migration 0003 was applied).
CREATE OR REPLACE FUNCTION public.create_organization_with_owner(
  p_name text,
  p_slug text,
  p_account_type text DEFAULT 'business',
  p_workspace_name text DEFAULT NULL
)
RETURNS TABLE (
  organization_id uuid,
  workspace_id uuid,
  slug text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_user_email text;
  v_user_full_name text;
  v_clean_name text := trim(coalesce(p_name, ''));
  v_base_slug text := lower(regexp_replace(trim(coalesce(p_slug, '')), '[^a-z0-9-]+', '-', 'g'));
  v_candidate_slug text;
  v_clean_type text := lower(trim(coalesce(p_account_type, 'business')));
  v_ws_name text;
  v_ws_slug text;
  v_owner_role_id uuid;
  v_admin_role_id uuid;
  v_org_id uuid;
  v_ws_id uuid;
  v_attempt integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Organization name must be between 2 and 120 characters' USING ERRCODE = '22023';
  END IF;

  IF v_clean_type NOT IN ('individual', 'business') THEN
    RAISE EXCEPTION 'Account type must be individual or business' USING ERRCODE = '22023';
  END IF;

  -- Ensure profile row exists for authenticated user before FK-linked membership insert
  SELECT
    lower(coalesce(nullif(u.email, ''), v_user_id::text || '@slateai.local')),
    coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name')
  INTO v_user_email, v_user_full_name
  FROM auth.users u
  WHERE u.id = v_user_id;

  INSERT INTO public.profiles (id, email, full_name, is_platform_super_admin)
  VALUES (
    v_user_id,
    coalesce(v_user_email, v_user_id::text || '@slateai.local'),
    v_user_full_name,
    false
  )
  ON CONFLICT (id) DO NOTHING;

  -- Normalize base slug
  v_base_slug := trim(both '-' from regexp_replace(v_base_slug, '-{2,}', '-', 'g'));
  IF char_length(v_base_slug) < 3 THEN
    v_base_slug := 'slate-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  END IF;
  v_base_slug := left(v_base_slug, 54);

  v_ws_name := trim(coalesce(
    nullif(p_workspace_name, ''),
    CASE WHEN v_clean_type = 'individual' THEN 'Personal Workspace' ELSE 'General' END
  ));
  IF char_length(v_ws_name) < 2 OR char_length(v_ws_name) > 120 THEN
    v_ws_name := 'General';
  END IF;

  v_ws_slug := trim(both '-' from regexp_replace(lower(regexp_replace(v_ws_name, '[^a-z0-9-]+', '-', 'g')), '-{2,}', '-', 'g'));
  IF char_length(v_ws_slug) < 3 THEN
    v_ws_slug := 'general';
  END IF;
  v_ws_slug := left(v_ws_slug, 60);

  SELECT id INTO v_owner_role_id FROM public.roles WHERE key = 'owner';
  SELECT id INTO v_admin_role_id FROM public.roles WHERE key = 'admin';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'Required system roles are missing' USING ERRCODE = 'P0002';
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    IF v_attempt = 1 THEN
      v_candidate_slug := v_base_slug;
    ELSE
      v_candidate_slug := left(v_base_slug, 54) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
    END IF;

    BEGIN
      INSERT INTO public.organizations (name, slug, account_type, created_by)
      VALUES (v_clean_name, v_candidate_slug, v_clean_type, v_user_id)
      RETURNING id INTO v_org_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt >= 8 THEN
        RAISE EXCEPTION 'Unable to allocate unique organization slug' USING ERRCODE = '23505';
      END IF;
    END;
  END LOOP;

  INSERT INTO public.organization_members (organization_id, user_id, role_id, status, invited_by)
  VALUES (v_org_id, v_user_id, v_owner_role_id, 'active', v_user_id);

  INSERT INTO public.workspaces (organization_id, name, slug, description, is_default, created_by)
  VALUES (
    v_org_id,
    v_ws_name,
    v_ws_slug,
    CASE WHEN v_clean_type = 'individual' THEN 'Primary individual intelligence workspace' ELSE 'Primary organization workspace' END,
    true,
    v_user_id
  )
  RETURNING id INTO v_ws_id;

  INSERT INTO public.workspace_members (organization_id, workspace_id, user_id, role_id, created_by)
  VALUES (v_org_id, v_ws_id, v_user_id, v_admin_role_id, v_user_id);

  UPDATE public.profiles
  SET default_organization_id = coalesce(default_organization_id, v_org_id),
      updated_at = now()
  WHERE id = v_user_id;

  INSERT INTO public.user_preferences (user_id, active_organization_id, active_workspace_id)
  VALUES (v_user_id, v_org_id, v_ws_id)
  ON CONFLICT (user_id) DO UPDATE
    SET active_organization_id = v_org_id,
        active_workspace_id = v_ws_id,
        updated_at = now();

  RETURN QUERY SELECT v_org_id, v_ws_id, v_candidate_slug;
END;
$$;

REVOKE ALL ON FUNCTION public.create_organization_with_owner(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_organization_with_owner(text, text, text, text) TO authenticated, service_role;

-- 6. Reload PostgREST schema cache immediately
NOTIFY pgrst, 'reload schema';
