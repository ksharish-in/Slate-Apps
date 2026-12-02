/**
 * Automated tests for Server-Side Screen Review Access & Interactive Sandbox.
 *
 * Verifies:
 * 1. Unauthenticated requests to protected APIs still fail closed (503).
 * 2. One-time first-run claim hashes credentials with scrypt, locks out re-claims (409),
 *    and issues a server-signed Bearer token.
 * 3. Authenticated Bearer requests load all major developed screens (Command Center,
 *    Ask Slate, AI Agents, Slate Vault, Slate Verify, Slate Flow).
 * 4. Tampered/revoked tokens are rejected, and `SLATE_REVIEW_PASSWORD` overrides any claimed hash.
 */

import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiApp } from '../server/app';
import { resetReviewModeStateForTests } from '../server/review-mode';

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

async function requestJson(
  baseUrl: string,
  method: string,
  path: string,
  opts?: { body?: unknown; token?: string },
): Promise<JsonResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SlateAI',
  };
  if (opts?.token) {
    headers.Authorization = `Bearer ${opts.token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

describe('Screen Review Access & Interactive Sandbox Security', () => {
  let server: http.Server;
  let baseUrl = '';
  const origEnvPassword = process.env.SLATE_REVIEW_PASSWORD;
  const origEnvEmail = process.env.SLATE_REVIEW_EMAIL;

  beforeAll(async () => {
    const app = createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (addr && typeof addr === 'object') {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    if (origEnvPassword === undefined) {
      delete process.env.SLATE_REVIEW_PASSWORD;
    } else {
      process.env.SLATE_REVIEW_PASSWORD = origEnvPassword;
    }
    if (origEnvEmail === undefined) {
      delete process.env.SLATE_REVIEW_EMAIL;
    } else {
      process.env.SLATE_REVIEW_EMAIL = origEnvEmail;
    }
    resetReviewModeStateForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    delete process.env.SLATE_REVIEW_PASSWORD;
    delete process.env.SLATE_REVIEW_EMAIL;
    resetReviewModeStateForTests();
  });

  it('keeps all protected APIs fail-closed without a valid Bearer token', async () => {
    const sessionRes = await requestJson(baseUrl, 'GET', '/api/auth/session');
    expect(sessionRes.status).toBe(200);
    expect(sessionRes.body.authenticated).toBe(false);
    expect((sessionRes.body.reviewAccess as { available: boolean; claimed: boolean }).available).toBe(true);
    expect((sessionRes.body.reviewAccess as { claimed: boolean }).claimed).toBe(false);

    const agentsUnauth = await requestJson(baseUrl, 'GET', '/api/agents');
    const flowUnauth = await requestJson(baseUrl, 'GET', '/api/flow/workspace');
    const vaultUnauth = await requestJson(baseUrl, 'GET', '/api/vault/spaces');
    const tampered = await requestJson(baseUrl, 'GET', '/api/agents', {
      token: 'v1.eyJzdWIiOiJmYWtlIn0.invalid-signature',
    });

    expect(agentsUnauth.status).toBe(503);
    expect(flowUnauth.status).toBe(503);
    expect(vaultUnauth.status).toBe(503);
    expect(tampered.status).toBe(503);
  });

  it('supports one-time first-run claim, locks re-claim, serves all developed screens, and revokes on logout', async () => {
    const claimRes = await requestJson(baseUrl, 'POST', '/api/review/claim', {
      body: { email: 'reviewer@example.com', password: 'StrongReviewPassword!1' },
    });
    expect(claimRes.status).toBe(201);
    const token = claimRes.body.token as string;
    expect(typeof token).toBe('string');
    const session = claimRes.body.session as {
      authenticated: boolean;
      activeOrganization: { id: string };
      activeWorkspace: { id: string };
    };
    expect(session.authenticated).toBe(true);

    // Second claim attempt must be locked (409)
    const secondClaim = await requestJson(baseUrl, 'POST', '/api/review/claim', {
      body: { email: 'attacker@example.com', password: 'AnotherPassword!2' },
    });
    expect(secondClaim.status).toBe(409);

    // Subsequent login verifies hashed password
    const badLogin = await requestJson(baseUrl, 'POST', '/api/review/login', {
      body: { email: 'reviewer@example.com', password: 'WrongPassword!9' },
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await requestJson(baseUrl, 'POST', '/api/review/login', {
      body: { email: 'reviewer@example.com', password: 'StrongReviewPassword!1' },
    });
    expect(goodLogin.status).toBe(200);

    // All developed dashboard endpoints respond cleanly with Bearer token
    const orgId = session.activeOrganization.id;
    const wsId = session.activeWorkspace.id;
    const [cc, ai, agents, vault, verify, flow] = await Promise.all([
      requestJson(baseUrl, 'GET', `/api/organizations/${orgId}/command-center?workspaceId=${wsId}`, { token }),
      requestJson(baseUrl, 'GET', '/api/ai/status', { token }),
      requestJson(baseUrl, 'GET', '/api/agents', { token }),
      requestJson(baseUrl, 'GET', '/api/vault/documents', { token }),
      requestJson(baseUrl, 'GET', '/api/verify/jobs', { token }),
      requestJson(baseUrl, 'GET', '/api/flow/workspace', { token }),
    ]);

    expect(cc.status).toBe(200);
    expect(ai.status).toBe(200);
    expect(agents.status).toBe(200);
    expect((agents.body.agents as unknown[]).length).toBe(7);
    expect(vault.status).toBe(200);
    expect((vault.body.documents as unknown[]).length).toBeGreaterThanOrEqual(4);
    expect(verify.status).toBe(200);
    expect((verify.body.jobs as unknown[]).length).toBeGreaterThanOrEqual(1);
    expect(flow.status).toBe(200);
    expect((flow.body.workflows as unknown[]).length).toBeGreaterThanOrEqual(1);

    // Logout revokes token immediately
    const logoutRes = await requestJson(baseUrl, 'POST', '/api/auth/logout', { token });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await requestJson(baseUrl, 'GET', '/api/agents', { token });
    expect(afterLogout.status).toBe(503);
  });

  it('prioritizes process.env.SLATE_REVIEW_PASSWORD over any claimed fallback credential', async () => {
    await requestJson(baseUrl, 'POST', '/api/review/claim', {
      body: { email: 'reviewer@example.com', password: 'ClaimedPassword!1' },
    });

    process.env.SLATE_REVIEW_EMAIL = 'admin@example.com';
    process.env.SLATE_REVIEW_PASSWORD = 'EnvSecretPassword!9';

    const oldLogin = await requestJson(baseUrl, 'POST', '/api/review/login', {
      body: { email: 'reviewer@example.com', password: 'ClaimedPassword!1' },
    });
    expect(oldLogin.status).toBe(401);

    const envLogin = await requestJson(baseUrl, 'POST', '/api/review/login', {
      body: { email: 'admin@example.com', password: 'EnvSecretPassword!9' },
    });
    expect(envLogin.status).toBe(200);
    expect(typeof envLogin.body.expiresAt).toBe('string');
    expect(envLogin.body.ttlSeconds).toBe(4 * 60 * 60);
  });

  it('enforces per-IP rate limiting on repeated /api/review/login attempts', async () => {
    process.env.SLATE_REVIEW_EMAIL = 'admin@example.com';
    process.env.SLATE_REVIEW_PASSWORD = 'EnvSecretPassword!9';

    let lastStatus = 401;
    for (let i = 0; i < 21; i += 1) {
      const res = await requestJson(baseUrl, 'POST', '/api/review/login', {
        body: { email: 'admin@example.com', password: 'WrongPassword!123' },
      });
      lastStatus = res.status;
    }

    expect(lastStatus).toBe(429);
  });

  it('requires valid name and email on /api/demo/login and launches personalized demo dashboard without email verification', async () => {
    const missingBody = await requestJson(baseUrl, 'POST', '/api/demo/login', {
      body: {},
    });
    expect(missingBody.status).toBe(400);

    const invalidEmail = await requestJson(baseUrl, 'POST', '/api/demo/login', {
      body: { fullName: 'Jordan Patel', email: 'not-an-email' },
    });
    expect(invalidEmail.status).toBe(400);

    const validDemo = await requestJson(baseUrl, 'POST', '/api/demo/login', {
      body: { fullName: 'Jordan Patel', email: 'Jordan.Patel@Example.org' },
    });
    expect(validDemo.status).toBe(200);
    const token = validDemo.body.token as string;
    expect(typeof token).toBe('string');

    const session = validDemo.body.session as {
      authenticated: boolean;
      isDemoSession: boolean;
      user: { fullName: string; email: string; emailVerified: boolean };
      platformAdmin: { isPlatformAdmin: boolean; role: string | null };
    };
    expect(session.authenticated).toBe(true);
    expect(session.isDemoSession).toBe(true);
    expect(session.user.fullName).toBe('Jordan Patel');
    expect(session.user.email).toBe('jordan.patel@example.org');
    expect(session.user.emailVerified).toBe(true);
    expect(session.platformAdmin.isPlatformAdmin).toBe(false);

    const vaultRes = await requestJson(baseUrl, 'GET', '/api/vault/documents', { token });
    expect(vaultRes.status).toBe(200);
    expect((vaultRes.body.documents as unknown[]).length).toBeGreaterThanOrEqual(6);
  });
});

