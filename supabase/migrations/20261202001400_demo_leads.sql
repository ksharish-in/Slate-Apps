-- ============================================================================
-- Slate AI — Interactive Demo Visitor Lead Capture
-- Migration: 20261202001400_demo_leads.sql
--
-- Security invariants:
-- 1. Stores visitor name & email captured from "Try Interactive Demo" without
--    requiring email verification or creating a real tenant user account.
-- 2. RLS is enabled. Anonymous and authenticated visitors may ONLY insert
--    validated rows (write-only); they can NEVER read, update, or delete
--    other visitors' emails.
-- 3. Only platform administrators (via public.is_platform_admin()) or the
--    server-side service role can query public.demo_leads.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.demo_leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL
    CHECK (char_length(trim(full_name)) BETWEEN 2 AND 120),
  email text NOT NULL
    CHECK (
      char_length(email) <= 200
      AND email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    ),
  source text NOT NULL DEFAULT 'interactive_demo'
    CHECK (char_length(trim(source)) BETWEEN 1 AND 64),
  user_agent text
    CHECK (user_agent IS NULL OR char_length(user_agent) <= 512),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_demo_leads_email_created_at
  ON public.demo_leads (lower(email), created_at DESC);

CREATE INDEX IF NOT EXISTS idx_demo_leads_created_at
  ON public.demo_leads (created_at DESC);

ALTER TABLE public.demo_leads ENABLE ROW LEVEL SECURITY;

-- Write-only insert policy for demo entry (supports server & static fallback safely)
DROP POLICY IF EXISTS demo_leads_insert_public ON public.demo_leads;
CREATE POLICY demo_leads_insert_public
  ON public.demo_leads
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    char_length(trim(full_name)) BETWEEN 2 AND 120
    AND char_length(email) <= 200
    AND email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
  );

-- Restrict reads strictly to platform super admins (service role bypasses RLS)
DROP POLICY IF EXISTS demo_leads_select_platform_admin ON public.demo_leads;
CREATE POLICY demo_leads_select_platform_admin
  ON public.demo_leads
  FOR SELECT
  TO authenticated
  USING (public.is_platform_admin());

GRANT INSERT ON public.demo_leads TO anon, authenticated;
GRANT SELECT ON public.demo_leads TO authenticated;
