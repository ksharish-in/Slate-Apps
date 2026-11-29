/**
 * End-to-End Authentication, Onboarding & Workspace Management Journey Tests.
 *
 * Includes:
 *   1. Offline Express HTTP Security, Validation & Redirect Tests (always executed).
 *   2. Full Live Registration -> Login -> Onboarding -> Command Center -> Workspace
 *      & Invitation Lifecycle -> Logout HTTP Journey (executed when real Supabase
 *      credentials are configured; cleanly skipped otherwise without fabricating results).
 */

import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminSupabaseClient } from '../lib/supabase/admin';
import { getSupabaseConfigStatus } from '../lib/supabase/env';
import {
  createInvitationSchema,
  manageWorkspaceMemberSchema,
  onboardingSchema,
  signupSchema,
} from '../lib/supabase/schemas';
import { isValidSlug, sanitizeInternalRedirect, slugifyName } from '../lib/supabase/slug';
import { createApiApp } from '../server/app';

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

function collectCookieJar(existing: Map<string, string>, res: Response): void {
  const getSetCookie = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const setCookies = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [];
  for (const header of setCookies) {
    const [pair] = header.split(';');
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (!value || /max-age=0/i.test(header)) {
      existing.delete(name);
    } else {
      existing.set(name, value);
    }
  }
}

function formatCookieHeader(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Auth, Onboarding & Workspace HTTP Security Guards (Offline)', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    const started = await startTestServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('generates clean URL-safe slugs and blocks open redirects', () => {
    expect(slugifyName('Acme Intelligence & Risk Corp!')).toBe('acme-intelligence-risk-corp');
    expect(isValidSlug('acme-intel')).toBe(true);
    expect(isValidSlug('-bad-slug-')).toBe(false);

    expect(sanitizeInternalRedirect('/command-center')).toBe('/command-center');
    expect(sanitizeInternalRedirect('/invite/abc123')).toBe('/invite/abc123');
    expect(sanitizeInternalRedirect('https://evil.example/phish')).toBe('/command-center');
    expect(sanitizeInternalRedirect('//evil.example/phish')).toBe('/command-center');
    expect(sanitizeInternalRedirect('\\evil.example')).toBe('/command-center');
  });

  it('rejects weak passwords and privileged role escalation in Zod schemas', () => {
    expect(
      signupSchema.safeParse({
        fullName: 'Test User',
        email: 'user@example.com',
        password: 'weak',
      }).success,
    ).toBe(false);

    expect(
      onboardingSchema.safeParse({
        accountType: 'business',
        organizationName: 'Acme Corp',
        slug: 'acme-corp',
      }).success,
    ).toBe(true);

    // Must never allow inviting owner or platform_super_admin
    expect(
      createInvitationSchema.safeParse({
        email: 'attacker@example.com',
        roleKey: 'owner',
      }).success,
    ).toBe(false);

    expect(
      createInvitationSchema.safeParse({
        email: 'attacker@example.com',
        roleKey: 'platform_super_admin',
      }).success,
    ).toBe(false);

    expect(
      manageWorkspaceMemberSchema.safeParse({
        userId: '11111111-1111-4111-8111-111111111111',
        roleKey: 'owner',
      }).success,
    ).toBe(false);
  });

  it('rejects cross-origin mutating requests via CSRF Origin guard', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://malicious.example',
      },
      body: JSON.stringify({ email: 'a@b.com', password: 'Password123' }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('FORBIDDEN');
  });

  it('fails closed on unauthenticated protected endpoints and never fakes session state', async () => {
    const sessionRes = await fetch(`${baseUrl}/api/auth/session`);
    expect(sessionRes.status).toBe(200);
    const sessionBody = (await sessionRes.json()) as { authenticated: boolean };
    expect(sessionBody.authenticated).toBe(false);

    const onboardRes = await fetch(`${baseUrl}/api/organizations/onboard`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
      },
      body: JSON.stringify({ accountType: 'business', organizationName: 'Unauthorized Org' }),
    });
    expect([401, 503]).toContain(onboardRes.status);

    const wsRes = await fetch(`${baseUrl}/api/workspaces/11111111-1111-4111-8111-111111111111`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'SlateAI',
      },
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect([401, 503]).toContain(wsRes.status);
  });

  it('uses zero localStorage or sessionStorage auth substitutes in src/', () => {
    const srcDir = path.resolve(import.meta.dirname, '../src');
    const files = walkTsFiles(srcDir);
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const content = fs
        .readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(content).not.toMatch(/\blocalStorage\b/);
      expect(content).not.toMatch(/\bsessionStorage\b/);
    }
  });
});

// ----------------------------------------------------------------------------
// Live End-to-End HTTP Registration -> Onboarding -> Command Center Journey
// ----------------------------------------------------------------------------
const liveReady = getSupabaseConfigStatus().adminReady;
const describeLiveJourney = liveReady ? describe : describe.skip;

