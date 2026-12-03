/**
 * Express security middleware and cookie-based @supabase/ssr request helpers.
 */

import type { NextFunction, Request, Response } from 'express';
import {
  createServerClient,
  parseCookieHeader,
  serializeCookieHeader,
  type CookieOptions,
} from '@supabase/ssr';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getPublicSupabaseEnv, getSupabaseConfigStatus } from '../lib/supabase/env';
import {
  SupabaseFoundationError,
  redactSensitiveText,
  toSafeErrorPayload,
} from '../lib/supabase/errors';
import type { Database } from '../lib/supabase/types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return req.secure;
}

const SUPABASE_JWT_REGEX = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function isLocalhostOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(origin);
}

export function extractSupabaseBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token || token.startsWith('slate_rev_')) return null;
  return SUPABASE_JWT_REGEX.test(token) ? token : null;
}

function normalizeCanonicalOrigin(origin: string): string {
  return origin
    .replace(/\/+$/, '')
    .replace(/^(https?:\/\/)www\.(one\.slateai\.dev)(:\d+)?$/i, '$1$2$3');
}

export function resolveAppOrigin(req: Request): string {
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const host =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
      : undefined) ||
    req.headers.host ||
    'localhost:3000';
  const requestOrigin = normalizeCanonicalOrigin(`${proto}://${host}`);

  const configured =
    process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.APP_URL?.trim();
  if (
    configured &&
    /^https?:\/\//i.test(configured) &&
    !configured.includes('MY_APP_URL') &&
    (!isLocalhostOrigin(configured) || isLocalhostOrigin(requestOrigin))
  ) {
    return normalizeCanonicalOrigin(configured);
  }
  return requestOrigin;
}

export function isGoogleOAuthConfigured(): boolean {
  return process.env.NEXT_PUBLIC_SUPABASE_GOOGLE_OAUTH_ENABLED === 'true';
}

export function assertValidUuid(value: string | undefined, label: string): string {
  if (!value || !UUID_REGEX.test(value)) {
    throw new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message: `Invalid ${label} identifier.`,
      publicMessage: `Invalid ${label} identifier.`,
    });
  }
  return value;
}

/**
 * Creates a cookie-bound @supabase/ssr client for an Express HTTP request/response.
 * Uses HttpOnly cookies (Secure + SameSite=None + Partitioned over HTTPS, SameSite=Lax on HTTP).
 * When an embedded preview iframe blocks third-party cookies, falls back cleanly to a
 * server-verified Supabase Bearer JWT passed in Authorization (never trusting client claims
 * without Supabase Auth verification, and keeping PostgreSQL RLS active).
 */
