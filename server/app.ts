/**
 * Express API router for Slate AI Authentication, Onboarding, and Workspace Management.
 *
 * Security invariants:
 * - Zero localStorage auth substitutes or mock logins.
 * - All sessions verified server-side via Supabase Auth (`getUser()`).
 * - Organization/workspace permissions enforced server-side AND in PostgreSQL RLS/RPCs.
 * - Never trusts user IDs, organization IDs, or role values from browser payloads.
 */

import crypto from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { createAdminSupabaseClient } from '../lib/supabase/admin';
import {
  requireAuthenticatedUser,
  requireOrganizationAccess,
  requireOrganizationPermission,
} from '../lib/supabase/auth';
import { getPublicSupabaseEnv, getSupabaseConfigStatus } from '../lib/supabase/env';
import { SupabaseFoundationError, normalizeSupabaseError } from '../lib/supabase/errors';
import { checkSupabaseHealth } from '../lib/supabase/health';
import {
  acceptInvitationSchema,
  createInvitationSchema,
  createWorkspaceSchema,
  forgotPasswordSchema,
  loginSchema,
  manageWorkspaceMemberSchema,
  onboardingSchema,
  renameWorkspaceSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  signupSchema,
  switchContextSchema,
  updateOrgMemberRoleSchema,
} from '../lib/supabase/schemas';
import { sanitizeInternalRedirect, slugifyName } from '../lib/supabase/slug';
import {
  assertValidUuid,
  createSupabaseForExpress,
  createTokenScopedSupabaseClient,
  csrfOriginGuard,
  extractSupabaseBearerToken,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  resolveAppOrigin,
  sendApiError,
} from './middleware';
import { registerAgentRoutes } from './agent-routes';
import { registerAiRoutes } from './ai-routes';
import { registerBillingRoutes } from './billing-routes';
import { registerFlowRoutes } from './flow-routes';
import { registerOrgAdminRoutes } from './org-admin-routes';
import { registerPlatformAdminRoutes } from './platform-admin-routes';
import { registerPulseRoutes } from './pulse-routes';
import { registerScoutRoutes } from './scout-routes';
import { registerSignalRoutes } from './signal-routes';
import { registerVaultRoutes } from './vault-routes';
import { registerVerifyRoutes } from './verify-routes';
import { loadCommandCenterData, searchWorkspaceRecords } from './command-center';
import {
  buildReviewSessionBootstrap,
  clearSandboxSessionCookie,
  getReviewAccessStatus,
  isDemoAccessEnabled,
  registerReviewModeRoutes,
  verifyReviewBearerToken,
} from './review-mode';
import { buildOrganizationOverview, buildSessionBootstrap } from './session-context';

const approvalDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
});

const alertStatusSchema = z.object({
  status: z.enum(['acknowledged', 'resolved']),
});

const sessionExchangeSchema = z.object({
  code: z.string().trim().min(1).max(2048).optional(),
  tokenHash: z.string().trim().min(1).max(2048).optional(),
  type: z
    .enum(['signup', 'recovery', 'email', 'invite', 'magiclink', 'email_change'])
    .optional(),
  accessToken: z.string().trim().min(20).max(8192).optional(),
  refreshToken: z.string().trim().min(6).max(2048).optional(),
});

const sendOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').transform((v) => v.toLowerCase()),
  fullName: z.string().trim().min(2, 'Enter your full name (at least 2 characters).').max(120).optional(),
  intent: z.enum(['login', 'signup']).default('login'),
  next: z.string().trim().max(500).optional(),
});

const verifyOtpSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.').transform((v) => v.toLowerCase()),
  token: z
    .string()
    .trim()
    .regex(/^\d{6,8}$/, 'Enter the verification code sent to your email.'),
  fullName: z.string().trim().min(2).max(120).optional(),
  intent: z.enum(['login', 'signup']).default('login'),
  next: z.string().trim().max(500).optional(),
});

function buildDefaultOwnerOrgName(fullName: string | null | undefined, email: string): string {
  const cleanName = (fullName ?? '').trim();
  if (cleanName.length >= 2) {
    return `${cleanName}'s Organization`.slice(0, 110);
  }
  const localPart = email.split('@')[0]?.replace(/[^a-zA-Z0-9]+/g, ' ').trim() || 'Slate';
  const title = localPart.charAt(0).toUpperCase() + localPart.slice(1);
  return `${title} Organization`.slice(0, 110);
}

const createTaskSchema = z.object({
  workspaceId: z.string().uuid(),
  title: z.string().trim().min(2, 'Task title is required.').max(180),
  module: z.enum(['core', 'vault', 'scout', 'signal', 'pulse', 'flow', 'verify']).default('core'),
  priority: z.enum(['high', 'medium', 'low']).default('medium'),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

const updateTaskSchema = z.object({
  status: z.enum(['open', 'in_progress', 'completed']),
});

const themePreferenceSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
});

const demoDataSeedSchema = z.object({
  workspaceId: z.string().uuid(),
});

function parseBody<T>(
  schema: { safeParse: (data: unknown) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } } },
  body: unknown,
): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    const message = result.error.issues.map((i) => i.message).join(' ');
    throw new SupabaseFoundationError({
      code: 'VALIDATION_ERROR',
      message,
      publicMessage: message,
    });
  }
  return result.data;
}

