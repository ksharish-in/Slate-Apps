-- ============================================================================
-- Migration 0003: Private Security Helpers, Guard Triggers & Strict RLS Policies
-- Enforces tenant isolation across all 12 tables and blocks self-escalation.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 1. Anti-Escalation & Auth Provisioning Triggers
-- ----------------------------------------------------------------------------

-- Auto-create profile and user_preferences on new Supabase Auth user signup
CREATE OR REPLACE FUNCTION private.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, avatar_url, is_platform_super_admin)
  VALUES (
    NEW.id,
    lower(coalesce(NEW.email, '')),
    coalesce(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name'),
    NEW.raw_user_meta_data ->> 'avatar_url',
    false
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        updated_at = now();

  INSERT INTO public.user_preferences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.handle_new_auth_user();

-- Prevent authenticated users from modifying is_platform_super_admin on profiles
CREATE OR REPLACE FUNCTION private.prevent_profile_privilege_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_platform_super_admin = true AND auth.role() <> 'service_role' THEN
      RAISE EXCEPTION 'Forbidden: cannot self-assign platform_super_admin' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.is_platform_super_admin IS DISTINCT FROM OLD.is_platform_super_admin
       AND auth.role() <> 'service_role' THEN
      RAISE EXCEPTION 'Forbidden: platform_super_admin flag is immutable to authenticated users' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_profiles_prevent_escalation
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.prevent_profile_privilege_escalation();

-- Validate that role_id assigned to org/workspace/team/invitation cannot be platform_super_admin
-- and invitations/workspace/team memberships cannot assign owner role
CREATE OR REPLACE FUNCTION private.enforce_role_assignment_bounds()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role_key text;
  v_assignable boolean;
BEGIN
  SELECT r.key, r.is_assignable_by_org
    INTO v_role_key, v_assignable
  FROM public.roles r
  WHERE r.id = NEW.role_id;

  IF v_role_key IS NULL THEN
    RAISE EXCEPTION 'Invalid role_id' USING ERRCODE = '23503';
  END IF;

  IF v_role_key = 'platform_super_admin' THEN
    RAISE EXCEPTION 'Forbidden: platform_super_admin cannot be assigned to tenant memberships or invitations'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME IN ('invitations', 'workspace_members', 'team_members') THEN
    IF v_role_key = 'owner' OR NOT v_assignable THEN
      RAISE EXCEPTION 'Forbidden: role "%" cannot be assigned in %', v_role_key, TG_TABLE_NAME
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_org_members_role_bounds
  BEFORE INSERT OR UPDATE ON public.organization_members
  FOR EACH ROW EXECUTE FUNCTION private.enforce_role_assignment_bounds();

CREATE TRIGGER trg_workspace_members_role_bounds
  BEFORE INSERT OR UPDATE ON public.workspace_members
  FOR EACH ROW EXECUTE FUNCTION private.enforce_role_assignment_bounds();

CREATE TRIGGER trg_team_members_role_bounds
  BEFORE INSERT OR UPDATE ON public.team_members
  FOR EACH ROW EXECUTE FUNCTION private.enforce_role_assignment_bounds();

CREATE TRIGGER trg_invitations_role_bounds
  BEFORE INSERT OR UPDATE ON public.invitations
  FOR EACH ROW EXECUTE FUNCTION private.enforce_role_assignment_bounds();

-- ----------------------------------------------------------------------------
-- 2. Non-Recursive STABLE RLS Helper Functions (SECURITY DEFINER)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.user_org_ids()
RETURNS SETOF uuid
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT om.organization_id
  FROM public.organization_members om
  WHERE om.user_id = auth.uid()
    AND om.status = 'active';
$$;

CREATE OR REPLACE FUNCTION private.has_org_role(p_org_id uuid, p_role_keys text[])
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    JOIN public.roles r ON r.id = om.role_id
    WHERE om.organization_id = p_org_id
      AND om.user_id = auth.uid()
      AND om.status = 'active'
      AND r.key = ANY(p_role_keys)
  );
$$;

CREATE OR REPLACE FUNCTION private.has_org_permission(p_org_id uuid, p_permission_key text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members om
    JOIN public.role_permissions rp ON rp.role_id = om.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE om.organization_id = p_org_id
      AND om.user_id = auth.uid()
      AND om.status = 'active'
      AND p.key = p_permission_key
  );
$$;

CREATE OR REPLACE FUNCTION private.shares_org_with_user(p_target_user_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members my_m
    JOIN public.organization_members target_m
      ON target_m.organization_id = my_m.organization_id
    WHERE my_m.user_id = auth.uid()
      AND my_m.status = 'active'
      AND target_m.user_id = p_target_user_id
      AND target_m.status = 'active'
  );
$$;

-- Publicly callable wrappers for application & module RLS checks (always uses auth.uid())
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

CREATE OR REPLACE FUNCTION public.user_has_org_permission(p_organization_id uuid, p_permission_key text)
RETURNS boolean
LANGUAGE sql
SECURITY INVOKER
STABLE
SET search_path = ''
AS $$
  SELECT private.has_org_permission(p_organization_id, p_permission_key);
$$;

REVOKE ALL ON FUNCTION private.user_org_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.user_org_ids() TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.has_org_role(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.has_org_role(uuid, text[]) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.has_org_permission(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.has_org_permission(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.shares_org_with_user(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.shares_org_with_user(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.is_org_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_org_member(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.has_org_permission(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_org_permission(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.user_has_org_permission(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.user_has_org_permission(uuid, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. Enable Row Level Security on ALL 12 Tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 4. RLS Policies
-- ----------------------------------------------------------------------------

-- RBAC Catalog: read-only for authenticated users; zero client write policies
CREATE POLICY "roles_select_authenticated"
  ON public.roles FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "permissions_select_authenticated"
  ON public.permissions FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY "role_permissions_select_authenticated"
  ON public.role_permissions FOR SELECT
  TO authenticated
  USING (true);

-- profiles: users can view self and co-members in shared organizations; update own non-privileged fields
CREATE POLICY "profiles_select_self_or_org_colleague"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid() OR private.shares_org_with_user(id));

CREATE POLICY "profiles_update_self_non_privileged"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND is_platform_super_admin = false
    AND (
      default_organization_id IS NULL
      OR default_organization_id IN (SELECT private.user_org_ids())
    )
  );

-- user_preferences: strictly private to owning user
CREATE POLICY "user_preferences_select_own"
  ON public.user_preferences FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "user_preferences_insert_own"
  ON public.user_preferences FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (
      active_organization_id IS NULL
      OR active_organization_id IN (SELECT private.user_org_ids())
    )
  );

CREATE POLICY "user_preferences_update_own"
  ON public.user_preferences FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND (
      active_organization_id IS NULL
      OR active_organization_id IN (SELECT private.user_org_ids())
    )
  );

-- organizations: members read; owners/admins update; creation via trusted RPC only (no direct INSERT/DELETE)
CREATE POLICY "organizations_select_member"
  ON public.organizations FOR SELECT
  TO authenticated
  USING (id IN (SELECT private.user_org_ids()));

CREATE POLICY "organizations_update_admin"
  ON public.organizations FOR UPDATE
  TO authenticated
  USING (private.has_org_role(id, ARRAY['owner', 'admin']))
  WITH CHECK (private.has_org_role(id, ARRAY['owner', 'admin']));

-- organization_members: members read same org; ZERO direct INSERT/UPDATE/DELETE policies!
-- All membership mutations MUST execute via trusted SECURITY DEFINER RPCs or server-side admin client.
CREATE POLICY "organization_members_select_same_org"
  ON public.organization_members FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

-- workspaces: org members read; org owners/admins manage
CREATE POLICY "workspaces_select_org_member"
  ON public.workspaces FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "workspaces_insert_org_admin"
  ON public.workspaces FOR INSERT
  TO authenticated
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "workspaces_update_org_admin"
  ON public.workspaces FOR UPDATE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']))
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "workspaces_delete_org_admin"
  ON public.workspaces FOR DELETE
  TO authenticated
  USING (
    private.has_org_role(organization_id, ARRAY['owner', 'admin'])
    AND is_default = false
  );

-- workspace_members: org members read; org owners/admins manage
CREATE POLICY "workspace_members_select_org_member"
  ON public.workspace_members FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "workspace_members_insert_org_admin"
  ON public.workspace_members FOR INSERT
  TO authenticated
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "workspace_members_update_org_admin"
  ON public.workspace_members FOR UPDATE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']))
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "workspace_members_delete_org_admin"
  ON public.workspace_members FOR DELETE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

-- teams: org members read; org owners/admins manage
CREATE POLICY "teams_select_org_member"
  ON public.teams FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "teams_insert_org_admin"
  ON public.teams FOR INSERT
  TO authenticated
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "teams_update_org_admin"
  ON public.teams FOR UPDATE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']))
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "teams_delete_org_admin"
  ON public.teams FOR DELETE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

-- team_members: org members read; org owners/admins manage
CREATE POLICY "team_members_select_org_member"
  ON public.team_members FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

CREATE POLICY "team_members_insert_org_admin"
  ON public.team_members FOR INSERT
  TO authenticated
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "team_members_update_org_admin"
  ON public.team_members FOR UPDATE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']))
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "team_members_delete_org_admin"
  ON public.team_members FOR DELETE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

-- invitations: only org owners/admins can view, create, or revoke invitations
CREATE POLICY "invitations_select_org_admin"
  ON public.invitations FOR SELECT
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']));

CREATE POLICY "invitations_insert_org_admin"
  ON public.invitations FOR INSERT
  TO authenticated
  WITH CHECK (
    private.has_org_role(organization_id, ARRAY['owner', 'admin'])
    AND invited_by = auth.uid()
    AND status = 'pending'
  );

CREATE POLICY "invitations_update_org_admin_revoke"
  ON public.invitations FOR UPDATE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']))
  WITH CHECK (
    private.has_org_role(organization_id, ARRAY['owner', 'admin'])
    AND status IN ('pending', 'revoked', 'expired')
  );
