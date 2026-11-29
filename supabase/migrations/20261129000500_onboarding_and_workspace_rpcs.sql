-- ============================================================================
-- Migration 0005: Organization Onboarding & Workspace Management Trusted RPCs
-- Adds account_type ('individual' | 'business') and server-enforced RPCs so
-- browser payloads can never forge user IDs, organization IDs, or roles.
-- ============================================================================

-- 1. Track individual vs business workspace type on organizations
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS account_type text NOT NULL DEFAULT 'business'
  CHECK (account_type IN ('individual', 'business'));

-- 2. Replace create_organization_with_owner to support account_type, initial
--    workspace name, and race-safe unique slug generation
DROP FUNCTION IF EXISTS public.create_organization_with_owner(text, text);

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

  -- Retry slug suffixing atomically on unique_violation to guarantee unique slug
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

  -- Assign creator strictly as owner of THIS newly created organization only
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

-- ----------------------------------------------------------------------------
-- 3. create_org_workspace
-- Creates a new workspace in an organization after verifying workspace.manage
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_org_workspace(
  p_organization_id uuid,
  p_name text,
  p_description text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  name text,
  slug text,
  description text,
  is_default boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_clean_name text := trim(coalesce(p_name, ''));
  v_base_slug text;
  v_candidate_slug text;
  v_admin_role_id uuid;
  v_ws_id uuid;
  v_attempt integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.has_org_permission(p_organization_id, 'workspace.manage') THEN
    RAISE EXCEPTION 'Forbidden: insufficient permissions to create workspaces' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Workspace name must be between 2 and 120 characters' USING ERRCODE = '22023';
  END IF;

  v_base_slug := trim(both '-' from regexp_replace(lower(regexp_replace(v_clean_name, '[^a-z0-9-]+', '-', 'g')), '-{2,}', '-', 'g'));
  IF char_length(v_base_slug) < 3 THEN
    v_base_slug := 'ws-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  END IF;
  v_base_slug := left(v_base_slug, 54);

  SELECT r.id INTO v_admin_role_id FROM public.roles r WHERE r.key = 'admin';

  LOOP
    v_attempt := v_attempt + 1;
    IF v_attempt = 1 THEN
      v_candidate_slug := v_base_slug;
    ELSE
      v_candidate_slug := left(v_base_slug, 54) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 5);
    END IF;

    BEGIN
      INSERT INTO public.workspaces (organization_id, name, slug, description, is_default, created_by)
      VALUES (p_organization_id, v_clean_name, v_candidate_slug, nullif(trim(coalesce(p_description, '')), ''), false, v_user_id)
      RETURNING workspaces.id INTO v_ws_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt >= 8 THEN
        RAISE EXCEPTION 'Unable to allocate unique workspace slug' USING ERRCODE = '23505';
      END IF;
    END;
  END LOOP;

  INSERT INTO public.workspace_members (organization_id, workspace_id, user_id, role_id, created_by)
  VALUES (p_organization_id, v_ws_id, v_user_id, v_admin_role_id, v_user_id)
  ON CONFLICT (workspace_id, user_id) DO NOTHING;

  RETURN QUERY
    SELECT w.id, w.organization_id, w.name, w.slug, w.description, w.is_default
    FROM public.workspaces w
    WHERE w.id = v_ws_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. rename_org_workspace