export function createSupabaseForExpress(
  req: Request,
  res: Response,
): SupabaseClient<Database> {
  const { url, publishableKey } = getPublicSupabaseEnv();
  const secure = isHttpsRequest(req);
  const rawCookieHeader =
    typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  const parsedCookies = parseCookieHeader(rawCookieHeader).map((cookie) => ({
    name: cookie.name,
    value: cookie.value ?? '',
  }));
  const hasSupabaseAuthCookie = parsedCookies.some(
    (c) => /^sb-.*-auth-token/i.test(c.name) && Boolean(c.value),
  );
  const bearerJwt = extractSupabaseBearerToken(req);

  const client = createServerClient<Database>(url, publishableKey, {
    ...(bearerJwt
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${bearerJwt}`,
            },
          },
        }
      : {}),
    cookies: {
      getAll() {
        return parsedCookies;
      },
      setAll(cookiesToSet) {
        const existing = res.getHeader('Set-Cookie');
        const nextCookies: string[] = Array.isArray(existing)
          ? existing.map(String)
          : existing
            ? [String(existing)]
            : [];

        for (const { name, value, options } of cookiesToSet) {
          // Keep in-memory cookie jar synchronized so subsequent queries in the same request
          // immediately authenticate with the newly minted Supabase session cookie.
          const existingIdx = parsedCookies.findIndex((c) => c.name === name);
          if (!value || options?.maxAge === 0) {
            if (existingIdx >= 0) {
              parsedCookies.splice(existingIdx, 1);
            }
          } else if (existingIdx >= 0) {
            parsedCookies[existingIdx].value = value;
          } else {
            parsedCookies.push({ name, value });
          }

          const cookieOpts: CookieOptions = {
            ...options,
            httpOnly: true,
            path: options?.path ?? '/',
            secure,
            sameSite: secure ? 'none' : 'lax',
          };
          let serialized = serializeCookieHeader(name, value, cookieOpts);
          if (secure && !/;\s*Partitioned/i.test(serialized)) {
            serialized += '; Partitioned';
          }
          nextCookies.push(serialized);
        }

        if (nextCookies.length > 0) {
          res.setHeader('Set-Cookie', nextCookies);
        }
      },
    },
  });

  if (bearerJwt) {
    const originalGetUser = client.auth.getUser.bind(client.auth);
    client.auth.getUser = (async (jwt?: string) => {
      if (jwt) {
        return originalGetUser(jwt);
      }
      if (hasSupabaseAuthCookie) {
        const cookieRes = await originalGetUser();
        if (!cookieRes.error && cookieRes.data.user) {
          return cookieRes;
        }
      }
      return originalGetUser(bearerJwt);
    }) as typeof client.auth.getUser;
  }

  return client;
}

/**
 * Creates a strictly RLS-scoped Supabase client authenticated with a freshly verified
 * user access token (used inside auth endpoints right after verifyOtp/login/signup so
 * PostgREST queries and SECURITY DEFINER RPCs immediately execute as `authenticated`).
 */
export function createTokenScopedSupabaseClient(
  accessToken: string,
): SupabaseClient<Database> {
  const { url, publishableKey } = getPublicSupabaseEnv();
  const client = createClient<Database>(url, publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });

  const originalGetUser = client.auth.getUser.bind(client.auth);
  client.auth.getUser = (async (jwt?: string) =>
    originalGetUser(jwt ?? accessToken)) as typeof client.auth.getUser;

  return client;
}

/**
 * CSRF protection for cookie-authenticated mutating API requests.
 * Accepts same-origin requests (Origin matching Host/X-Forwarded-Host) or
 * explicit custom header `X-Requested-With: SlateAI` (which browsers block cross-origin without CORS).
 */
export function csrfOriginGuard(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const requestedWith = req.headers['x-requested-with'];
  const host =
    (typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0]?.trim()
      : undefined) || req.headers.host;

  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (host && originHost.toLowerCase() === host.toLowerCase()) {
        next();
        return;
      }
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Cross-origin request rejected.',
        },
      });
      return;
    } catch {
      res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Invalid request origin.',
        },
      });
      return;
    }
  }

  // No Origin header (e.g., same-origin fetch or Node test client): allow if X-Requested-With or non-browser caller
  if (requestedWith === 'SlateAI' || !req.headers.referer) {
    next();
    return;
  }

  try {
    const refererHost = new URL(req.headers.referer).host;
    if (host && refererHost.toLowerCase() === host.toLowerCase()) {
      next();
      return;
    }
  } catch {
    // fall through
  }

  res.status(403).json({
    error: {
      code: 'FORBIDDEN',
      message: 'Cross-origin request rejected.',
    },
  });
}

export function requireSupabaseConfigured(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  const status = getSupabaseConfigStatus();
  if (!status.publicReady) {
    const { status: httpStatus, body } = toSafeErrorPayload(
      new SupabaseFoundationError({
        code: 'SUPABASE_NOT_CONFIGURED',
        message: 'Supabase environment variables are not configured.',
        publicMessage:
          'Supabase authentication is not configured yet. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in your environment.',
      }),
    );
    res.status(httpStatus).json(body);
    return;
  }
  next();
}

export function sendApiError(res: Response, err: unknown): void {
  const { status, body } = toSafeErrorPayload(err);
  if (status === 403 || status >= 500) {
    const internalMessage = err instanceof Error ? err.message : String(err);
    console.error(
      `[slate-api] HTTP ${status} (${body.error.code}): ${redactSensitiveText(internalMessage)}`,
    );
  }
  res.status(status).json(body);
}
