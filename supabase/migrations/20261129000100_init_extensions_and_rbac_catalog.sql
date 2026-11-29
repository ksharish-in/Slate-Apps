-- ============================================================================
-- Migration 0001: Extensions, Utility Triggers & RBAC Catalog
-- Tables: roles, permissions, role_permissions
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- Shared updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. roles
-- ----------------------------------------------------------------------------
CREATE TABLE public.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  description text,
  scope text NOT NULL CHECK (scope IN ('platform', 'organization', 'workspace', 'team')),
  hierarchy_rank integer NOT NULL CHECK (hierarchy_rank BETWEEN 0 AND 1000),
  is_system boolean NOT NULL DEFAULT true,
  is_assignable_by_org boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_roles_scope_rank ON public.roles (scope, hierarchy_rank DESC);

CREATE TRIGGER trg_roles_set_updated_at
  BEFORE UPDATE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. permissions
-- ----------------------------------------------------------------------------
CREATE TABLE public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_.:-]{2,96}$'),
  module text NOT NULL CHECK (module IN ('platform', 'core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify')),
  description text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_permissions_module ON public.permissions (module);

-- ----------------------------------------------------------------------------
-- 3. role_permissions
-- ----------------------------------------------------------------------------
CREATE TABLE public.role_permissions (
  role_id uuid NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role_id, permission_id)
);

CREATE INDEX idx_role_permissions_permission_id ON public.role_permissions (permission_id);

-- ----------------------------------------------------------------------------
-- Seed Canonical System Roles & Permissions (idempotent)
-- Note: platform_super_admin and owner are NOT assignable via invitations or
-- self-service operations.
-- ----------------------------------------------------------------------------
INSERT INTO public.roles (key, name, description, scope, hierarchy_rank, is_system, is_assignable_by_org)
VALUES
  ('platform_super_admin', 'Platform Super Admin', 'Internal platform-wide operator role; never assignable by tenant users.', 'platform', 1000, true, false),
  ('owner', 'Organization Owner', 'Full tenant ownership including billing, deletion, and ownership transfer.', 'organization', 900, true, false),
  ('admin', 'Organization Admin', 'Manages workspaces, teams, invitations, policies, and operational settings.', 'organization', 700, true, true),
  ('analyst', 'Intelligence Analyst', 'Full read/write access across Vault, Scout, Signal, Verify, Flow, and Pulse.', 'organization', 500, true, true),
  ('member', 'Workspace Member', 'Standard contributor able to upload knowledge, triage signals, and run flows.', 'organization', 300, true, true),
  ('viewer', 'Viewer', 'Read-only stakeholder access to permitted intelligence artifacts and dashboards.', 'organization', 100, true, true)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.permissions (key, module, description)
VALUES
  ('org.read', 'core', 'View organization profile and metadata'),
  ('org.manage', 'core', 'Update organization settings and metadata'),
  ('org.delete', 'core', 'Delete organization or transfer ownership'),
  ('members.read', 'core', 'View organization members'),
  ('members.invite', 'core', 'Create and revoke organization invitations'),
  ('members.manage_roles', 'core', 'Modify member roles and remove members'),
  ('workspace.read', 'core', 'View organization workspaces'),
  ('workspace.manage', 'core', 'Create, update, and manage workspaces and workspace members'),
  ('team.read', 'core', 'View teams and team memberships'),
  ('team.manage', 'core', 'Create, update, and manage teams and team members'),
  ('vault.read', 'vault', 'Search and view Slate Vault documents and collections'),
  ('vault.write', 'vault', 'Upload and organize Slate Vault documents'),
  ('scout.read', 'scout', 'View Slate Scout monitors, findings, and briefs'),
  ('scout.manage', 'scout', 'Create and run Slate Scout monitors and generate briefs'),
  ('signal.read', 'signal', 'View Slate Signal alerts and rules'),
  ('signal.triage', 'signal', 'Triage, assign, and resolve Slate Signals'),
  ('signal.manage_rules', 'signal', 'Create and edit Slate Signal detection rules'),
  ('verify.read', 'verify', 'View Slate Verify reviews and citations'),
  ('verify.decide', 'verify', 'Approve, flag, or reject Slate Verify reviews'),
  ('verify.manage_policies', 'verify', 'Create and update Slate Verify compliance policies'),
  ('flow.read', 'flow', 'View Slate Flow workflows and execution runs'),
  ('flow.run', 'flow', 'Trigger published Slate Flow workflows'),
  ('flow.manage', 'flow', 'Author, publish, and archive Slate Flow workflows'),
  ('pulse.read', 'pulse', 'View Slate Pulse dashboards and executive digests'),
  ('pulse.manage', 'pulse', 'Edit Slate Pulse dashboards and trigger scheduled digests')
