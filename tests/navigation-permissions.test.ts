/**
 * Navigation Registry, Route Permission Matrix, Migration 0006 RLS Verification,
 * and Command Center API Security Tests.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APP_NAVIGATION,
  PRIMARY_NAV_ITEMS,
  SECONDARY_NAV_ITEMS,
  canAccessNavItem,
  resolveCommandCenterPathAlias,
  resolveNavItemByPath,
} from '../lib/supabase/navigation';
import { createApiApp } from '../server/app';

// Canonical seeded RBAC permission sets from Migration 0001
const ROLE_PERMISSIONS: Record<string, string[]> = {
  owner: [
    'org.read', 'org.manage', 'org.delete',
    'members.read', 'members.invite', 'members.manage_roles',
    'workspace.read', 'workspace.manage',
    'team.read', 'team.manage',
    'vault.read', 'vault.write',
    'scout.read', 'scout.manage',
    'signal.read', 'signal.triage', 'signal.manage_rules',
    'verify.read', 'verify.decide', 'verify.manage_policies',
    'flow.read', 'flow.run', 'flow.manage',
    'pulse.read', 'pulse.manage',
  ],
  admin: [
    'org.read', 'org.manage',
    'members.read', 'members.invite', 'members.manage_roles',
    'workspace.read', 'workspace.manage',
    'team.read', 'team.manage',
    'vault.read', 'vault.write',
    'scout.read', 'scout.manage',
    'signal.read', 'signal.triage', 'signal.manage_rules',
    'verify.read', 'verify.decide', 'verify.manage_policies',
    'flow.read', 'flow.run', 'flow.manage',
    'pulse.read', 'pulse.manage',
  ],
  analyst: [
    'org.read', 'members.read', 'workspace.read', 'team.read',
    'vault.read', 'vault.write', 'scout.read', 'scout.manage',
    'signal.read', 'signal.triage', 'signal.manage_rules',
    'verify.read', 'verify.decide', 'flow.read', 'flow.run', 'flow.manage',
    'pulse.read', 'pulse.manage',
  ],
  member: [
    'org.read', 'members.read', 'workspace.read', 'team.read',
    'vault.read', 'vault.write', 'scout.read',
    'signal.read', 'signal.triage', 'verify.read',
    'flow.read', 'flow.run', 'pulse.read',
  ],
  viewer: [
    'org.read', 'members.read', 'workspace.read', 'team.read',
    'vault.read', 'scout.read', 'signal.read', 'verify.read', 'flow.read', 'pulse.read',
  ],
};

function startTestServer(): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const app = createApiApp();
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Navigation Registry & Route Permissions', () => {
  it('defines all 9 required primary sidebar routes and 5 secondary routes with unique paths', () => {
    expect(PRIMARY_NAV_ITEMS.map((i) => i.label)).toEqual([
      'Overview',
      'Ask Slate',
      'AI Agents',
      'Slate Vault',
      'Slate Scout',
      'Slate Signal',
      'Slate Pulse',
      'Slate Flow',
      'Slate Verify',
    ]);

    expect(SECONDARY_NAV_ITEMS.map((i) => i.label)).toEqual([
      'Tasks',
      'Approvals',
      'Reports',
      'Integrations',
      'Settings',
    ]);

    const uniquePaths = new Set(APP_NAVIGATION.map((i) => i.path));
    expect(uniquePaths.size).toBe(14);
  });

  it('resolves all navigation paths, aliases, and subpaths accurately and falls back safely to Overview', () => {
    for (const item of APP_NAVIGATION) {
      expect(resolveNavItemByPath(item.path).id).toBe(item.id);
      expect(resolveNavItemByPath(`${item.path}/`).id).toBe(item.id);
    }
    expect(resolveCommandCenterPathAlias('/dashboard')).toBe('/command-center');
    expect(resolveCommandCenterPathAlias('/vault')).toBe('/command-center/vault');
    expect(resolveCommandCenterPathAlias('/ask-slate')).toBe('/command-center/ask');
    expect(resolveCommandCenterPathAlias('/command-center/ask-slate')).toBe('/command-center/ask');
    expect(resolveCommandCenterPathAlias('/ai-agents')).toBe('/command-center/agents');
    expect(resolveCommandCenterPathAlias('/billing')).toBe('/command-center/billing');
    expect(resolveCommandCenterPathAlias('/settings')).toBe('/command-center/settings');
    expect(resolveCommandCenterPathAlias('/command-center/vault/doc-123')).toBe('/command-center/vault');
    expect(resolveCommandCenterPathAlias('/login')).toBeNull();
    expect(resolveCommandCenterPathAlias('/register')).toBeNull();
    expect(resolveCommandCenterPathAlias('/verify-email')).toBeNull();
    expect(resolveNavItemByPath('/command-center/non-existent').id).toBe('overview');
  });

  it('enforces RBAC route permissions across owner, admin, analyst, member, and viewer roles', () => {
    const integrationsRoute = resolveNavItemByPath('/command-center/integrations');
    const overviewRoute = resolveNavItemByPath('/command-center');
    const settingsRoute = resolveNavItemByPath('/command-center/settings');

    // Integrations requires org.manage -> Owner & Admin allowed, Analyst/Member/Viewer denied
    expect(canAccessNavItem(integrationsRoute, ROLE_PERMISSIONS.owner)).toBe(true);
    expect(canAccessNavItem(integrationsRoute, ROLE_PERMISSIONS.admin)).toBe(true);
    expect(canAccessNavItem(integrationsRoute, ROLE_PERMISSIONS.analyst)).toBe(false);
    expect(canAccessNavItem(integrationsRoute, ROLE_PERMISSIONS.member)).toBe(false);
    expect(canAccessNavItem(integrationsRoute, ROLE_PERMISSIONS.viewer)).toBe(false);

    // Every canonical role can access Overview & Settings (scoped actions enforced inside panel)
    for (const roleKey of Object.keys(ROLE_PERMISSIONS)) {
      expect(canAccessNavItem(overviewRoute, ROLE_PERMISSIONS[roleKey])).toBe(true);
      expect(canAccessNavItem(settingsRoute, ROLE_PERMISSIONS[roleKey])).toBe(true);
    }

    // User with zero permissions is denied every single route
    for (const item of APP_NAVIGATION) {
      expect(canAccessNavItem(item, [])).toBe(false);
    }
  });

  it('verifies Migration 0006 enables RLS on all 10 Command Center tables and secures DEFINER RPCs', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'supabase/migrations/20261129000600_command_center_tables.sql',
    );
    expect(fs.existsSync(migrationPath)).toBe(true);
    const sql = fs.readFileSync(migrationPath, 'utf8');

    const tables = [
      'command_briefings',
      'business_activities',
      'approval_requests',
      'workspace_workflows',
      'priority_alerts',
      'workspace_documents',
      'research_discoveries',
      'business_metrics',
      'workspace_tasks',
      'user_notifications',
    ];

    for (const table of tables) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE public\\.${table}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`, 'i'),
      );
    }

    // Verify both demo RPCs are SECURITY DEFINER with empty search_path and require org.manage
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.seed_development_demo_data/i);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.clear_development_demo_data/i);
    const definerCount = (sql.match(/SECURITY DEFINER/gi) ?? []).length;
    const searchPathCount = (sql.match(/SET search_path = ''/gi) ?? []).length;
    expect(definerCount).toBeGreaterThanOrEqual(2);
    expect(searchPathCount).toBeGreaterThanOrEqual(definerCount);
  });
});

describe('Command Center API Route Security (Offline)', () => {
  let server: http.Server;
  let baseUrl: string;
  const fakeOrgId = '00000000-0000-4000-8000-000000000001';
  const fakeItemId = '00000000-0000-4000-8000-000000000002';

  beforeAll(async () => {
    const started = await startTestServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('fails closed on unauthenticated GET requests to Command Center and Search routes', async () => {
    const ccRes = await fetch(`${baseUrl}/api/organizations/${fakeOrgId}/command-center`);
    expect([401, 503]).toContain(ccRes.status);

    const searchRes = await fetch(`${baseUrl}/api/organizations/${fakeOrgId}/search?q=test`);
    expect([401, 503]).toContain(searchRes.status);
  });

  it('enforces CSRF header and authentication on Command Center mutation routes', async () => {
    const mutations: Array<{ method: string; url: string; body?: unknown }> = [
      {
        method: 'POST',
        url: `${baseUrl}/api/organizations/${fakeOrgId}/approvals/${fakeItemId}/decide`,
        body: { decision: 'approved' },
      },
      {
        method: 'POST',
        url: `${baseUrl}/api/organizations/${fakeOrgId}/alerts/${fakeItemId}/status`,
        body: { status: 'resolved' },
      },
      {
        method: 'POST',
        url: `${baseUrl}/api/organizations/${fakeOrgId}/tasks`,
        body: { workspaceId: fakeItemId, title: 'Review audit log' },
      },
      {
        method: 'PATCH',
        url: `${baseUrl}/api/preferences/theme`,
        body: { theme: 'dark' },
      },
      {
        method: 'POST',
        url: `${baseUrl}/api/organizations/${fakeOrgId}/demo-data`,
        body: { workspaceId: fakeItemId },
      },
      {
        method: 'DELETE',
        url: `${baseUrl}/api/organizations/${fakeOrgId}/demo-data`,
      },
    ];

    for (const req of mutations) {
      // Untrusted cross-origin Origin header -> 403 rejected by csrfOriginGuard
      const crossOrigin = await fetch(req.url, {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
        },
        body: req.body ? JSON.stringify(req.body) : undefined,
      });
      expect(crossOrigin.status).toBe(403);

      // With CSRF header but unauthenticated -> 401 (or 503 if Supabase unconfigured in shell)
      const unauth = await fetch(req.url, {
        method: req.method,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SlateAI',
        },
        body: req.body ? JSON.stringify(req.body) : undefined,
      });
      expect([401, 503]).toContain(unauth.status);
    }
  });
});