-- Derives organization_id authoritatively from workspaces table and enforces RBAC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.rename_org_workspace(
  p_workspace_id uuid,
  p_name text,
  p_description text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  name text,
  slug text,
  description text,
  is_default boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_org_id uuid;
  v_clean_name text := trim(coalesce(p_name, ''));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Workspace name must be between 2 and 120 characters' USING ERRCODE = '22023';
  END IF;

  SELECT w.organization_id INTO v_org_id
  FROM public.workspaces w
  WHERE w.id = p_workspace_id
    AND w.archived_at IS NULL;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Workspace not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT private.has_org_permission(v_org_id, 'workspace.manage') THEN
    RAISE EXCEPTION 'Forbidden: insufficient permissions to rename workspace' USING ERRCODE = '42501';
  END IF;

  UPDATE public.workspaces w
  SET name = v_clean_name,
      description = CASE WHEN p_description IS NULL THEN w.description ELSE nullif(trim(p_description), '') END,
      updated_at = now()
  WHERE w.id = p_workspace_id;

  RETURN QUERY
    SELECT w.id, w.organization_id, w.name, w.slug, w.description, w.is_default
    FROM public.workspaces w
    WHERE w.id = p_workspace_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. manage_workspace_member & remove_workspace_member
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.manage_workspace_member(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_role_key text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
  v_role_id uuid;
  v_is_org_member boolean;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_role_key IN ('owner', 'platform_super_admin') THEN
    RAISE EXCEPTION 'Forbidden: role "%" cannot be assigned to workspace memberships', p_role_key USING ERRCODE = '42501';
  END IF;

  SELECT w.organization_id INTO v_org_id
  FROM public.workspaces w
  WHERE w.id = p_workspace_id AND w.archived_at IS NULL;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Workspace not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT private.has_org_permission(v_org_id, 'workspace.manage') THEN
    RAISE EXCEPTION 'Forbidden: insufficient permissions to manage workspace members' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.organization_members om
    WHERE om.organization_id = v_org_id
      AND om.user_id = p_target_user_id
      AND om.status = 'active'
  ) INTO v_is_org_member;

  IF NOT v_is_org_member THEN
    RAISE EXCEPTION 'Target user must be an active organization member' USING ERRCODE = '23503';
  END IF;

  SELECT r.id INTO v_role_id
  FROM public.roles r
  WHERE r.key = p_role_key AND r.is_assignable_by_org = true;

  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'Invalid workspace role' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.workspace_members (organization_id, workspace_id, user_id, role_id, created_by)
  VALUES (v_org_id, p_workspace_id, p_target_user_id, v_role_id, v_actor_id)
  ON CONFLICT (workspace_id, user_id) DO UPDATE
    SET role_id = EXCLUDED.role_id,
        updated_at = now();

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_workspace_member(
  p_workspace_id uuid,
  p_target_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT w.organization_id INTO v_org_id
  FROM public.workspaces w
  WHERE w.id = p_workspace_id;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Workspace not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT private.has_org_permission(v_org_id, 'workspace.manage') THEN
    RAISE EXCEPTION 'Forbidden: insufficient permissions to remove workspace members' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.workspace_members
  WHERE workspace_id = p_workspace_id
    AND organization_id = v_org_id
    AND user_id = p_target_user_id;

  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. create_organization_invitation, revoke_organization_invitation & get_invitation_preview
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_organization_invitation(
  p_organization_id uuid,
  p_email text,
  p_role_key text,
  p_token_hash text,
  p_workspace_id uuid DEFAULT NULL,
  p_expires_in_hours integer DEFAULT 168
)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  workspace_id uuid,
  email text,
  role_key text,
  status text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_clean_email text := lower(trim(coalesce(p_email, '')));
  v_role_id uuid;
  v_actor_role_key text;
  v_inv_id uuid;
  v_expires timestamptz;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT private.has_org_permission(p_organization_id, 'members.invite') THEN
    RAISE EXCEPTION 'Forbidden: insufficient permissions to invite users' USING ERRCODE = '42501';
  END IF;

  IF v_clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Valid email address is required' USING ERRCODE = '22023';
  END IF;

  IF p_token_hash IS NULL OR char_length(p_token_hash) <> 64 THEN
    RAISE EXCEPTION 'Valid SHA-256 token hash is required' USING ERRCODE = '22023';
  END IF;

  IF p_role_key IN ('owner', 'platform_super_admin') THEN
    RAISE EXCEPTION 'Forbidden: cannot invite users with role "%"', p_role_key USING ERRCODE = '42501';
  END IF;

  SELECT r.key INTO v_actor_role_key
  FROM public.organization_members om
  JOIN public.roles r ON r.id = om.role_id
  WHERE om.organization_id = p_organization_id
    AND om.user_id = v_actor_id
    AND om.status = 'active';

  -- Only organization owners may invite admins
  IF p_role_key = 'admin' AND v_actor_role_key <> 'owner' THEN
    RAISE EXCEPTION 'Forbidden: only organization owners can invite admins' USING ERRCODE = '42501';
  END IF;

  SELECT r.id INTO v_role_id
  FROM public.roles r
  WHERE r.key = p_role_key AND r.is_assignable_by_org = true;

  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'Invalid invitation role' USING ERRCODE = '22023';
  END IF;

  IF p_workspace_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.workspaces w
      WHERE w.id = p_workspace_id
        AND w.organization_id = p_organization_id
        AND w.archived_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Specified workspace does not belong to this organization' USING ERRCODE = '23503';
    END IF;
  END IF;

  -- Mark any previously expired pending invites for this org/email as expired
  UPDATE public.invitations i
  SET status = 'expired', updated_at = now()
  WHERE i.organization_id = p_organization_id
    AND lower(i.email) = v_clean_email
    AND i.status = 'pending'
    AND i.expires_at <= now();

  v_expires := now() + make_interval(hours => greatest(1, least(coalesce(p_expires_in_hours, 168), 720)));

  INSERT INTO public.invitations (
    organization_id, workspace_id, email, role_id, token_hash, status, invited_by, expires_at
  )
  VALUES (
    p_organization_id, p_workspace_id, v_clean_email, v_role_id, p_token_hash, 'pending', v_actor_id, v_expires
  )
  RETURNING invitations.id INTO v_inv_id;

  RETURN QUERY
    SELECT i.id, i.organization_id, i.workspace_id, i.email, p_role_key, i.status, i.expires_at
    FROM public.invitations i
    WHERE i.id = v_inv_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_organization_invitation(
  p_invitation_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_org_id uuid;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT i.organization_id INTO v_org_id
  FROM public.invitations i
  WHERE i.id = p_invitation_id;

  IF v_org_id IS NULL THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT private.has_org_permission(v_org_id, 'members.invite') THEN
    RAISE EXCEPTION 'Forbidden: insufficient permissions to revoke invitation' USING ERRCODE = '42501';
  END IF;

  UPDATE public.invitations
  SET status = 'revoked',
      updated_at = now()
  WHERE id = p_invitation_id
    AND status = 'pending';

  RETURN true;
END;
$$;

-- Safe non-sensitive preview of an invitation by raw token (usable by anon/authenticated)
CREATE OR REPLACE FUNCTION public.get_invitation_preview(
  p_raw_token text
)
RETURNS TABLE (
  organization_name text,
  workspace_name text,
  role_name text,
  role_key text,
  invited_email_masked text,
  status text,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_token_hash text;
BEGIN
  IF p_raw_token IS NULL OR char_length(trim(p_raw_token)) < 16 THEN
    RETURN;
  END IF;

  v_token_hash := encode(extensions.digest(trim(p_raw_token), 'sha256'), 'hex');

  RETURN QUERY
    SELECT
      o.name,
      w.name,
      r.name,
      r.key,
      -- Mask local-part of email before sign-in to protect PII
      left(split_part(i.email, '@', 1), 2) || '***@' || split_part(i.email, '@', 2),
      CASE WHEN i.status = 'pending' AND i.expires_at <= now() THEN 'expired' ELSE i.status END,
      i.expires_at
    FROM public.invitations i
    JOIN public.organizations o ON o.id = i.organization_id
    JOIN public.roles r ON r.id = i.role_id
    LEFT JOIN public.workspaces w ON w.id = i.workspace_id
    WHERE i.token_hash = v_token_hash
    LIMIT 1;
END;
$$;

-- Restrict RPC permissions explicitly
REVOKE ALL ON FUNCTION public.create_organization_with_owner(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_organization_with_owner(text, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_org_workspace(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_org_workspace(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.rename_org_workspace(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rename_org_workspace(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.manage_workspace_member(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.manage_workspace_member(uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.remove_workspace_member(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_workspace_member(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_organization_invitation(uuid, text, text, text, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_organization_invitation(uuid, text, text, text, uuid, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.revoke_organization_invitation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_organization_invitation(uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_invitation_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_invitation_preview(text) TO anon, authenticated, service_role;
