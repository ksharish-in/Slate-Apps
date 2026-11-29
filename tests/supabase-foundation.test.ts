/**
 * Unit & Static Security Verification Tests for the Slate AI Supabase Backend Foundation.
 * These tests run offline without fabricating external Supabase connectivity.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getAdminSupabaseEnv,
  getPublicSupabaseEnv,
  getSupabaseConfigStatus,
} from '../lib/supabase/env';
import {
  SupabaseFoundationError,
  normalizeSupabaseError,
  redactSensitiveText,
  toSafeErrorPayload,
} from '../lib/supabase/errors';
import { checkSupabaseHealth } from '../lib/supabase/health';

const MIGRATIONS_DIR = path.resolve(__dirname, '../supabase/migrations');

describe('Supabase Environment Validation', () => {
  it('accepts valid current-format publishable and secret keys', () => {
    const validEnv = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://abcdef123456.supabase.co',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_live_test_key_1234567890',
      SUPABASE_SECRET_KEY: 'sb_secret_live_test_key_1234567890',
    };

    expect(getPublicSupabaseEnv(validEnv)).toEqual({
      url: 'https://abcdef123456.supabase.co',
      publishableKey: 'sb_publishable_live_test_key_1234567890',
    });

    expect(getAdminSupabaseEnv(validEnv)).toEqual({
      url: 'https://abcdef123456.supabase.co',
      publishableKey: 'sb_publishable_live_test_key_1234567890',
      secretKey: 'sb_secret_live_test_key_1234567890',
    });
  });

  it('rejects placeholder environment values and missing credentials', () => {
    expect(() =>
      getPublicSupabaseEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'https://your-project-ref.supabase.co',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_replace_with_your_publishable_key',
      }),
    ).toThrow(SupabaseFoundationError);

    expect(() => getPublicSupabaseEnv({})).toThrowError(/Missing NEXT_PUBLIC_SUPABASE_URL/);
  });

  it('rejects placing a secret key in NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', () => {
    expect(() =>
      getPublicSupabaseEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'https://abcdef123456.supabase.co',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_accidental_leak_123456',
      }),
    ).toThrowError(/must never hold a secret key/i);
  });

  it('rejects legacy/wrong key formats in SUPABASE_SECRET_KEY', () => {
    expect(() =>
      getAdminSupabaseEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'https://abcdef123456.supabase.co',
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_valid_key_123',
        SUPABASE_SECRET_KEY: 'sb_publishable_wrong_slot_123',
      }),
    ).toThrowError(/must not be set to a publishable key/i);
  });

  it('reports unconfigured cleanly via getSupabaseConfigStatus without throwing', () => {
    const status = getSupabaseConfigStatus({});
    expect(status.publicReady).toBe(false);
    expect(status.adminReady).toBe(false);
    expect(status.issues.length).toBeGreaterThan(0);
  });
});

describe('Secure Error Handling & Health Check Honesty', () => {
  it('redacts secret tokens and JWTs from error text', () => {
    const raw =
      'Auth failed with sb_secret_abc123XYZ and Bearer token_999 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123';
    const sanitized = redactSensitiveText(raw);
    expect(sanitized).not.toContain('sb_secret_abc123XYZ');
    expect(sanitized).not.toContain('token_999');
    expect(sanitized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('maps PostgreSQL RLS error 42501 to a safe 403 payload without leaking SQL details', () => {
    const payload = toSafeErrorPayload({
      code: '42501',
      message: 'new row violates row-level security policy for table "organization_members"',
    });
    expect(payload.status).toBe(403);
    expect(payload.body.error.code).toBe('FORBIDDEN');
    expect(payload.body.error.message).not.toContain('organization_members');
  });

  it('maps unique constraint error 23505 to 409 CONFLICT', () => {
    const normalized = normalizeSupabaseError({ code: '23505', message: 'duplicate key' });
    expect(normalized.statusCode).toBe(409);
    expect(normalized.code).toBe('CONFLICT');
  });

  it('health check reports unconfigured instead of fabricating connectivity', async () => {
    const report = await checkSupabaseHealth({ env: {} });
    expect(report.status).toBe('unconfigured');
    expect(report.configured.public).toBe(false);
    expect(report.checks.authEndpoint).toBe('skipped');
    expect(report.checks.databaseApi).toBe('skipped');
    expect(report.latencyMs).toBeNull();
  });
});

describe('SQL Migration Security Invariants', () => {
  const migrationFiles = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const fullSql = migrationFiles
    .map((f) => fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'))
    .join('\n');

  const requiredTables = [
    'profiles',
    'organizations',
    'organization_members',
    'workspaces',
    'workspace_members',
    'teams',
    'team_members',
    'roles',
    'permissions',
    'role_permissions',
    'invitations',
    'user_preferences',
  ];

  it('creates all 12 required tables and enables RLS on every one of them', () => {
    for (const table of requiredTables) {
      expect(fullSql).toMatch(new RegExp(`CREATE TABLE public\\.${table}\\b`));
      expect(fullSql).toMatch(
        new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY;`),
      );
    }
  });

  it('forbids direct client INSERT/UPDATE/DELETE policies on organization_members and RBAC catalog', () => {
    expect(fullSql).not.toMatch(/ON public\.organization_members FOR (INSERT|UPDATE|DELETE)/i);
    expect(fullSql).not.toMatch(/ON public\.(roles|permissions|role_permissions) FOR (INSERT|UPDATE|DELETE)/i);
  });

  it('sets an empty search_path on every SECURITY DEFINER function', () => {
    const sqlWithoutComments = fullSql.replace(/--.*$/gm, '');
    const definerBlocks = sqlWithoutComments.match(/SECURITY DEFINER[\s\S]{0,120}/g) ?? [];
    expect(definerBlocks.length).toBeGreaterThanOrEqual(8);
    for (const block of definerBlocks) {
      expect(block).toContain("SET search_path = ''");
    }
  });
});

describe('Admin Client Server-Only Runtime Guard', () => {
  it('throws SERVER_ONLY_VIOLATION if executed in a browser-like runtime', async () => {
    const { createAdminSupabaseClient } = await import('../lib/supabase/admin');
    const originalWindow = (globalThis as { window?: unknown }).window;
    try {
      (globalThis as { window?: unknown }).window = {};
      expect(() => createAdminSupabaseClient()).toThrowError(/strictly server-only/i);
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = originalWindow;
      }
    }
  });
});
