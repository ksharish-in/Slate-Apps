-- ============================================================================
-- Migration 0004: Trusted Database Functions for Sensitive Tenancy Operations
-- Prevents self-escalation and enforces atomic multi-table tenancy invariants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. create_organization_with_owner
-- Atomically creates a brand-new organization, assigns the calling authenticated
-- user as its initial owner, creates the default workspace, and links preferences.
-- Users cannot use this to join or elevate within an existing organization.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_organization_with_owner(
  p_name text,
  p_slug text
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
  v_clean_slug text := lower(trim(coalesce(p_slug, '')));
  v_owner_role_id uuid;
  v_admin_role_id uuid;
  v_org_id uuid;
  v_ws_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_clean_name) < 2 OR char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'Organization name must be between 2 and 120 characters' USING ERRCODE = '22023';
  END IF;

  IF v_clean_slug !~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$' THEN
    RAISE EXCEPTION 'Organization slug must be 3-63 lowercase alphanumeric characters or hyphens' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_owner_role_id FROM public.roles WHERE key = 'owner';
  SELECT id INTO v_admin_role_id FROM public.roles WHERE key = 'admin';

  IF v_owner_role_id IS NULL OR v_admin_role_id IS NULL THEN
    RAISE EXCEPTION 'Required system roles are missing' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.organizations (name, slug, created_by)
  VALUES (v_clean_name, v_clean_slug, v_user_id)
  RETURNING id INTO v_org_id;

  INSERT INTO public.organization_members (organization_id, user_id, role_id, status, invited_by)
  VALUES (v_org_id, v_user_id, v_owner_role_id, 'active', v_user_id);

  INSERT INTO public.workspaces (organization_id, name, slug, description, is_default, created_by)
  VALUES (v_org_id, 'General', 'general', 'Default organization workspace', true, v_user_id)
  RETURNING id INTO v_ws_id;

  INSERT INTO public.workspace_members (organization_id, workspace_id, user_id, role_id, created_by)
  VALUES (v_org_id, v_ws_id, v_user_id, v_admin_role_id, v_user_id);

  UPDATE public.profiles
  SET default_organization_id = coalesce(default_organization_id, v_org_id),
      updated_at = now()
  WHERE id = v_user_id;

  UPDATE public.user_preferences
  SET active_organization_id = coalesce(active_organization_id, v_org_id),
      active_workspace_id = coalesce(active_workspace_id, v_ws_id),
      updated_at = now()
  WHERE user_id = v_user_id;

  RETURN QUERY SELECT v_org_id, v_ws_id, v_clean_slug;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. accept_organization_invitation
