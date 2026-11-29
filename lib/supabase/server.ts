/**
 * Official Supabase server client using @supabase/ssr with cookie-based sessions.
 * Supports:
 *   1. Next.js App Router (Server Components, Server Actions, Route Handlers)
 *      via `createServerSupabaseClient(cookieStore?)`.
 *   2. Standard Request/Response runtimes (Next.js Middleware, Edge/Node handlers, Express)
 *      via `createRequestSupabaseClient(request, responseHeaders?)`.
 */

import {
  createServerClient,
  parseCookieHeader,
  serializeCookieHeader,
  type CookieOptions,
} from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPublicSupabaseEnv } from './env';
import { SupabaseFoundationError } from './errors';
import type { Database } from './types';

export interface CookieStoreAdapter {
  getAll(): Array<{ name: string; value: string }>;
  set?(name: string, value: string, options?: CookieOptions): void;
}

function assertServerRuntime(): void {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    throw new SupabaseFoundationError({
      code: 'SERVER_ONLY_VIOLATION',
      message: 'lib/supabase/server.ts cannot be invoked from browser code.',
    });
  }
}

async function resolveNextCookieStore(): Promise<CookieStoreAdapter> {
  try {
    // Dynamic runtime lookup keeps this module compatible with Next.js App Router
    // while still compiling cleanly before Next.js replaces the Vite starter.
    const nextHeadersModule = 'next/headers';
    const mod = (await import(/* @vite-ignore */ nextHeadersModule)) as {
      cookies: () => Promise<CookieStoreAdapter> | CookieStoreAdapter;
    };
    return await mod.cookies();
  } catch (err) {
    throw new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message:
        'A cookieStore adapter is required when calling createServerSupabaseClient outside a Next.js App Router request context.',
      cause: err,
    });
  }
}

/**
 * Official Next.js SSR cookie-based Supabase server client.
 * Pass `await cookies()` explicitly or omit it inside Next.js App Router Server Components / Route Handlers.
 */
export async function createServerSupabaseClient(
  cookieStore?: CookieStoreAdapter,
): Promise<SupabaseClient<Database>> {
  assertServerRuntime();
  const { url, publishableKey } = getPublicSupabaseEnv();
  const store = cookieStore ?? (await resolveNextCookieStore());

  return createServerClient<Database>(url, publishableKey, {
    cookies: {
      getAll() {
        return store.getAll();
      },
      setAll(cookiesToSet) {
        if (!store.set) {
          return;
        }
        try {
          for (const { name, value, options } of cookiesToSet) {
            store.set(name, value, {
              ...options,
              httpOnly: options?.httpOnly ?? true,
              secure: options?.secure ?? process.env.NODE_ENV === 'production',
              sameSite: options?.sameSite ?? 'lax',
              path: options?.path ?? '/',
            });
          }
        } catch {
          // Called from a read-only Next.js Server Component render.
          // Safe to ignore when middleware refreshes sessions on navigation.
        }
      },
    },
  });
}

export interface RequestLike {
  headers: Headers | Record<string, string | string[] | undefined>;
}

/**
 * Request/Response cookie-based Supabase server client for Next.js Middleware,
 * Web Fetch Route Handlers, and Express/Node HTTP servers.
 */
export function createRequestSupabaseClient(
  request: RequestLike,
  onSetCookie?: (serializedCookie: string) => void,
): SupabaseClient<Database> {
  assertServerRuntime();
  const { url, publishableKey } = getPublicSupabaseEnv();

  const rawCookieHeader =
    request.headers instanceof Headers
      ? request.headers.get('cookie') ?? ''
      : Array.isArray(request.headers.cookie)
        ? request.headers.cookie.join('; ')
        : request.headers.cookie ?? '';

  return createServerClient<Database>(url, publishableKey, {
    cookies: {
      getAll() {
        return parseCookieHeader(rawCookieHeader).map((cookie) => ({
          name: cookie.name,
          value: cookie.value ?? '',
        }));
      },
      setAll(cookiesToSet) {
        if (!onSetCookie) {
          return;
        }
        for (const { name, value, options } of cookiesToSet) {
          onSetCookie(
            serializeCookieHeader(name, value, {
              ...options,
              httpOnly: options?.httpOnly ?? true,
              secure: options?.secure ?? process.env.NODE_ENV === 'production',
              sameSite: options?.sameSite ?? 'lax',
              path: options?.path ?? '/',
            }),
          );
        }
      },
    },
  });
}