ON CONFLICT (key) DO NOTHING;

-- Map canonical permissions to roles
WITH mapping (role_key, permission_key) AS (
  VALUES
    -- Owner gets all org & module permissions
    ('owner', 'org.read'), ('owner', 'org.manage'), ('owner', 'org.delete'),
    ('owner', 'members.read'), ('owner', 'members.invite'), ('owner', 'members.manage_roles'),
    ('owner', 'workspace.read'), ('owner', 'workspace.manage'),
    ('owner', 'team.read'), ('owner', 'team.manage'),
    ('owner', 'vault.read'), ('owner', 'vault.write'),
    ('owner', 'scout.read'), ('owner', 'scout.manage'),
    ('owner', 'signal.read'), ('owner', 'signal.triage'), ('owner', 'signal.manage_rules'),
    ('owner', 'verify.read'), ('owner', 'verify.decide'), ('owner', 'verify.manage_policies'),
    ('owner', 'flow.read'), ('owner', 'flow.run'), ('owner', 'flow.manage'),
    ('owner', 'pulse.read'), ('owner', 'pulse.manage'),

    -- Admin gets all except org.delete
    ('admin', 'org.read'), ('admin', 'org.manage'),
    ('admin', 'members.read'), ('admin', 'members.invite'), ('admin', 'members.manage_roles'),
    ('admin', 'workspace.read'), ('admin', 'workspace.manage'),
    ('admin', 'team.read'), ('admin', 'team.manage'),
    ('admin', 'vault.read'), ('admin', 'vault.write'),
    ('admin', 'scout.read'), ('admin', 'scout.manage'),
    ('admin', 'signal.read'), ('admin', 'signal.triage'), ('admin', 'signal.manage_rules'),
    ('admin', 'verify.read'), ('admin', 'verify.decide'), ('admin', 'verify.manage_policies'),
    ('admin', 'flow.read'), ('admin', 'flow.run'), ('admin', 'flow.manage'),
    ('admin', 'pulse.read'), ('admin', 'pulse.manage'),

    -- Analyst gets operational intelligence write permissions
    ('analyst', 'org.read'), ('analyst', 'members.read'),
    ('analyst', 'workspace.read'), ('analyst', 'team.read'),
    ('analyst', 'vault.read'), ('analyst', 'vault.write'),
    ('analyst', 'scout.read'), ('analyst', 'scout.manage'),
    ('analyst', 'signal.read'), ('analyst', 'signal.triage'), ('analyst', 'signal.manage_rules'),
    ('analyst', 'verify.read'), ('analyst', 'verify.decide'),
    ('analyst', 'flow.read'), ('analyst', 'flow.run'), ('analyst', 'flow.manage'),
    ('analyst', 'pulse.read'), ('analyst', 'pulse.manage'),

    -- Member gets contributor permissions
    ('member', 'org.read'), ('member', 'members.read'),
    ('member', 'workspace.read'), ('member', 'team.read'),
    ('member', 'vault.read'), ('member', 'vault.write'),
    ('member', 'scout.read'),
    ('member', 'signal.read'), ('member', 'signal.triage'),
    ('member', 'verify.read'),
    ('member', 'flow.read'), ('member', 'flow.run'),
    ('member', 'pulse.read'),

    -- Viewer gets read-only permissions
    ('viewer', 'org.read'), ('viewer', 'members.read'),
    ('viewer', 'workspace.read'), ('viewer', 'team.read'),
    ('viewer', 'vault.read'), ('viewer', 'scout.read'),
    ('viewer', 'signal.read'), ('viewer', 'verify.read'),
    ('viewer', 'flow.read'), ('viewer', 'pulse.read')
)
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM mapping m
JOIN public.roles r ON r.key = m.role_key
JOIN public.permissions p ON p.key = m.permission_key
ON CONFLICT DO NOTHING;