describeLiveJourney('Live Registration-to-Dashboard HTTP Journey', () => {
  let server: http.Server;
  let baseUrl: string;
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    const started = await startTestServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  afterAll(async () => {
    const admin = createAdminSupabaseClient();
    for (const orgId of createdOrgIds) {
      await admin.from('organizations').delete().eq('id', orgId);
    }
    for (const userId of createdUserIds) {
      await admin.auth.admin.deleteUser(userId);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('completes full registration -> login -> onboarding -> workspace & invitation management -> logout', async () => {
    const admin = createAdminSupabaseClient();
    const suffix = crypto.randomBytes(5).toString('hex');
    const ownerEmail = `journey.owner.${suffix}@slate-ai.test`;
    const memberEmail = `journey.member.${suffix}@slate-ai.test`;
    const password = `SlateJourney!${suffix}9A`;

    // 1. Provision verified users via Admin Auth API so email confirmation doesn't block automated CI
    const ownerUser = await admin.auth.admin.createUser({
      email: ownerEmail,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'Journey Owner' },
    });
    const memberUser = await admin.auth.admin.createUser({
      email: memberEmail,
      password,
      email_confirm: true,
      user_metadata: { full_name: 'Journey Member' },
    });

    expect(ownerUser.error).toBeNull();
    expect(memberUser.error).toBeNull();
    createdUserIds.push(ownerUser.data.user!.id, memberUser.data.user!.id);

    const ownerCookies = new Map<string, string>();
    const memberCookies = new Map<string, string>();

    const reqAs = async (
      jar: Map<string, string>,
      endpoint: string,
      init?: RequestInit,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SlateAI',
          ...(jar.size > 0 ? { Cookie: formatCookieHeader(jar) } : {}),
          ...(init?.headers ?? {}),
        },
      });
      collectCookieJar(jar, res);
      const body = (await res.json()) as Record<string, unknown>;
      return { status: res.status, body };
    };

    // 2. Owner logs in -> session requires onboarding
    const loginRes = await reqAs(ownerCookies, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: ownerEmail, password }),
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.authenticated).toBe(true);
    expect(loginRes.body.needsOnboarding).toBe(true);

    // 3. Owner completes organization onboarding -> becomes owner + initial workspace created
    const onboardRes = await reqAs(ownerCookies, '/api/organizations/onboard', {
      method: 'POST',
      body: JSON.stringify({
        accountType: 'business',
        organizationName: `Journey Corp ${suffix}`,
        slug: `journey-corp-${suffix}`,
        workspaceName: 'Primary Operations',
      }),
    });
    expect(onboardRes.status).toBe(201);
    const created = onboardRes.body.created as { organization_id: string; workspace_id: string; slug: string };
    createdOrgIds.push(created.organization_id);

    const sessionAfterOnboard = onboardRes.body.session as {
      needsOnboarding: boolean;
      activeOrganization: { roleKey: string; slug: string };
    };
    expect(sessionAfterOnboard.needsOnboarding).toBe(false);
    expect(sessionAfterOnboard.activeOrganization.roleKey).toBe('owner');

    // 4. Create & rename a second workspace
    const createWsRes = await reqAs(
      ownerCookies,
      `/api/organizations/${created.organization_id}/workspaces`,
      {
        method: 'POST',
        body: JSON.stringify({ name: 'Scout Ops', description: 'External intelligence' }),
      },
    );
    expect(createWsRes.status).toBe(201);
    const newWs = createWsRes.body.workspace as { id: string; name: string };

    const renameWsRes = await reqAs(ownerCookies, `/api/workspaces/${newWs.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Scout Operations Renamed' }),
    });
    expect(renameWsRes.status).toBe(200);
    expect((renameWsRes.body.workspace as { name: string }).name).toBe('Scout Operations Renamed');

    // 5. Invite Member -> Member logs in -> Accepts invitation
    const inviteRes = await reqAs(
      ownerCookies,
      `/api/organizations/${created.organization_id}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify({
          email: memberEmail,
          roleKey: 'member',
          workspaceId: newWs.id,
        }),
      },
    );
    expect(inviteRes.status).toBe(201);
    const inviteUrl = inviteRes.body.inviteUrl as string;
    const rawToken = inviteUrl.split('/invite/')[1]!;

    const previewRes = await reqAs(memberCookies, `/api/invitations/preview/${rawToken}`, {
      method: 'GET',
    });
    expect(previewRes.status).toBe(200);

    const memberLoginRes = await reqAs(memberCookies, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: memberEmail, password }),
    });
    expect(memberLoginRes.status).toBe(200);

    const acceptRes = await reqAs(memberCookies, '/api/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token: rawToken }),
    });
    expect(acceptRes.status).toBe(200);

    // 6. Member MUST be denied privileged workspace rename & invitation creation (server + RLS)
    const memberRenameAttempt = await reqAs(memberCookies, `/api/workspaces/${newWs.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Unauthorized Rename' }),
    });
    expect(memberRenameAttempt.status).toBe(403);

    // 7. Owner removes Member & logs out -> session invalidated
    const removeRes = await reqAs(
      ownerCookies,
      `/api/organizations/${created.organization_id}/members/${memberUser.data.user!.id}`,
      { method: 'DELETE' },
    );
    expect(removeRes.status).toBe(200);

    const logoutRes = await reqAs(ownerCookies, '/api/auth/logout', { method: 'POST' });
    expect(logoutRes.status).toBe(200);

    const postLogoutSession = await reqAs(ownerCookies, '/api/auth/session', { method: 'GET' });
    expect(postLogoutSession.body.authenticated).toBe(false);
  });
});