-- Validates raw invite token via SHA-256 hash, matches authenticated user's
-- email, blocks owner/platform_super_admin invites, and creates membership.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.accept_organization_invitation(
  p_raw_token text
)
RETURNS TABLE (
  organization_id uuid,
  workspace_id uuid,
  role_key text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_user_email text;
  v_token_hash text;
  v_inv RECORD;
  v_role_key text;
  v_assignable boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_raw_token IS NULL OR char_length(trim(p_raw_token)) < 16 THEN
    RAISE EXCEPTION 'Invalid invitation token' USING ERRCODE = '22023';
  END IF;

  SELECT lower(email) INTO v_user_email
  FROM auth.users
  WHERE id = v_user_id;

  IF v_user_email IS NULL THEN
    RAISE EXCEPTION 'Authenticated user email not found' USING ERRCODE = '42501';
  END IF;

  v_token_hash := encode(extensions.digest(trim(p_raw_token), 'sha256'), 'hex');

  SELECT i.*
    INTO v_inv
  FROM public.invitations i
  WHERE i.token_hash = v_token_hash
    AND i.status = 'pending'
    AND i.expires_at > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation is invalid, expired, or already used' USING ERRCODE = 'P0002';
  END IF;

  IF lower(v_inv.email) <> v_user_email THEN
    RAISE EXCEPTION 'Invitation email does not match authenticated account' USING ERRCODE = '42501';
  END IF;

  SELECT r.key, r.is_assignable_by_org
    INTO v_role_key, v_assignable
  FROM public.roles r
  WHERE r.id = v_inv.role_id;

  IF v_role_key IS NULL OR v_role_key IN ('owner', 'platform_super_admin') OR NOT v_assignable THEN
    RAISE EXCEPTION 'Invitation role is not permitted' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.organization_members (organization_id, user_id, role_id, status, invited_by)
  VALUES (v_inv.organization_id, v_user_id, v_inv.role_id, 'active', v_inv.invited_by)
  ON CONFLICT (organization_id, user_id) DO NOTHING;

  IF v_inv.workspace_id IS NOT NULL THEN
    INSERT INTO public.workspace_members (organization_id, workspace_id, user_id, role_id, created_by)
    VALUES (v_inv.organization_id, v_inv.workspace_id, v_user_id, v_inv.role_id, v_inv.invited_by)
    ON CONFLICT (workspace_id, user_id) DO NOTHING;
  END IF;

  UPDATE public.invitations
  SET status = 'accepted',
      accepted_by = v_user_id,
      accepted_at = now(),
      updated_at = now()
  WHERE id = v_inv.id;

  RETURN QUERY SELECT v_inv.organization_id, v_inv.workspace_id, v_role_key;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. update_organization_member_role
-- Enforces strict anti-escalation rules:
--   - No user can EVER assign platform_super_admin
--   - No user can EVER modify or elevate their own role
--   - Only an active owner can grant/revoke owner or admin roles
--   - An admin can only manage analyst/member/viewer roles on non-owner/non-admin targets
--   - An organization can never be left with zero active owners
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_organization_member_role(
  p_organization_id uuid,
  p_target_user_id uuid,
  p_new_role_key text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role_key text;
  v_target_role_key text;
  v_new_role_id uuid;
  v_owner_count integer;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  -- Strictly block self-role modification to eliminate self-elevation vectors
  IF v_actor_id = p_target_user_id THEN
    RAISE EXCEPTION 'Forbidden: users cannot modify their own organization role' USING ERRCODE = '42501';
  END IF;

  IF p_new_role_key = 'platform_super_admin' THEN
    RAISE EXCEPTION 'Forbidden: platform_super_admin cannot be granted via organization membership' USING ERRCODE = '42501';
  END IF;

  SELECT r.key INTO v_actor_role_key
  FROM public.organization_members om
  JOIN public.roles r ON r.id = om.role_id
  WHERE om.organization_id = p_organization_id
    AND om.user_id = v_actor_id
    AND om.status = 'active';

  IF v_actor_role_key IS NULL OR v_actor_role_key NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: insufficient organization privileges' USING ERRCODE = '42501';
  END IF;

  SELECT r.key INTO v_target_role_key
  FROM public.organization_members om
  JOIN public.roles r ON r.id = om.role_id
  WHERE om.organization_id = p_organization_id
    AND om.user_id = p_target_user_id;

  IF v_target_role_key IS NULL THEN
    RAISE EXCEPTION 'Target member not found in organization' USING ERRCODE = 'P0002';
  END IF;

  SELECT id INTO v_new_role_id
  FROM public.roles
  WHERE key = p_new_role_key
    AND scope = 'organization';

  IF v_new_role_id IS NULL THEN
    RAISE EXCEPTION 'Invalid organization role key' USING ERRCODE = '22023';
  END IF;

  -- Only an existing owner may grant/revoke owner or admin roles, or modify an owner/admin
  IF v_actor_role_key <> 'owner' THEN
    IF p_new_role_key IN ('owner', 'admin') OR v_target_role_key IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Forbidden: only organization owners can grant or modify owner/admin roles' USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Prevent demoting the last active owner
  IF v_target_role_key = 'owner' AND p_new_role_key <> 'owner' THEN
    SELECT count(*) INTO v_owner_count
    FROM public.organization_members om
    JOIN public.roles r ON r.id = om.role_id
    WHERE om.organization_id = p_organization_id
      AND om.status = 'active'
      AND r.key = 'owner';

    IF v_owner_count <= 1 THEN
      RAISE EXCEPTION 'Cannot demote the sole active organization owner' USING ERRCODE = '23514';
    END IF;
  END IF;

  UPDATE public.organization_members
  SET role_id = v_new_role_id,
      updated_at = now()
  WHERE organization_id = p_organization_id
    AND user_id = p_target_user_id;

  RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. remove_organization_member
-- Removes a member (and cascades workspace/team memberships via composite FK)
-- while protecting the sole active owner and enforcing actor hierarchy.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_organization_member(
  p_organization_id uuid,
  p_target_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id uuid := auth.uid();
  v_actor_role_key text;
  v_target_role_key text;
  v_owner_count integer;
BEGIN
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT r.key INTO v_actor_role_key
  FROM public.organization_members om
  JOIN public.roles r ON r.id = om.role_id
  WHERE om.organization_id = p_organization_id
    AND om.user_id = v_actor_id
    AND om.status = 'active';

  SELECT r.key INTO v_target_role_key
  FROM public.organization_members om
  JOIN public.roles r ON r.id = om.role_id
  WHERE om.organization_id = p_organization_id
    AND om.user_id = p_target_user_id;

  IF v_actor_role_key IS NULL OR v_target_role_key IS NULL THEN
    RAISE EXCEPTION 'Membership not found' USING ERRCODE = 'P0002';
  END IF;

  -- Users may leave voluntarily; otherwise only owner/admin may remove lower-ranked members
  IF v_actor_id <> p_target_user_id THEN
    IF v_actor_role_key NOT IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Forbidden: insufficient organization privileges' USING ERRCODE = '42501';
    END IF;

    IF v_actor_role_key = 'admin' AND v_target_role_key IN ('owner', 'admin') THEN
      RAISE EXCEPTION 'Forbidden: admins cannot remove owners or other admins' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_target_role_key = 'owner' THEN
    SELECT count(*) INTO v_owner_count
    FROM public.organization_members om
    JOIN public.roles r ON r.id = om.role_id
    WHERE om.organization_id = p_organization_id
      AND om.status = 'active'
      AND r.key = 'owner';

    IF v_owner_count <= 1 THEN
      RAISE EXCEPTION 'Cannot remove the sole active organization owner' USING ERRCODE = '23514';
    END IF;
  END IF;

  DELETE FROM public.organization_members
  WHERE organization_id = p_organization_id
    AND user_id = p_target_user_id;

  RETURN true;
END;
$$;

-- Restrict execution strictly to authenticated users and service_role
REVOKE ALL ON FUNCTION public.create_organization_with_owner(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_organization_with_owner(text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.accept_organization_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.accept_organization_invitation(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_organization_member_role(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_organization_member_role(uuid, uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.remove_organization_member(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.remove_organization_member(uuid, uuid) TO authenticated, service_role;
