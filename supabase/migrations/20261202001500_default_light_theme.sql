-- ============================================================================
-- Slate AI: Default dashboard theme to Light
-- Users can still explicitly switch between Light, Dark, and System in the UI.
-- ============================================================================

ALTER TABLE public.user_preferences
  ALTER COLUMN theme SET DEFAULT 'light';
