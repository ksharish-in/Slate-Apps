/**
 * Public/shared exports for the Slate AI Supabase foundation.
 * Intentionally EXCLUDES `./admin` so importing `lib/supabase` can never
 * accidentally pull the server-only admin client into client bundles.
 */

export { createBrowserSupabaseClient, resetBrowserSupabaseClient } from './client';
export {
  getPublicSupabaseEnv,
  getSupabaseConfigStatus,
  type PublicSupabaseEnv,
  type SupabaseConfigStatus,
} from './env';
export {
  SupabaseFoundationError,
  normalizeSupabaseError,
  toSafeErrorPayload,
  redactSensitiveText,
  type SupabaseErrorCode,
  type SafeErrorPayload,
} from './errors';
export type {
  Database,
  Json,
  PublicTableName,
  TableRow,
  TableInsert,
  TableUpdate,
  SystemRoleKey,
  RoleScope,
  OrganizationStatus,
  PlanTier,
  MembershipStatus,
  InvitationStatus,
  ThemePreference,
} from './types';