export function createApiApp(): Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  // Baseline security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Normalize duplicate slashes in incoming paths (e.g. //auth/confirm when Supabase Site URL has a trailing slash)
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const queryIndex = req.url.indexOf('?');
    const pathPart = queryIndex >= 0 ? req.url.slice(0, queryIndex) : req.url;
    if (pathPart.includes('//')) {
      const queryPart = queryIndex >= 0 ? req.url.slice(queryIndex) : '';
      req.url = `${pathPart.replace(/\/{2,}/g, '/')}${queryPart}`;
    }
    next();
  });

  // Apply CSRF origin check to all mutating /api/* routes EXCEPT payment webhooks
  // (payment webhooks authenticate via HMAC-SHA256 signature over rawBody, not browser cookies)
  app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/billing/webhooks/')) {
      next();
      return;
    }
    csrfOriginGuard(req, res, next);
  });

  // Register server-only Screen Review routes (strictly inactive when Supabase is configured;
  // unauthenticated requests to protected endpoints always pass through and fail closed)
  registerReviewModeRoutes(app);

  // --------------------------------------------------------------------------
  // Search Engine Indexing Endpoints (robots.txt & sitemap.xml)
  // --------------------------------------------------------------------------
  const getSafeCanonicalOrigin = (req: Request): string => {
    try {
      return new URL(resolveAppOrigin(req)).origin;
    } catch {
      return 'http://localhost:3000';
    }
  };

  app.get('/robots.txt', (req: Request, res: Response) => {
    const origin = getSafeCanonicalOrigin(req);
    const body = [
      'User-agent: *',
      'Allow: /',
      'Allow: /login',
      'Allow: /signup',
      'Disallow: /api/',
      'Disallow: /auth/',
      'Disallow: /command-center/',
      'Disallow: /onboarding',
      'Disallow: /reset-password',
      'Disallow: /verify-email',
      'Disallow: /invite/',
      'Disallow: /review-login',
      '',
      `Sitemap: ${origin}/sitemap.xml`,
      '',
    ].join('\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).send(body);
  });

  app.get('/sitemap.xml', (req: Request, res: Response) => {
    const origin = getSafeCanonicalOrigin(req);
    const lastmod = new Date().toISOString().split('T')[0];
    const urls = [
      { path: '/', changefreq: 'weekly', priority: '1.0' },
      { path: '/login', changefreq: 'monthly', priority: '0.8' },
      { path: '/signup', changefreq: 'monthly', priority: '0.9' },
    ];

    const xmlEntries = urls
      .map(
        (entry) =>
          `  <url>\n    <loc>${origin}${entry.path}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>\n  </url>`,
      )
      .join('\n');

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      xmlEntries,
      '</urlset>',
      '',
    ].join('\n');

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).send(xml);
  });

  // --------------------------------------------------------------------------
  // Health Check
  // --------------------------------------------------------------------------
  app.get('/api/health', async (_req: Request, res: Response) => {
    const report = await checkSupabaseHealth();
    res.status(report.status === 'unhealthy' ? 503 : 200).json({
      ...report,
      googleOAuthEnabled: isGoogleOAuthConfigured(),
    });
  });

  // --------------------------------------------------------------------------
  // Authentication Callback (PKCE OAuth, Email Verification & Password Recovery)
  // Supports /auth/callback, /auth/confirm, and /auth/verify email templates.
  // If neither ?code= nor ?token_hash= is present, falls through to the SPA so
  // AuthCallbackPage can process #access_token=... hash fragments via /api/auth/session/exchange.
  // --------------------------------------------------------------------------
  app.get(
    ['/auth/callback', '/auth/confirm', '/auth/verify'],
    async (req: Request, res: Response, next: NextFunction) => {
      const status = getSupabaseConfigStatus();
      if (!status.publicReady) {
        res.redirect('/login?error=auth_not_configured');
        return;
      }

      const queryError =
        (typeof req.query.error_description === 'string' && req.query.error_description) ||
        (typeof req.query.error === 'string' && req.query.error) ||
        null;
      if (queryError) {
        res.redirect(`/login?error=${encodeURIComponent(queryError.replace(/\+/g, ' '))}`);
        return;
      }

      const code = typeof req.query.code === 'string' ? req.query.code : null;
      const tokenHash = typeof req.query.token_hash === 'string' ? req.query.token_hash : null;
      const rawType = typeof req.query.type === 'string' ? req.query.type.toLowerCase() : null;
      const nextParam = typeof req.query.next === 'string' ? req.query.next : null;
      const safeNext = sanitizeInternalRedirect(nextParam, '/command-center');

      // Hash-fragment callbacks (#access_token=...&refresh_token=...) are never sent to the server.
      // Pass through to the SPA so AuthCallbackPage exchanges them via POST /api/auth/session/exchange.
      if (!code && !tokenHash) {
        next();
        return;
      }

      try {
        const supabase = createSupabaseForExpress(req, res);

        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code);
          if (error) {
            const friendly = /code verifier|pkce/i.test(error.message)
              ? 'Open the confirmation link in the same browser where you requested it, or sign in with your email and password.'
              : 'This confirmation link is invalid or has expired. Please request a fresh link or sign in.';
            res.redirect(`/login?error=${encodeURIComponent(friendly)}`);
            return;
          }
        } else if (tokenHash) {
          const allowedTypes = new Set([
            'signup',
            'recovery',
            'email',
            'invite',
            'magiclink',
            'email_change',
          ]);
          const effectiveType = (rawType && allowedTypes.has(rawType) ? rawType : 'email') as
            | 'signup'
            | 'recovery'
            | 'email'
            | 'invite'
            | 'magiclink'
            | 'email_change';
          let { error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: effectiveType,
          });
          if (error && effectiveType === 'signup') {
            const retry = await supabase.auth.verifyOtp({
              token_hash: tokenHash,
              type: 'email',
            });
            error = retry.error;
          }
          if (error) {
            res.redirect(
              `/login?error=${encodeURIComponent('Verification link is invalid or has expired. Request a new link and try again.')}`,
            );
            return;
          }
        }

        if (rawType === 'recovery' || safeNext === '/reset-password') {
          res.redirect('/reset-password');
          return;
        }

        // Check if user needs onboarding before sending to command center (preserve invite redirects)
        if (safeNext.startsWith('/invite/')) {
          res.redirect(safeNext);
          return;
        }

        const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
        if (session.authenticated && session.needsOnboarding) {
          res.redirect('/onboarding');
          return;
        }

        res.redirect(safeNext);
      } catch {
        res.redirect(
          `/login?error=${encodeURIComponent('Unable to complete verification. Please try signing in or requesting a new link.')}`,
        );
      }
    },
  );

  // Server-side callback token exchange for SPA hash-fragment or query callbacks
  // (establishes HttpOnly server cookies AND returns an in-memory accessToken for iframe sessions).
  app.post(
    '/api/auth/session/exchange',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(sessionExchangeSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        let sessionAccessToken: string | null = null;

        if (input.accessToken && input.refreshToken) {
          const { data, error } = await supabase.auth.setSession({
            access_token: input.accessToken,
            refresh_token: input.refreshToken,
          });
          if (error) {
            throw new SupabaseFoundationError({
              code: 'UNAUTHENTICATED',
              message: error.message,
              publicMessage:
                'This authentication link is invalid or has expired. Please request a fresh link.',
            });
          }
          sessionAccessToken = data.session?.access_token ?? input.accessToken;
        } else if (input.tokenHash) {
          const otpType = input.type ?? 'email';
          let { data, error } = await supabase.auth.verifyOtp({
            token_hash: input.tokenHash,
            type: otpType,
          });
          if (error && otpType === 'signup') {
            const retry = await supabase.auth.verifyOtp({
              token_hash: input.tokenHash,
              type: 'email',
            });
            data = retry.data;
            error = retry.error;
          }
          if (error) {
            throw new SupabaseFoundationError({
              code: 'UNAUTHENTICATED',
              message: error.message,
              publicMessage:
                'This verification link is invalid or has expired. Please request a fresh link.',
            });
          }
          sessionAccessToken = data.session?.access_token ?? null;
        } else if (input.code) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(input.code);
          if (error) {
            const friendly = /code verifier|pkce/i.test(error.message)
              ? 'Open the confirmation link in the same browser where you requested it, or sign in directly.'
              : 'This confirmation link is invalid or has expired. Please request a fresh link.';
            throw new SupabaseFoundationError({
              code: 'UNAUTHENTICATED',
              message: error.message,
              publicMessage: friendly,
            });
          }
          sessionAccessToken = data.session?.access_token ?? null;
        } else {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            message: 'Missing callback verification credentials.',
            publicMessage:
              'This verification link is missing its security token or has already been used.',
          });
        }

        clearSandboxSessionCookie(req, res);
        const authedClient = sessionAccessToken
          ? createTokenScopedSupabaseClient(sessionAccessToken)
          : supabase;
        const bootstrap = await buildSessionBootstrap(authedClient, isGoogleOAuthConfigured());
        res.status(200).json({
          session: {
            ...bootstrap,
            demoAccessEnabled: isDemoAccessEnabled(),
            isDemoSession: false,
          },
          accessToken: sessionAccessToken,
          type: input.type ?? null,
        });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Session Bootstrap
  // --------------------------------------------------------------------------
  app.get('/api/auth/session', async (req: Request, res: Response) => {
    const activeSandboxPrincipal = verifyReviewBearerToken(req);
    if (activeSandboxPrincipal) {
      res.status(200).json(buildReviewSessionBootstrap(activeSandboxPrincipal));
      return;
    }

    const configStatus = getSupabaseConfigStatus();
    if (!configStatus.publicReady) {
      res.status(200).json({
        authenticated: false,
        configured: false,
        googleOAuthEnabled: isGoogleOAuthConfigured(),
        needsOnboarding: false,
        user: null,
        organizations: [],
        activeOrganization: null,
        workspaces: [],
        activeWorkspace: null,
        permissions: [],
        theme: 'light',
        platformAdmin: { isPlatformAdmin: false, role: null },
        reviewAccess: getReviewAccessStatus(false),
        demoAccessEnabled: isDemoAccessEnabled(),
        isDemoSession: false,
      });
      return;
    }

    try {
      const supabase = createSupabaseForExpress(req, res);
      const bootstrap = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
      res.status(200).json({
        ...bootstrap,
        demoAccessEnabled: isDemoAccessEnabled(),
        isDemoSession: false,
      });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  // --------------------------------------------------------------------------
  // Auth Mutations (Registration, Login, Logout, Verification, Password Reset, Google OAuth)
  // --------------------------------------------------------------------------
  app.post('/api/auth/signup', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const input = parseBody(signupSchema, req.body);
      const supabase = createSupabaseForExpress(req, res);
      const origin = resolveAppOrigin(req);
      const nextSafe = sanitizeInternalRedirect(input.next, '/onboarding');
      const emailRedirectTo = `${origin}/auth/callback?next=${encodeURIComponent(nextSafe)}`;

      const { data, error } = await supabase.auth.signUp({
        email: input.email,
        password: input.password,
        options: {
          data: { full_name: input.fullName },
          emailRedirectTo,
        },
      });

      if (error) {
        const msg = error.message || '';
        if (error.status === 429 || /rate limit|security purposes|after \d+ seconds/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            statusCode: 429,
            message: msg,
            publicMessage:
              'Too many verification emails were sent recently. Please wait a minute and try again.',
          });
        }
        if (error.status === 422 || /already registered|already exists/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'CONFLICT',
            message: msg,
            publicMessage:
              'An account with this email already exists. Please sign in or reset your password.',
          });
        }
        if (/signups not allowed|signup.*disabled/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'FORBIDDEN',
            message: msg,
            publicMessage:
              'New account sign-ups are currently disabled in Supabase Authentication settings.',
          });
        }
        throw new SupabaseFoundationError({
          code: 'VALIDATION_ERROR',
          message: msg,
          publicMessage: msg || 'Unable to create your account right now.',
        });
      }

      // When Confirm Email is enabled in Supabase, signing up with an already-registered email
      // returns a user object with an empty `identities` array and sends no verification email.
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        throw new SupabaseFoundationError({
          code: 'CONFLICT',
          message: 'Account already exists for this email.',
          publicMessage:
            'An account with this email already exists. Please sign in or use Forgot password.',
        });
      }

      const requiresEmailVerification = !data.session;
      if (data.session) {
        clearSandboxSessionCookie(req, res);
      }
      const bootstrap = data.session
        ? {
            ...(await buildSessionBootstrap(supabase, isGoogleOAuthConfigured())),
            demoAccessEnabled: isDemoAccessEnabled(),
            isDemoSession: false,
          }
        : null;

      res.status(201).json({
        requiresEmailVerification,
        email: input.email,
        session: bootstrap,
        accessToken: data.session?.access_token ?? null,
      });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/auth/login', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const input = parseBody(loginSchema, req.body);
      const supabase = createSupabaseForExpress(req, res);

      const { data, error } = await supabase.auth.signInWithPassword({
        email: input.email,
        password: input.password,
      });

      if (error) {
        const msg = error.message || '';
        const isUnconfirmed = /email not confirmed/i.test(msg);
        if (error.status === 429 || /rate limit/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            statusCode: 429,
            message: msg,
            publicMessage: 'Too many sign-in attempts. Please wait a minute and try again.',
          });
        }
        throw new SupabaseFoundationError({
          code: 'UNAUTHENTICATED',
          message: msg,
          publicMessage: isUnconfirmed
            ? 'Your email address is not verified yet. Open the confirmation link in your inbox or resend the verification email below.'
            : 'Invalid email address or password.',
        });
      }

      clearSandboxSessionCookie(req, res);
      const authedClient = data.session?.access_token
        ? createTokenScopedSupabaseClient(data.session.access_token)
        : supabase;
      const bootstrap = await buildSessionBootstrap(authedClient, isGoogleOAuthConfigured());
      res.status(200).json({
        ...bootstrap,
        accessToken: data.session?.access_token ?? null,
        demoAccessEnabled: isDemoAccessEnabled(),
        isDemoSession: false,
      });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/auth/otp/send', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const input = parseBody(sendOtpSchema, req.body);
      const supabase = createSupabaseForExpress(req, res);
      const origin = resolveAppOrigin(req);
      const nextSafe = sanitizeInternalRedirect(
        input.next,
        input.intent === 'signup' ? '/onboarding' : '/command-center',
      );
      const emailRedirectTo = `${origin}/auth/callback?next=${encodeURIComponent(nextSafe)}`;

      const { error } = await supabase.auth.signInWithOtp({
        email: input.email,
        options: {
          shouldCreateUser: input.intent === 'signup',
          emailRedirectTo,
          ...(input.fullName ? { data: { full_name: input.fullName } } : {}),
        },
      });

      if (error) {
        const msg = error.message || '';
        if (error.status === 429 || /rate limit|security purposes|after \d+ seconds/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            statusCode: 429,
            message: msg,
            publicMessage: 'Please wait a minute before requesting another verification code.',
          });
        }
        if (/signups not allowed/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            statusCode: 404,
            message: msg,
            publicMessage:
              'No Slate AI account exists for this email yet. Switch to Create account to get started.',
          });
        }
        throw new SupabaseFoundationError({
          code: 'VALIDATION_ERROR',
          message: msg,
          publicMessage: msg || 'Unable to send verification code right now. Please try again.',
        });
      }

      res.status(200).json({
        ok: true,
        email: input.email,
        message: `We sent a verification code to ${input.email}.`,
      });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/auth/otp/verify', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const input = parseBody(verifyOtpSchema, req.body);
      const supabase = createSupabaseForExpress(req, res);

      // Try standard email OTP verification first, with safe fallback to signup/magiclink OTP types
      const tryTypes: Array<'email' | 'signup' | 'magiclink'> =
        input.intent === 'signup' ? ['email', 'signup', 'magiclink'] : ['email', 'magiclink', 'signup'];

      let verifiedData: {
        session: { access_token: string } | null;
        user: { id: string; email?: string | null; user_metadata?: Record<string, unknown> } | null;
      } | null = null;
      let lastError: { message?: string; status?: number } | null = null;

      for (const otpType of tryTypes) {
        const { data, error } = await supabase.auth.verifyOtp({
          email: input.email,
          token: input.token,
          type: otpType,
        });
        if (!error && data.session) {
          verifiedData = data;
          lastError = null;
          break;
        }
        lastError = error;
      }

      if (lastError || !verifiedData?.session?.access_token || !verifiedData.user?.id) {
        const msg = lastError?.message ?? '';
        if (lastError?.status === 429 || /rate limit/i.test(msg)) {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            statusCode: 429,
            message: msg,
            publicMessage: 'Too many verification attempts. Please wait a minute and request a new code.',
          });
        }
        throw new SupabaseFoundationError({
          code: 'UNAUTHENTICATED',
          message: msg || 'Invalid or expired OTP code.',
          publicMessage: 'That verification code is invalid or has expired. Request a fresh code and try again.',
        });
      }

      const accessToken = verifiedData.session.access_token;
      const userId = verifiedData.user.id;
      const resolvedEmail = verifiedData.user.email ?? input.email;
      const metaFullName =
        typeof verifiedData.user.user_metadata?.full_name === 'string'
          ? verifiedData.user.user_metadata.full_name.trim()
          : undefined;
      const effectiveFullName = input.fullName || metaFullName;

      // Use a freshly verified JWT-scoped client so all PostgREST queries and RPCs run as `authenticated`
      const authedClient = createTokenScopedSupabaseClient(accessToken);

      if (input.fullName) {
        await authedClient.auth.updateUser({ data: { full_name: input.fullName } }).catch(() => {});
      }

      // Ensure a profiles row exists and reflects full_name without hitting RLS edge cases
      if (getSupabaseConfigStatus().adminReady) {
        try {
          const adminClient = createAdminSupabaseClient();
          const { data: existingProfile } = await adminClient
            .from('profiles')
            .select('id, full_name')
            .eq('id', userId)
            .maybeSingle();

          if (!existingProfile) {
            await adminClient.from('profiles').insert({
              id: userId,
              email: resolvedEmail,
              full_name: effectiveFullName ?? null,
            });
          } else if (effectiveFullName && existingProfile.full_name !== effectiveFullName) {
            await adminClient
              .from('profiles')
              .update({ full_name: effectiveFullName })
              .eq('id', userId);
          }
        } catch {
          // Non-fatal: continue with authenticated session bootstrap
        }
      } else if (effectiveFullName) {
        await authedClient
          .from('profiles')
          .update({ full_name: effectiveFullName })
          .eq('id', userId);
      }

      clearSandboxSessionCookie(req, res);

      let bootstrap = await buildSessionBootstrap(authedClient, isGoogleOAuthConfigured());

      // Check whether this user is signing in/up to accept an organization invitation.
      // Invited members should join the invited organization with their assigned role
      // rather than being auto-provisioned into an unrelated personal Owner org.
      const isJoiningViaInvite = Boolean(input.next && input.next.startsWith('/invite/'));
      let hasPendingInvitation = isJoiningViaInvite;
      if (!hasPendingInvitation && bootstrap.authenticated && bootstrap.organizations.length === 0 && getSupabaseConfigStatus().adminReady) {
        try {
          const adminClient = createAdminSupabaseClient();
          const { data: pendingInvite } = await adminClient
            .from('invitations')
            .select('id')
            .ilike('email', resolvedEmail)
            .eq('status', 'pending')
            .gt('expires_at', new Date().toISOString())
            .limit(1)
            .maybeSingle();
          if (pendingInvite) {
            hasPendingInvitation = true;
          }
        } catch {
          // Non-fatal: continue with default provisioning
        }
      }

      // Automatically provision an organization & default workspace with full Owner privileges
      // for every newly registered self-serve user who does not belong to an organization yet
      // and is not accepting an existing team invitation.
      if (bootstrap.authenticated && bootstrap.organizations.length === 0 && !hasPendingInvitation) {
        try {
          const defaultOrgName = buildDefaultOwnerOrgName(
            effectiveFullName ?? bootstrap.user?.fullName,
            resolvedEmail,
          );
          const defaultSlug = slugifyName(defaultOrgName);
          let { error: provisionErr } = await authedClient.rpc('create_organization_with_owner', {
            p_name: defaultOrgName,
            p_slug: defaultSlug,
            p_account_type: 'business',
            p_workspace_name: 'General',
          });
          if (provisionErr && provisionErr.code === 'PGRST202') {
            // Fallback for databases that have migration 0004 (2-arg RPC) without migration 0005
            const fallbackRes = await (
              authedClient.rpc as unknown as (
                fn: string,
                args: Record<string, unknown>,
              ) => Promise<{ error: { code?: string; message?: string } | null }>
            )('create_organization_with_owner', {
              p_name: defaultOrgName,
              p_slug: defaultSlug,
            });
            provisionErr = fallbackRes.error as typeof provisionErr;
          }
          if (!provisionErr) {
            bootstrap = await buildSessionBootstrap(authedClient, isGoogleOAuthConfigured());
          } else {
            console.error(
              `[slate-auth] Auto-provision owner org skipped (${provisionErr.code ?? 'error'}): ${provisionErr.message}`,
            );
          }
        } catch (provEx) {
          console.error(
            `[slate-auth] Auto-provision owner org exception: ${provEx instanceof Error ? provEx.message : String(provEx)}`,
          );
          // Non-fatal fallback: user remains authenticated and can complete /onboarding
        }
      }

      res.status(200).json({
        ...bootstrap,
        accessToken,
        demoAccessEnabled: isDemoAccessEnabled(),
        isDemoSession: false,
      });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post('/api/auth/logout', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      clearSandboxSessionCookie(req, res);
      const supabase = createSupabaseForExpress(req, res);
      await supabase.auth.signOut();
      res.status(200).json({ ok: true });
    } catch (err) {
      sendApiError(res, err);
    }
  });

  app.post(
    '/api/auth/resend-verification',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(resendVerificationSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const origin = resolveAppOrigin(req);

        const { error } = await supabase.auth.resend({
          type: 'signup',
          email: input.email,
          options: {
            emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent('/onboarding')}`,
          },
        });

        if (error) {
          const isRateLimit =
            error.status === 429 ||
            /rate limit|security purposes|after \d+ seconds/i.test(error.message);
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            statusCode: isRateLimit ? 429 : 400,
            message: error.message,
            publicMessage: isRateLimit
              ? 'Please wait a minute before requesting another verification email.'
              : 'Unable to resend verification email right now. Please try again shortly.',
          });
        }

        res.status(200).json({
          ok: true,
          message:
            'If an unverified account exists for this email, a new verification link has been sent. Check your inbox and spam folder.',
        });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/auth/forgot-password',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(forgotPasswordSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const origin = resolveAppOrigin(req);

        const { error } = await supabase.auth.resetPasswordForEmail(input.email, {
          redirectTo: `${origin}/auth/callback?type=recovery&next=${encodeURIComponent('/reset-password')}`,
        });

        if (error) {
          const msg = error.message || '';
          if (
            error.status === 429 ||
            /rate limit|security purposes|after \d+ seconds/i.test(msg)
          ) {
            throw new SupabaseFoundationError({
              code: 'VALIDATION_ERROR',
              statusCode: 429,
              message: msg,
              publicMessage:
                'Too many reset emails were sent recently. Please wait a minute and try again.',
            });
          }
          if (/redirect|not allowed/i.test(msg)) {
            throw new SupabaseFoundationError({
              code: 'VALIDATION_ERROR',
              message: msg,
              publicMessage:
                'Password reset redirect URL is not allowlisted in Supabase Auth URL Configuration.',
            });
          }
        }

        // Return non-enumerating confirmation for normal / unknown-email outcomes
        res.status(200).json({
          ok: true,
          message:
            'If an account matches that email address, a password reset link has been sent. Check your inbox and spam folder.',
        });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/auth/reset-password',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(resetPasswordSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        await requireAuthenticatedUser(supabase);

        const { error } = await supabase.auth.updateUser({
          password: input.password,
        });

        if (error) {
          const bearerJwt = extractSupabaseBearerToken(req);
          if (bearerJwt && /auth session missing/i.test(error.message)) {
            // Fallback for iframe sessions where cookies are blocked: update password directly
            // with the already-verified user's own Bearer access token against GoTrue.
            const { url, publishableKey } = getPublicSupabaseEnv();
            const updateRes = await fetch(`${url.replace(/\/+$/, '')}/auth/v1/user`, {
              method: 'PUT',
              headers: {
                apikey: publishableKey,
                Authorization: `Bearer ${bearerJwt}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({ password: input.password }),
            });
            if (!updateRes.ok) {
              const errBody = (await updateRes.json().catch(() => null)) as {
                msg?: string;
                message?: string;
                error_description?: string;
              } | null;
              const detail =
                errBody?.msg ||
                errBody?.message ||
                errBody?.error_description ||
                'Unable to update password. Request a fresh reset link and try again.';
              throw new SupabaseFoundationError({
                code: 'VALIDATION_ERROR',
                message: detail,
                publicMessage: detail,
              });
            }
          } else {
            throw new SupabaseFoundationError({
              code: 'VALIDATION_ERROR',
              message: error.message,
              publicMessage: error.message,
            });
          }
        }

        res.status(200).json({ ok: true });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/auth/oauth/google',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        if (!isGoogleOAuthConfigured()) {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            message: 'Google OAuth is not enabled in environment configuration.',
            publicMessage: 'Google sign-in is not configured for this environment.',
          });
        }

        const nextSafe = sanitizeInternalRedirect(
          typeof req.body?.next === 'string' ? req.body.next : undefined,
          '/command-center',
        );
        const supabase = createSupabaseForExpress(req, res);
        const origin = resolveAppOrigin(req);
        const redirectTo = `${origin}/auth/callback?next=${encodeURIComponent(nextSafe)}`;

        const { data, error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo,
            skipBrowserRedirect: true,
          },
        });

        if (error || !data.url) {
          throw new SupabaseFoundationError({
            code: 'CONNECTION_ERROR',
            message: error?.message ?? 'Failed to initiate Google OAuth.',
            publicMessage: 'Unable to initiate Google sign-in right now.',
          });
        }

        // Verify returned OAuth redirect belongs to the configured Supabase project origin
        const { url: supabaseUrl } = getPublicSupabaseEnv();
        if (new URL(data.url).origin !== new URL(supabaseUrl).origin) {
          throw new SupabaseFoundationError({
            code: 'FORBIDDEN',
            message: 'Unexpected OAuth redirect origin.',
          });
        }

        res.status(200).json({ url: data.url });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Organization Onboarding & Context Switching
  // --------------------------------------------------------------------------
  app.post(
    '/api/organizations/onboard',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(onboardingSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const { user } = await requireAuthenticatedUser(supabase);

        // Ensure profile exists before RPC inserts FK-linked organization_members row
        if (getSupabaseConfigStatus().adminReady) {
          try {
            const adminClient = createAdminSupabaseClient();
            await adminClient.from('profiles').upsert(
              {
                id: user.id,
                email: (user.email ?? `${user.id}@slateai.local`).toLowerCase(),
                full_name:
                  typeof user.user_metadata?.full_name === 'string'
                    ? user.user_metadata.full_name.trim()
                    : null,
              },
              { onConflict: 'id', ignoreDuplicates: true },
            );
          } catch {
            // Non-fatal: proceed to RPC
          }
        }

        const candidateSlug =
          input.slug && input.slug.length >= 3
            ? input.slug
            : slugifyName(input.organizationName);

        const workspaceName =
          input.workspaceName && input.workspaceName.trim().length >= 2
            ? input.workspaceName.trim()
            : input.accountType === 'individual'
              ? 'Personal Workspace'
              : 'General';

        let { data, error } = await supabase.rpc('create_organization_with_owner', {
          p_name: input.organizationName,
          p_slug: candidateSlug,
          p_account_type: input.accountType,
          p_workspace_name: workspaceName,
        });

        if (error && error.code === 'PGRST202') {
          const fallbackRes = await (
            supabase.rpc as unknown as (
              fn: string,
              args: Record<string, unknown>,
            ) => Promise<{ data: typeof data; error: typeof error }>
          )('create_organization_with_owner', {
            p_name: input.organizationName,
            p_slug: candidateSlug,
          });
          data = fallbackRes.data;
          error = fallbackRes.error;
        }

        if (error || !data?.[0]) {
          throw normalizeSupabaseError(error ?? new Error('Failed to create organization'));
        }

        const bootstrap = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
        res.status(201).json({
          created: data[0],
          session: bootstrap,
        });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/organizations/switch',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(switchContextSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);

        // Server-verified membership check (never trusts browser org ID blindly)
        const access = await requireOrganizationAccess(supabase, {
          organizationId: input.organizationId,
        });

        let targetWorkspaceId: string | null = null;
        if (input.workspaceId) {
          const { data: ws, error: wsErr } = await supabase
            .from('workspaces')
            .select('id')
            .eq('id', input.workspaceId)
            .eq('organization_id', access.organization.id)
            .is('archived_at', null)
            .maybeSingle();

          if (wsErr) throw normalizeSupabaseError(wsErr);
          if (!ws) {
            throw new SupabaseFoundationError({
              code: 'TENANT_ACCESS_DENIED',
              message: 'Workspace does not belong to the active organization.',
            });
          }
          targetWorkspaceId = ws.id;
        } else {
          const { data: defaultWs } = await supabase
            .from('workspaces')
            .select('id')
            .eq('organization_id', access.organization.id)
            .is('archived_at', null)
            .order('is_default', { ascending: false })
            .limit(1)
            .maybeSingle();
          targetWorkspaceId = defaultWs?.id ?? null;
        }

        const { error: prefErr } = await supabase
          .from('user_preferences')
          .upsert(
            {
              user_id: access.user.id,
              active_organization_id: access.organization.id,
              active_workspace_id: targetWorkspaceId,
            },
            { onConflict: 'user_id' },
          );

        if (prefErr) throw normalizeSupabaseError(prefErr);

        const bootstrap = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
        res.status(200).json(bootstrap);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Organization Overview, Member Role Updates & Member Removal
  // --------------------------------------------------------------------------
  app.get(
    '/api/organizations/:orgId/overview',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const supabase = createSupabaseForExpress(req, res);
        const overview = await buildOrganizationOverview(supabase, orgId);
        res.status(200).json(overview);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.patch(
    '/api/organizations/:orgId/members/:userId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const targetUserId = assertValidUuid(req.params.userId, 'user');
        const input = parseBody(updateOrgMemberRoleSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);

        await requireOrganizationAccess(supabase, { organizationId: orgId }, ['owner', 'admin']);

        const { error } = await supabase.rpc('update_organization_member_role', {
          p_organization_id: orgId,
          p_target_user_id: targetUserId,
          p_new_role_key: input.roleKey,
        });

        if (error) throw normalizeSupabaseError(error);

        const overview = await buildOrganizationOverview(supabase, orgId);
        res.status(200).json(overview);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.delete(
    '/api/organizations/:orgId/members/:userId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const targetUserId = assertValidUuid(req.params.userId, 'user');
        const supabase = createSupabaseForExpress(req, res);

        await requireOrganizationAccess(supabase, { organizationId: orgId });

        const { error } = await supabase.rpc('remove_organization_member', {
          p_organization_id: orgId,
          p_target_user_id: targetUserId,
        });

        if (error) throw normalizeSupabaseError(error);

        const overview = await buildOrganizationOverview(supabase, orgId);
        res.status(200).json(overview);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Workspace Management (Create, Rename, Workspace Members)
  // --------------------------------------------------------------------------
  app.post(
    '/api/organizations/:orgId/workspaces',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const input = parseBody(createWorkspaceSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);

        await requireOrganizationAccess(supabase, { organizationId: orgId }, ['owner', 'admin']);

        const { data, error } = await supabase.rpc('create_org_workspace', {
          p_organization_id: orgId,
          p_name: input.name,
          p_description: input.description ?? null,
        });

        if (error || !data?.[0]) {
          throw normalizeSupabaseError(error ?? new Error('Failed to create workspace'));
        }

        const overview = await buildOrganizationOverview(supabase, orgId);
        res.status(201).json({ workspace: data[0], overview });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.patch(
    '/api/workspaces/:workspaceId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const workspaceId = assertValidUuid(req.params.workspaceId, 'workspace');
        const input = parseBody(renameWorkspaceSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        await requireAuthenticatedUser(supabase);

        const { data, error } = await supabase.rpc('rename_org_workspace', {
          p_workspace_id: workspaceId,
          p_name: input.name,
          p_description: input.description ?? null,
        });

        if (error || !data?.[0]) {
          throw normalizeSupabaseError(error ?? new Error('Failed to rename workspace'));
        }

        const overview = await buildOrganizationOverview(supabase, data[0].organization_id);
        res.status(200).json({ workspace: data[0], overview });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/workspaces/:workspaceId/members',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const workspaceId = assertValidUuid(req.params.workspaceId, 'workspace');
        const input = parseBody(manageWorkspaceMemberSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        await requireAuthenticatedUser(supabase);

        // Derive organization_id authoritatively from the database
        const { data: ws, error: wsErr } = await supabase
          .from('workspaces')
          .select('organization_id')
          .eq('id', workspaceId)
          .maybeSingle();

        if (wsErr) throw normalizeSupabaseError(wsErr);
        if (!ws) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Workspace not found.',
          });
        }

        await requireOrganizationPermission(supabase, ws.organization_id, 'workspace.manage');

        const { error } = await supabase.rpc('manage_workspace_member', {
          p_workspace_id: workspaceId,
          p_target_user_id: input.userId,
          p_role_key: input.roleKey,
        });

        if (error) throw normalizeSupabaseError(error);

        const overview = await buildOrganizationOverview(supabase, ws.organization_id);
        res.status(200).json(overview);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.delete(
    '/api/workspaces/:workspaceId/members/:userId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const workspaceId = assertValidUuid(req.params.workspaceId, 'workspace');
        const targetUserId = assertValidUuid(req.params.userId, 'user');
        const supabase = createSupabaseForExpress(req, res);
        await requireAuthenticatedUser(supabase);

        const { data: ws, error: wsErr } = await supabase
          .from('workspaces')
          .select('organization_id')
          .eq('id', workspaceId)
          .maybeSingle();

        if (wsErr) throw normalizeSupabaseError(wsErr);
        if (!ws) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Workspace not found.',
          });
        }

        await requireOrganizationPermission(supabase, ws.organization_id, 'workspace.manage');

        const { error } = await supabase.rpc('remove_workspace_member', {
          p_workspace_id: workspaceId,
          p_target_user_id: targetUserId,
        });

        if (error) throw normalizeSupabaseError(error);

        const overview = await buildOrganizationOverview(supabase, ws.organization_id);
        res.status(200).json(overview);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Invitations (Create, Revoke, Preview, Accept)
  // --------------------------------------------------------------------------
  app.post(
    '/api/organizations/:orgId/invitations',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const input = parseBody(createInvitationSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);

        const access = await requireOrganizationAccess(supabase, { organizationId: orgId }, [
          'owner',
          'admin',
        ]);
        await requireOrganizationPermission(supabase, orgId, 'members.invite');

        if (access.membership.roleKey !== 'owner' && input.roleKey === 'admin') {
          throw new SupabaseFoundationError({
            code: 'FORBIDDEN',
            message: 'Only organization owners can invite administrators.',
            publicMessage: 'Only organization owners can invite administrators.',
          });
        }

        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

        const { data, error } = await supabase.rpc('create_organization_invitation', {
          p_organization_id: orgId,
          p_email: input.email,
          p_role_key: input.roleKey,
          p_token_hash: tokenHash,
          p_workspace_id: input.workspaceId ?? null,
          p_expires_in_hours: 168,
        });

        if (error || !data?.[0]) {
          throw normalizeSupabaseError(error ?? new Error('Failed to create invitation'));
        }

        const origin = resolveAppOrigin(req);
        const inviteUrl = `${origin}/invite/${rawToken}`;
        const overview = await buildOrganizationOverview(supabase, orgId);

        res.status(201).json({
          invitation: data[0],
          inviteUrl,
          overview,
        });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.delete(
    '/api/invitations/:invitationId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const invitationId = assertValidUuid(req.params.invitationId, 'invitation');
        const supabase = createSupabaseForExpress(req, res);
        await requireAuthenticatedUser(supabase);

        const { data: inv, error: invErr } = await supabase
          .from('invitations')
          .select('organization_id')
          .eq('id', invitationId)
          .maybeSingle();

        if (invErr) throw normalizeSupabaseError(invErr);
        if (!inv) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Invitation not found.',
          });
        }

        await requireOrganizationPermission(supabase, inv.organization_id, 'members.invite');

        const { error } = await supabase.rpc('revoke_organization_invitation', {
          p_invitation_id: invitationId,
        });

        if (error) throw normalizeSupabaseError(error);

        const overview = await buildOrganizationOverview(supabase, inv.organization_id);
        res.status(200).json(overview);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.get(
    '/api/invitations/preview/:token',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const rawToken = typeof req.params.token === 'string' ? req.params.token.trim() : '';
        if (rawToken.length < 16 || rawToken.length > 256) {
          throw new SupabaseFoundationError({
            code: 'VALIDATION_ERROR',
            message: 'Invalid invitation token.',
            publicMessage: 'This invitation link is invalid.',
          });
        }

        const supabase = createSupabaseForExpress(req, res);
        const { data, error } = await supabase.rpc('get_invitation_preview', {
          p_raw_token: rawToken,
        });

        if (error) throw normalizeSupabaseError(error);

        const preview = data?.[0];
        if (!preview) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Invitation not found.',
            publicMessage: 'This invitation could not be found or has expired.',
          });
        }

        res.status(200).json({ preview });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/invitations/accept',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(acceptInvitationSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const { user } = await requireAuthenticatedUser(supabase);

        const { data, error } = await supabase.rpc('accept_organization_invitation', {
          p_raw_token: input.token,
        });

        if (error || !data?.[0]) {
          throw normalizeSupabaseError(error ?? new Error('Unable to accept invitation'));
        }

        const accepted = data[0];

        // Switch active context to the newly joined organization
        await supabase
          .from('user_preferences')
          .upsert(
            {
              user_id: user.id,
              active_organization_id: accepted.organization_id,
              active_workspace_id: accepted.workspace_id,
            },
            { onConflict: 'user_id' },
          );

        const bootstrap = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());
        res.status(200).json({ accepted, session: bootstrap });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Command Center Data, Global Search, Actions, Notifications & Theme
  // --------------------------------------------------------------------------
  app.get(
    '/api/organizations/:orgId/command-center',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const workspaceIdParam =
          typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim()
            ? assertValidUuid(req.query.workspaceId.trim(), 'workspace')
            : null;
        const supabase = createSupabaseForExpress(req, res);
        const payload = await loadCommandCenterData(supabase, orgId, workspaceIdParam);
        res.status(200).json(payload);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.get(
    '/api/organizations/:orgId/search',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const query = typeof req.query.q === 'string' ? req.query.q : '';
        const workspaceIdParam =
          typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim()
            ? assertValidUuid(req.query.workspaceId.trim(), 'workspace')
            : null;
        const supabase = createSupabaseForExpress(req, res);
        const results = await searchWorkspaceRecords(supabase, orgId, query, workspaceIdParam);
        res.status(200).json({ results });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/organizations/:orgId/approvals/:approvalId/decide',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const approvalId = assertValidUuid(req.params.approvalId, 'approval');
        const input = parseBody(approvalDecisionSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const user = await requireOrganizationPermission(supabase, orgId, 'verify.decide');

        const { data, error } = await supabase
          .from('approval_requests')
          .update({
            status: input.decision,
            decided_by: user.id,
            decided_at: new Date().toISOString(),
          })
          .eq('id', approvalId)
          .eq('organization_id', orgId)
          .select('*')
          .maybeSingle();

        if (error) throw normalizeSupabaseError(error);
        if (!data) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Approval request not found.',
          });
        }
        res.status(200).json({ approval: data });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/organizations/:orgId/alerts/:alertId/status',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const alertId = assertValidUuid(req.params.alertId, 'alert');
        const input = parseBody(alertStatusSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const user = await requireOrganizationPermission(supabase, orgId, 'signal.triage');

        const { data, error } = await supabase
          .from('priority_alerts')
          .update({
            status: input.status,
            acknowledged_by: user.id,
            acknowledged_at: new Date().toISOString(),
          })
          .eq('id', alertId)
          .eq('organization_id', orgId)
          .select('*')
          .maybeSingle();

        if (error) throw normalizeSupabaseError(error);
        if (!data) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Priority alert not found.',
          });
        }
        res.status(200).json({ alert: data });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.post(
    '/api/organizations/:orgId/tasks',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const input = parseBody(createTaskSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const access = await requireOrganizationAccess(supabase, { organizationId: orgId }, [
          'owner',
          'admin',
          'analyst',
          'member',
        ]);

        const { data, error } = await supabase
          .from('workspace_tasks')
          .insert({
            organization_id: orgId,
            workspace_id: input.workspaceId,
            title: input.title,
            module: input.module,
            priority: input.priority,
            due_date: input.dueDate ?? null,
            assignee_name:
              (access.user.user_metadata?.full_name as string | undefined) ??
              access.user.email ??
              'Member',
            created_by: access.user.id,
            is_demo: false,
          })
          .select('*')
          .single();

        if (error) throw normalizeSupabaseError(error);
        res.status(201).json({ task: data });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.patch(
    '/api/organizations/:orgId/tasks/:taskId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const taskId = assertValidUuid(req.params.taskId, 'task');
        const input = parseBody(updateTaskSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        await requireOrganizationAccess(supabase, { organizationId: orgId }, [
          'owner',
          'admin',
          'analyst',
          'member',
        ]);

        const { data, error } = await supabase
          .from('workspace_tasks')
          .update({ status: input.status })
          .eq('id', taskId)
          .eq('organization_id', orgId)
          .select('*')
          .maybeSingle();

        if (error) throw normalizeSupabaseError(error);
        if (!data) {
          throw new SupabaseFoundationError({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Task not found.',
          });
        }
        res.status(200).json({ task: data });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.patch(
    '/api/notifications/:notificationId/read',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const notificationId = assertValidUuid(req.params.notificationId, 'notification');
        const supabase = createSupabaseForExpress(req, res);
        const { user } = await requireAuthenticatedUser(supabase);

        const { data, error } = await supabase
          .from('user_notifications')
          .update({ read_at: new Date().toISOString() })
          .eq('id', notificationId)
          .eq('user_id', user.id)
          .select('*')
          .maybeSingle();

        if (error) throw normalizeSupabaseError(error);
        res.status(200).json({ notification: data });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.patch(
    '/api/preferences/theme',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const input = parseBody(themePreferenceSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        const { user } = await requireAuthenticatedUser(supabase);

        const { data: existingPrefs } = await supabase
          .from('user_preferences')
          .select('notification_settings')
          .eq('user_id', user.id)
          .maybeSingle();

        const currentSettings =
          existingPrefs?.notification_settings &&
          typeof existingPrefs.notification_settings === 'object' &&
          !Array.isArray(existingPrefs.notification_settings)
            ? (existingPrefs.notification_settings as Record<string, unknown>)
            : {};

        const { error } = await supabase
          .from('user_preferences')
          .upsert(
            {
              user_id: user.id,
              theme: input.theme,
              notification_settings: {
                ...currentSettings,
                theme_explicit: true,
              },
            },
            { onConflict: 'user_id' },
          );

        if (error) throw normalizeSupabaseError(error);
        res.status(200).json({ theme: input.theme });
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // Development-only demo data seeding & cleanup (strictly gated by NODE_ENV + org.manage)
  app.post(
    '/api/organizations/:orgId/demo-data',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        if (process.env.NODE_ENV === 'production') {
          throw new SupabaseFoundationError({
            code: 'FORBIDDEN',
            message: 'Development demo data seeding is disabled in production.',
            publicMessage: 'Development demo data is disabled in production environments.',
          });
        }

        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const input = parseBody(demoDataSeedSchema, req.body);
        const supabase = createSupabaseForExpress(req, res);
        await requireOrganizationPermission(supabase, orgId, 'org.manage');

        const { error } = await supabase.rpc('seed_development_demo_data', {
          p_organization_id: orgId,
          p_workspace_id: input.workspaceId,
        });
        if (error) throw normalizeSupabaseError(error);

        const payload = await loadCommandCenterData(supabase, orgId, input.workspaceId);
        res.status(201).json(payload);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  app.delete(
    '/api/organizations/:orgId/demo-data',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const orgId = assertValidUuid(req.params.orgId, 'organization');
        const workspaceIdParam =
          typeof req.query.workspaceId === 'string' && req.query.workspaceId.trim()
            ? assertValidUuid(req.query.workspaceId.trim(), 'workspace')
            : null;
        const supabase = createSupabaseForExpress(req, res);
        await requireOrganizationPermission(supabase, orgId, 'org.manage');

        const { error } = await supabase.rpc('clear_development_demo_data', {
          p_organization_id: orgId,
        });
        if (error) throw normalizeSupabaseError(error);

        const payload = await loadCommandCenterData(supabase, orgId, workspaceIdParam);
        res.status(200).json(payload);
      } catch (err) {
        sendApiError(res, err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // Shared Slate AI Core, Ask Slate, Vault, Verify, AI Agents, Flow & BI Modules
  // --------------------------------------------------------------------------
  registerAiRoutes(app);
  registerVaultRoutes(app);
  registerVerifyRoutes(app);
  registerAgentRoutes(app);
  registerFlowRoutes(app);
  registerScoutRoutes(app);
  registerSignalRoutes(app);
  registerPulseRoutes(app);
  registerBillingRoutes(app);
  registerOrgAdminRoutes(app);
  registerPlatformAdminRoutes(app);

  return app;
}
