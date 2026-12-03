/**
 * Typed client API wrapper for Slate AI server routes.
 * Uses cookie-based sessions (`credentials: 'same-origin'`) and custom CSRF header.
 * Never reads or stores auth tokens in localStorage or sessionStorage.
 */

import type {
  CommandCenterPayload,
  GlobalSearchResultItem,
} from '../../server/command-center';
import type {
  OrganizationOverviewPayload,
  SessionBootstrap,
} from '../../server/session-context';
import type {
  ActionProposalRecord,
  AiAttachmentInput,
  AiExecutionRecord,
  AiModelSpec,
  AiTokenUsage,
  StructuredAiResponse,
  TenantCapabilitiesSnapshot,
} from '../../lib/ai/types';
import type { TableRow, ThemePreference } from '../../lib/supabase/types';
import type {
  VaultComparisonResponse,
  VaultDocumentRecord,
  VaultDocumentVersionRecord,
  VaultKnowledgeSpace,
  VaultQaResponse,
  VaultSearchMatch,
} from '../../lib/vault/types';
import type {
  VerificationFindingRecord,
  VerificationJobRecord,
  VerifyAuditLogRecord,
  VerifyFindingStatus,
  VerifyRuleDefinition,
  VerifyTemplateRecord,
} from '../../lib/verify/types';
import type {
  AgentApprovalPolicy,
  AgentExecutionLimits,
  AgentKnowledgePermissions,
  AgentModelConfig,
  AgentRecord,
  AgentRunRecord,
  AgentToolCallRecord,
  AgentsWorkspacePayload,
} from '../../lib/agents/types';
import type {
  FlowApprovalRecord,
  FlowCategory,
  FlowGraphDefinition,
  FlowRunDetailPayload,
  FlowWorkflowDetailPayload,
  FlowWorkspacePayload,
} from '../../lib/flow/types';
import type {
  ScoutFindingRecord,
  ScoutMissionRecord,
  ScoutMissionStatus,
  ScoutMissionType,
  ScoutReportRecord,
  ScoutScheduleCadence,
  ScoutSourceRecord,
  ScoutSourceType,
  ScoutTopicCategory,
  ScoutTopicRecord,
  ScoutWorkspacePayload,
} from '../../lib/scout/types';
import type {
  SignalAlertRecord,
  SignalEventRecord,
  SignalPriority,
  SignalRuleOperator,
  SignalRuleRecord,
  SignalSourceRecord,
  SignalSourceType,
  SignalWorkspacePayload,
} from '../../lib/signal/types';
import type {
  PulseAggregation,
  PulseColumnSchema,
  PulseDashboardRecord,
  PulseDashboardWidgetConfig,
  PulseDatasetRecord,
  PulseDirection,
  PulseKpiDefinitionRecord,
  PulseKpiSnapshotRecord,
  PulseNlAnalyticsResponse,
  PulseReportRecord,
  PulseUnit,
  PulseWorkspacePayload,
} from '../../lib/pulse/types';
import type {
  BillingCheckoutInitResult,
  BillingInterval,
  BillingUsageRecord,
  BillingWorkspacePayload,
  EntitlementOverrides,
  ModuleEntitlements,
  OrgAdminPayload,
  OrgDepartmentRecord,
  OrgIntegrationRecord,
  OrgTeamRecord,
  OrganizationSubscriptionRecord,
  PlatformAdminWorkspacePayload,
  PlatformSupportNoteRecord,
  SubscriptionPlanRecord,
  SubscriptionStatus,
} from '../../lib/billing/types';
import { createBrowserSupabaseClient } from '../../lib/supabase/client';
import { getSupabaseConfigStatus } from '../../lib/supabase/env';
import {
  buildStaticDemoAiMessageResponse,
  disableStaticDemoFallback,
  enableStaticDemoFallback,
  handleStaticDemoRequest,
  isStaticDemoFallbackActive,
} from './static-demo-fallback';
import { ClientApiError, type ApiErrorShape } from './api-error';
import { handleBrowserSupabaseFallback } from './browser-supabase-fallback';

export { ClientApiError, type ApiErrorShape };

let inMemoryReviewToken: string | null = null;
let inMemorySupabaseToken: string | null = null;

export function setReviewAuthToken(token: string | null): void {
  inMemoryReviewToken = token;
  if (token) {
    inMemorySupabaseToken = null;
  }
}

export function getReviewAuthToken(): string | null {
  return inMemoryReviewToken;
}

export function setSupabaseAuthToken(token: string | null): void {
  inMemorySupabaseToken = token;
  if (token) {
    inMemoryReviewToken = null;
  }
}

export function getSupabaseAuthToken(): string | null {
  return inMemorySupabaseToken;
}

function getActiveBearerToken(): string | null {
  return inMemoryReviewToken ?? inMemorySupabaseToken;
}

function buildAuthHeaders(extra?: HeadersInit): Record<string, string> {
  const base: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'SlateAI',
  };
  const bearer = getActiveBearerToken();
  if (bearer) {
    base.Authorization = `Bearer ${bearer}`;
  }
  if (extra && !Array.isArray(extra) && !(extra instanceof Headers)) {
    Object.assign(base, extra);
  }
  return base;
}

let detectedStaticHostNoApi = false;

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  if (isStaticDemoFallbackActive()) {
    return handleStaticDemoRequest<T>(path, init);
  }

  const canUseBrowserSupabaseFallback =
    path.startsWith('/api/') &&
    path !== '/api/demo/login' &&
    getSupabaseConfigStatus().publicReady;

  if (detectedStaticHostNoApi && canUseBrowserSupabaseFallback) {
    return handleBrowserSupabaseFallback<T>(path, init);
  }

  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: buildAuthHeaders(init?.headers),
  });

  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  const isHtmlStaticFallback =
    path.startsWith('/api/') &&
    parsed === null &&
    (contentType.includes('text/html') || text.trimStart().startsWith('<'));

  if (isHtmlStaticFallback) {
    if (canUseBrowserSupabaseFallback) {
      detectedStaticHostNoApi = true;
      return handleBrowserSupabaseFallback<T>(path, init);
    }
    throw new ClientApiError(
      404,
      'API_UNREACHABLE',
      'Slate AI backend API is unreachable on this static host and public Supabase build variables (NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) are missing.',
    );
  }

  if (!response.ok) {
    const errObj = (parsed as { error?: ApiErrorShape } | null)?.error;
    if ((response.status === 404 || response.status === 405) && !errObj && path.startsWith('/api/')) {
      if (canUseBrowserSupabaseFallback) {
        detectedStaticHostNoApi = true;
        return handleBrowserSupabaseFallback<T>(path, init);
      }
      throw new ClientApiError(
        404,
        'API_UNREACHABLE',
        'Slate AI backend API is unreachable on this host and public Supabase build variables (NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) are missing.',
      );
    }
    throw new ClientApiError(
      response.status,
      errObj?.code ?? 'REQUEST_FAILED',
      errObj?.message ?? `Request failed (${response.status}).`,
    );
  }

  return parsed as T;
}

export interface SignupResponse {
  requiresEmailVerification: boolean;
  email: string;
  session: SessionBootstrap | null;
  accessToken?: string | null;
}

export type LoginResponse = SessionBootstrap & {
  accessToken?: string | null;
};

export interface AuthCallbackExchangeResponse {
  session: SessionBootstrap;
  accessToken: string | null;
  type: string | null;
}

export interface OnboardResponse {
  created: {
    organization_id: string;
    workspace_id: string;
    slug: string;
  };
  session: SessionBootstrap;
}

export interface InvitationPreview {
  organization_name: string;
  workspace_name: string | null;
  role_name: string;
  role_key: string;
  invited_email_masked: string;
  status: string;
  expires_at: string;
}

export interface CreateInvitationResponse {
  invitation: {
    id: string;
    organization_id: string;
    workspace_id: string | null;
    email: string;
    role_key: string;
    status: string;
    expires_at: string;
  };
  inviteUrl: string;
  overview: OrganizationOverviewPayload;
}

export interface AiProviderHealthItem {
  provider: string;
  displayName: string;
  configured: boolean;
  supportsStreaming: boolean;
  supportsStructuredOutput: boolean;
  supportsMultimodal: boolean;
}

export interface AiStatusResponse {
  providers: AiProviderHealthItem[];
  models: AiModelSpec[];
  defaultModelId: string;
  migrationPending: boolean;
  capabilities: TenantCapabilitiesSnapshot;
  suggestions: string[];
  usageToday: {
    requestsToday: number;
    tokensToday: number;
    estimatedCostUsdToday: number;
  };
  rateLimit: {
    userRemainingPerMinute: number;
    orgRemainingPerMinute: number;
    userLimitPerMinute: number;
    orgLimitPerMinute: number;
    orgDailyTokenLimit: number;
  };
  authorizedTools: Array<{
    name: string;
    description: string;
    sensitivity: 'standard' | 'sensitive';
    requiresApproval: boolean;
    argumentsHint: string;
  }>;
}

export interface AiConversationsListResponse {
  migrationPending: boolean;
  conversations: TableRow<'ai_conversations'>[];
}

export interface AiConversationDetailResponse {
  conversation: TableRow<'ai_conversations'>;
  messages: TableRow<'ai_messages'>[];
  actions: ActionProposalRecord[];
}

export interface AiSendMessageResponse {
  userMessage: TableRow<'ai_messages'>;
  assistantMessage: TableRow<'ai_messages'>;
  structured: StructuredAiResponse;
  actions: ActionProposalRecord[];
  execution: AiExecutionRecord | null;
  usage: AiTokenUsage;
}

export interface AiExecutionsResponse {
  migrationPending: boolean;
  executions: AiExecutionRecord[];
  usageToday: {
    requestsToday: number;
    tokensToday: number;
    estimatedCostUsdToday: number;
    migrationPending?: boolean;
  };
}

export type AiActionCommand =
  | 'submit_for_approval'
  | 'approve'
  | 'reject'
  | 'execute'
  | 'retry';

export interface StreamAiMessageCallbacks {
  onUserMessage?: (message: TableRow<'ai_messages'>) => void;
  onDelta?: (delta: string) => void;
  onComplete?: (payload: AiSendMessageResponse) => void;
}

async function streamAiMessageRequest(
  conversationId: string,
  payload: {
    content: string;
    modelId?: string;
    stream?: boolean;
    attachments?: AiAttachmentInput[];
  },
  callbacks: StreamAiMessageCallbacks,
  signal?: AbortSignal,
): Promise<AiSendMessageResponse> {
  if (isStaticDemoFallbackActive()) {
    const demoResponse = buildStaticDemoAiMessageResponse(
      conversationId,
      payload.content,
      payload.modelId,
    );
    callbacks.onUserMessage?.(demoResponse.userMessage);
    callbacks.onDelta?.(demoResponse.assistantMessage.content);
    callbacks.onComplete?.(demoResponse);
    return demoResponse;
  }

  if (detectedStaticHostNoApi) {
    throw new ClientApiError(
      503,
      'SERVER_RUNTIME_REQUIRED',
      'Ask Slate live AI requires the Slate AI Node.js server (`npm start`, entry: `server.mjs`). Switch your Hostinger site from Static Hosting to Node.js Web App with `GEMINI_API_KEY` configured.',
    );
  }

  const response = await fetch(
    `/api/ai/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: 'POST',
      credentials: 'same-origin',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        'X-Requested-With': 'SlateAI',
        ...(getActiveBearerToken() ? { Authorization: `Bearer ${getActiveBearerToken()}` } : {}),
      },
      body: JSON.stringify({
        content: payload.content,
        modelId: payload.modelId,
        stream: payload.stream ?? true,
        attachments: payload.attachments,
      }),
    },
  );

  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || contentType.includes('text/html')) {
    const text = await response.text();
    let errObj: ApiErrorShape | undefined;
    try {
      errObj = (JSON.parse(text) as { error?: ApiErrorShape }).error;
    } catch {
      errObj = undefined;
    }
    if (
      !errObj &&
      (response.status === 404 ||
        response.status === 405 ||
        contentType.includes('text/html') ||
        text.trimStart().startsWith('<'))
    ) {
      detectedStaticHostNoApi = true;
      throw new ClientApiError(
        503,
        'SERVER_RUNTIME_REQUIRED',
        'Ask Slate live AI requires the Slate AI Node.js server (`npm start`, entry: `server.mjs`). Switch your Hostinger site from Static Hosting to Node.js Web App with `GEMINI_API_KEY` configured.',
      );
    }
    throw new ClientApiError(
      response.status,
      errObj?.code ?? 'AI_REQUEST_FAILED',
      errObj?.message ?? `Request failed (${response.status}).`,
    );
  }

  if (contentType.includes('application/json') || !response.body) {
    const parsed = (await response.json()) as AiSendMessageResponse;
    callbacks.onUserMessage?.(parsed.userMessage);
    callbacks.onComplete?.(parsed);
    return parsed;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let completedPayload: AiSendMessageResponse | null = null;

  const processEventBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === 'user_message' && parsed.message) {
      callbacks.onUserMessage?.(parsed.message as TableRow<'ai_messages'>);
    } else if (eventName === 'delta' && typeof parsed.text === 'string') {
      callbacks.onDelta?.(parsed.text);
    } else if (eventName === 'complete') {
      completedPayload = parsed as unknown as AiSendMessageResponse;
      callbacks.onComplete?.(completedPayload);
    } else if (eventName === 'error') {
      const code = typeof parsed.code === 'string' ? parsed.code : 'AI_STREAM_ERROR';
      const message =
        typeof parsed.message === 'string'
          ? parsed.message
          : 'An error occurred while streaming the response.';
      throw new ClientApiError(500, code, message);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let separatorIndex = buffer.indexOf('\n\n');
    while (separatorIndex !== -1) {
      const eventBlock = buffer.slice(0, separatorIndex).trim();
      buffer = buffer.slice(separatorIndex + 2);
      if (eventBlock) {
        processEventBlock(eventBlock);
      }
      separatorIndex = buffer.indexOf('\n\n');
    }
  }

  if (buffer.trim()) {
    processEventBlock(buffer.trim());
  }

  if (!completedPayload) {
    throw new ClientApiError(
      500,
      'STREAM_INCOMPLETE',
      'The AI response stream ended before completion.',
    );
  }
  return completedPayload;
}

function buildUnauthenticatedStaticSession(configured: boolean): SessionBootstrap {
  return {
    authenticated: false,
    configured,
    googleOAuthEnabled: false,
    needsOnboarding: false,
    user: null,
    organizations: [],
    activeOrganization: null,
    workspaces: [],
    activeWorkspace: null,
    permissions: [],
    theme: 'light',
    platformAdmin: { isPlatformAdmin: false, role: null },
    demoAccessEnabled: true,
    isDemoSession: false,
  };
}

function isApiUnreachableError(err: unknown): boolean {
  return err instanceof ClientApiError && err.code === 'API_UNREACHABLE';
}

export const slateApi = {
  getSession: async (): Promise<SessionBootstrap> => {
    try {
      return await apiRequest<SessionBootstrap>('/api/auth/session', { method: 'GET' });
    } catch (err) {
      if (!isApiUnreachableError(err)) {
        throw err;
      }
      return buildUnauthenticatedStaticSession(getSupabaseConfigStatus().publicReady);
    }
  },

  signup: async (payload: {
    fullName: string;
    email: string;
    password: string;
    next?: string;
  }): Promise<SignupResponse> =>
    apiRequest<SignupResponse>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: async (payload: { email: string; password: string }): Promise<LoginResponse> =>
    apiRequest<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sendEmailOtp: async (payload: {
    email: string;
    fullName?: string;
    intent: 'login' | 'signup';
    next?: string;
  }): Promise<{ ok: boolean; email: string; message: string }> =>
    apiRequest<{ ok: boolean; email: string; message: string }>('/api/auth/otp/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  verifyEmailOtp: async (payload: {
    email: string;
    token: string;
    fullName?: string;
    intent?: 'login' | 'signup';
    next?: string;
  }): Promise<LoginResponse> =>
    apiRequest<LoginResponse>('/api/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  exchangeAuthCallback: (payload: {
    code?: string;
    tokenHash?: string;
    type?: 'signup' | 'recovery' | 'email' | 'invite' | 'magiclink' | 'email_change';
    accessToken?: string;
    refreshToken?: string;
  }) =>
    apiRequest<AuthCallbackExchangeResponse>('/api/auth/session/exchange', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  claimReviewAccess: (payload: { email: string; password: string }) =>
    apiRequest<{
      token: string;
      expiresAt: string;
      ttlSeconds: number;
      session: SessionBootstrap;
    }>('/api/review/claim', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginReviewAccess: (payload: { email: string; password: string }) =>
    apiRequest<{
      token: string;
      expiresAt: string;
      ttlSeconds: number;
      session: SessionBootstrap;
    }>('/api/review/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loginDemo: async (payload: {
    fullName: string;
    email: string;
    source?: string;
    acceptedSampleDataNotice?: boolean;
  }) => {
    const cleanPayload = {
      fullName: payload.fullName.trim(),
      email: payload.email.trim().toLowerCase(),
      source: payload.source?.trim() || 'interactive_demo',
      acceptedSampleDataNotice: payload.acceptedSampleDataNotice ?? true,
    };
    try {
      return await apiRequest<{
        token: string;
        expiresAt: string;
        ttlSeconds: number;
        session: SessionBootstrap;
        leadSaved?: boolean;
      }>('/api/demo/login', {
        method: 'POST',
        body: JSON.stringify(cleanPayload),
      });
    } catch (err) {
      if (isApiUnreachableError(err)) {
        if (getSupabaseConfigStatus().publicReady) {
          try {
            const client = createBrowserSupabaseClient();
            await client.from('demo_leads').insert({
              full_name: cleanPayload.fullName,
              email: cleanPayload.email,
              source: cleanPayload.source,
              user_agent:
                typeof navigator !== 'undefined' && navigator.userAgent
                  ? navigator.userAgent.slice(0, 512)
                  : null,
            });
          } catch {
            // Best-effort lead persistence in static-only mode; never block demo entry
          }
        }
        return enableStaticDemoFallback({
          fullName: cleanPayload.fullName,
          email: cleanPayload.email,
        });
      }
      throw err;
    }
  },

  logout: async () => {
    const wasStaticDemo = isStaticDemoFallbackActive();
    disableStaticDemoFallback();
    if (wasStaticDemo) {
      setSupabaseAuthToken(null);
      return { ok: true };
    }
    try {
      const result = await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
      setSupabaseAuthToken(null);
      return result;
    } catch (err) {
      setSupabaseAuthToken(null);
      if (isApiUnreachableError(err)) {
        if (getSupabaseConfigStatus().publicReady) {
          await createBrowserSupabaseClient().auth.signOut().catch(() => {});
        }
        return { ok: true };
      }
      throw err;
    }
  },

  resendVerification: (email: string) =>
    apiRequest<{ ok: boolean; message: string }>('/api/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  forgotPassword: async (email: string) => {
    try {
      return await apiRequest<{ ok: boolean; message: string }>('/api/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    } catch (err) {
      if (!isApiUnreachableError(err) || !getSupabaseConfigStatus().publicReady) {
        throw err;
      }
      const client = createBrowserSupabaseClient();
      const normalizedOrigin = window.location.origin.replace(
        /^(https?:\/\/)www\.(one\.slateai\.dev)(:\d+)?$/i,
        '$1$2$3',
      );
      const { error } = await client.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${normalizedOrigin}/auth/reset-password`,
      });
      if (error) {
        throw new ClientApiError(400, 'RESET_FAILED', error.message);
      }
      return { ok: true, message: 'Password reset link sent. Please check your inbox.' };
    }
  },

  resetPassword: (password: string) =>
    apiRequest<{ ok: boolean }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  startGoogleOAuth: (next?: string) =>
    apiRequest<{ url: string }>('/api/auth/oauth/google', {
      method: 'POST',
      body: JSON.stringify({ next }),
    }),

  onboardOrganization: (payload: {
    accountType: 'individual' | 'business';
    organizationName: string;
    slug?: string;
    workspaceName?: string;
  }) =>
    apiRequest<OnboardResponse>('/api/organizations/onboard', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  switchContext: (payload: { organizationId: string; workspaceId?: string | null }) =>
    apiRequest<SessionBootstrap>('/api/organizations/switch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getOrganizationOverview: (orgId: string) =>
    apiRequest<OrganizationOverviewPayload>(`/api/organizations/${encodeURIComponent(orgId)}/overview`, {
      method: 'GET',
    }),

  createWorkspace: (orgId: string, payload: { name: string; description?: string | null }) =>
    apiRequest<{ overview: OrganizationOverviewPayload }>(
      `/api/organizations/${encodeURIComponent(orgId)}/workspaces`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  renameWorkspace: (workspaceId: string, payload: { name: string; description?: string | null }) =>
    apiRequest<{ overview: OrganizationOverviewPayload }>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  manageWorkspaceMember: (
    workspaceId: string,
    payload: { userId: string; roleKey: 'admin' | 'analyst' | 'member' | 'viewer' },
  ) =>
    apiRequest<OrganizationOverviewPayload>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  removeWorkspaceMember: (workspaceId: string, userId: string) =>
    apiRequest<OrganizationOverviewPayload>(
      `/api/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    ),

  updateOrganizationMemberRole: (
    orgId: string,
    userId: string,
    roleKey: 'owner' | 'admin' | 'analyst' | 'member' | 'viewer',
  ) =>
    apiRequest<OrganizationOverviewPayload>(
      `/api/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ roleKey }),
      },
    ),

  removeOrganizationMember: (orgId: string, userId: string) =>
    apiRequest<OrganizationOverviewPayload>(
      `/api/organizations/${encodeURIComponent(orgId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    ),

  createInvitation: (
    orgId: string,
    payload: { email: string; roleKey: 'admin' | 'analyst' | 'member' | 'viewer'; workspaceId?: string | null },
  ) =>
    apiRequest<CreateInvitationResponse>(
      `/api/organizations/${encodeURIComponent(orgId)}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  revokeInvitation: (invitationId: string) =>
    apiRequest<OrganizationOverviewPayload>(
      `/api/invitations/${encodeURIComponent(invitationId)}`,
      { method: 'DELETE' },
    ),

  previewInvitation: (token: string) =>
    apiRequest<{ preview: InvitationPreview }>(
      `/api/invitations/preview/${encodeURIComponent(token)}`,
      { method: 'GET' },
    ),

  acceptInvitation: (token: string) =>
    apiRequest<{ session: SessionBootstrap }>('/api/invitations/accept', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  getCommandCenter: (orgId: string, workspaceId?: string | null) => {
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return apiRequest<CommandCenterPayload>(
      `/api/organizations/${encodeURIComponent(orgId)}/command-center${qs}`,
      { method: 'GET' },
    );
  },

  searchWorkspace: (orgId: string, query: string, workspaceId?: string | null) => {
    const params = new URLSearchParams({ q: query });
    if (workspaceId) params.set('workspaceId', workspaceId);
    return apiRequest<{ results: GlobalSearchResultItem[] }>(
      `/api/organizations/${encodeURIComponent(orgId)}/search?${params.toString()}`,
      { method: 'GET' },
    );
  },

  decideApproval: (orgId: string, approvalId: string, decision: 'approved' | 'rejected') =>
    apiRequest<{ approval: TableRow<'approval_requests'> }>(
      `/api/organizations/${encodeURIComponent(orgId)}/approvals/${encodeURIComponent(approvalId)}/decide`,
      { method: 'POST', body: JSON.stringify({ decision }) },
    ),

  updateAlertStatus: (orgId: string, alertId: string, status: 'acknowledged' | 'resolved') =>
    apiRequest<{ alert: TableRow<'priority_alerts'> }>(
      `/api/organizations/${encodeURIComponent(orgId)}/alerts/${encodeURIComponent(alertId)}/status`,
      { method: 'POST', body: JSON.stringify({ status }) },
    ),

  createTask: (
    orgId: string,
    payload: {
      workspaceId: string;
      title: string;
      module?: 'core' | 'vault' | 'scout' | 'signal' | 'pulse' | 'flow' | 'verify';
      priority?: 'high' | 'medium' | 'low';
      dueDate?: string | null;
    },
  ) =>
    apiRequest<{ task: TableRow<'workspace_tasks'> }>(
      `/api/organizations/${encodeURIComponent(orgId)}/tasks`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  updateTaskStatus: (
    orgId: string,
    taskId: string,
    status: 'open' | 'in_progress' | 'completed',
  ) =>
    apiRequest<{ task: TableRow<'workspace_tasks'> }>(
      `/api/organizations/${encodeURIComponent(orgId)}/tasks/${encodeURIComponent(taskId)}`,
      { method: 'PATCH', body: JSON.stringify({ status }) },
    ),

  markNotificationRead: (notificationId: string) =>
    apiRequest<{ notification: TableRow<'user_notifications'> | null }>(
      `/api/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: 'PATCH' },
    ),

  updateThemePreference: (theme: ThemePreference) =>
    apiRequest<{ theme: ThemePreference }>('/api/preferences/theme', {
      method: 'PATCH',
      body: JSON.stringify({ theme }),
    }),

  seedDevelopmentDemoData: (orgId: string, workspaceId: string) =>
    apiRequest<CommandCenterPayload>(
      `/api/organizations/${encodeURIComponent(orgId)}/demo-data`,
      { method: 'POST', body: JSON.stringify({ workspaceId }) },
    ),

  clearDevelopmentDemoData: (orgId: string, workspaceId?: string | null) => {
    const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return apiRequest<CommandCenterPayload>(
      `/api/organizations/${encodeURIComponent(orgId)}/demo-data${qs}`,
      { method: 'DELETE' },
    );
  },

  // --------------------------------------------------------------------------
  // Shared Slate AI Core & Ask Slate (server resolves active org/workspace/RBAC)
  // --------------------------------------------------------------------------
  getAiStatus: () => apiRequest<AiStatusResponse>('/api/ai/status', { method: 'GET' }),

  listAiConversations: () =>
    apiRequest<AiConversationsListResponse>('/api/ai/conversations', { method: 'GET' }),

  createAiConversation: (payload?: { title?: string; modelId?: string }) =>
    apiRequest<{ conversation: TableRow<'ai_conversations'> }>('/api/ai/conversations', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  getAiConversation: (conversationId: string) =>
    apiRequest<AiConversationDetailResponse>(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}`,
      { method: 'GET' },
    ),

  deleteAiConversation: (conversationId: string) =>
    apiRequest<{ ok: boolean }>(
      `/api/ai/conversations/${encodeURIComponent(conversationId)}`,
      { method: 'DELETE' },
    ),

  sendAiMessageStream: (
    conversationId: string,
    payload: {
      content: string;
      modelId?: string;
      stream?: boolean;
      attachments?: AiAttachmentInput[];
    },
    callbacks: StreamAiMessageCallbacks,
    signal?: AbortSignal,
  ) => streamAiMessageRequest(conversationId, payload, callbacks, signal),

  listAiActions: () =>
    apiRequest<{ migrationPending: boolean; actions: ActionProposalRecord[] }>('/api/ai/actions', {
      method: 'GET',
    }),

  transitionAiAction: (
    actionId: string,
    payload: { command: AiActionCommand; rejectionReason?: string },
  ) =>
    apiRequest<{ action: ActionProposalRecord }>(
      `/api/ai/actions/${encodeURIComponent(actionId)}/transition`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  listAiExecutions: () =>
    apiRequest<AiExecutionsResponse>('/api/ai/executions', { method: 'GET' }),

  // --------------------------------------------------------------------------
  // Slate Vault (Knowledge Spaces, Private Storage, Versioning, pgvector Search, Q&A, Compare)
  // --------------------------------------------------------------------------
  listVaultSpaces: () =>
    apiRequest<{ migrationPending: boolean; spaces: VaultKnowledgeSpace[] }>('/api/vault/spaces', {
      method: 'GET',
    }),

  createVaultSpace: (payload: { name: string; description?: string | null }) =>
    apiRequest<{ space: VaultKnowledgeSpace }>('/api/vault/spaces', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listVaultDocuments: (spaceId?: string | null) => {
    const qs = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : '';
    return apiRequest<{ migrationPending: boolean; documents: VaultDocumentRecord[] }>(
      `/api/vault/documents${qs}`,
      { method: 'GET' },
    );
  },

  uploadVaultDocument: (payload: {
    spaceId?: string | null;
    title?: string | null;
    fileName: string;
    mimeType: string;
    base64Data: string;
  }) =>
    apiRequest<{ document: VaultDocumentRecord; version: VaultDocumentVersionRecord }>(
      '/api/vault/documents',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getVaultDocumentDetail: (documentId: string) =>
    apiRequest<{
      document: VaultDocumentRecord;
      versions: VaultDocumentVersionRecord[];
      chunksPreview: Array<{
        id: string;
        chunkIndex: number;
        pageOrSection: string;
        content: string;
        tokenEstimate: number;
      }>;
    }>(`/api/vault/documents/${encodeURIComponent(documentId)}`, { method: 'GET' }),

  uploadVaultDocumentVersion: (
    documentId: string,
    payload: { fileName: string; mimeType: string; base64Data: string },
  ) =>
    apiRequest<{ document: VaultDocumentRecord; version: VaultDocumentVersionRecord }>(
      `/api/vault/documents/${encodeURIComponent(documentId)}/versions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  reprocessVaultDocument: (documentId: string) =>
    apiRequest<{ document: VaultDocumentRecord }>(
      `/api/vault/documents/${encodeURIComponent(documentId)}/reprocess`,
      { method: 'POST' },
    ),

  getVaultDocumentDownloadUrl: (documentId: string, versionNumber?: number) => {
    const qs = versionNumber ? `?version=${encodeURIComponent(String(versionNumber))}` : '';
    return apiRequest<{ signedUrl: string; expiresInSeconds: number; fileName: string }>(
      `/api/vault/documents/${encodeURIComponent(documentId)}/download${qs}`,
      { method: 'GET' },
    );
  },

  deleteVaultDocument: (documentId: string) =>
    apiRequest<{ ok: boolean }>(`/api/vault/documents/${encodeURIComponent(documentId)}`, {
      method: 'DELETE',
    }),

  semanticSearchVault: (payload: {
    query: string;
    spaceId?: string | null;
    documentIds?: string[] | null;
    limit?: number;
  }) =>
    apiRequest<{ matches: VaultSearchMatch[]; retrievalMethod: 'pgvector' | 'lexical' }>(
      '/api/vault/search',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  askVaultQuestion: (payload: {
    question: string;
    spaceId?: string | null;
    documentIds?: string[] | null;
  }) =>
    apiRequest<VaultQaResponse>('/api/vault/qa', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  compareVaultDocuments: (payload: {
    documentAId: string;
    documentBId: string;
    focusPrompt?: string | null;
  }) =>
    apiRequest<VaultComparisonResponse>('/api/vault/compare', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --------------------------------------------------------------------------
  // Slate Verify (Templates, Rules, Extraction & Comparison Jobs, Human Review, Audit Trail)
  // --------------------------------------------------------------------------
  listVerifyTemplates: () =>
    apiRequest<{ migrationPending: boolean; templates: VerifyTemplateRecord[] }>(
      '/api/verify/templates',
      { method: 'GET' },
    ),

  createVerifyTemplate: (payload: {
    name: string;
    description: string;
    sourceDocLabel: string;
    targetDocLabel: string;
    rules: VerifyRuleDefinition[];
  }) =>
    apiRequest<{ template: VerifyTemplateRecord }>('/api/verify/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listVerifyJobs: () =>
    apiRequest<{ migrationPending: boolean; jobs: VerificationJobRecord[] }>('/api/verify/jobs', {
      method: 'GET',
    }),

  runVerifyJob: (payload: {
    templateId?: string | null;
    sourceDocumentId: string;
    targetDocumentId: string;
    title?: string | null;
  }) =>
    apiRequest<{
      job: VerificationJobRecord;
      findings: VerificationFindingRecord[];
      auditLogs: VerifyAuditLogRecord[];
    }>('/api/verify/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getVerifyJobDetail: (jobId: string) =>
    apiRequest<{
      job: VerificationJobRecord;
      findings: VerificationFindingRecord[];
      auditLogs: VerifyAuditLogRecord[];
    }>(`/api/verify/jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }),

  decideVerifyFinding: (
    findingId: string,
    payload: { decision: Exclude<VerifyFindingStatus, 'open'>; note?: string | null },
  ) =>
    apiRequest<{ finding: VerificationFindingRecord }>(
      `/api/verify/findings/${encodeURIComponent(findingId)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  reviewVerifyJob: (
    jobId: string,
    payload: { decision: 'approved' | 'rejected'; reviewNotes?: string | null },
  ) =>
    apiRequest<{
      job: VerificationJobRecord;
      findings: VerificationFindingRecord[];
      auditLogs: VerifyAuditLogRecord[];
    }>(`/api/verify/jobs/${encodeURIComponent(jobId)}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listVerifyAuditLogs: () =>
    apiRequest<{ migrationPending: boolean; auditLogs: VerifyAuditLogRecord[] }>(
      '/api/verify/audit-logs',
      { method: 'GET' },
    ),

  // --------------------------------------------------------------------------
  // Shared Slate AI Agents Framework
  // --------------------------------------------------------------------------
  getAgentsWorkspace: () =>
    apiRequest<AgentsWorkspacePayload>('/api/agents', { method: 'GET' }),

  updateAgentConfig: (
    agentId: string,
    payload: {
      objective?: string;
      isEnabled?: boolean;
      modelConfig?: AgentModelConfig;
      allowedTools?: string[];
      knowledgePermissions?: AgentKnowledgePermissions;
      executionLimits?: AgentExecutionLimits;
      approvalPolicy?: AgentApprovalPolicy;
    },
  ) =>
    apiRequest<{ agent: AgentRecord }>(`/api/agents/${encodeURIComponent(agentId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  runAgent: (
    agentId: string,
    payload: { goal: string; additionalContext?: Record<string, unknown> },
  ) =>
    apiRequest<{ run: AgentRunRecord; toolCalls: AgentToolCallRecord[] }>(
      `/api/agents/${encodeURIComponent(agentId)}/run`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getAgentRunDetail: (runId: string) =>
    apiRequest<{ run: AgentRunRecord; toolCalls: AgentToolCallRecord[] }>(
      `/api/agents/runs/${encodeURIComponent(runId)}`,
      { method: 'GET' },
    ),

  // --------------------------------------------------------------------------
  // Slate Flow — Structured Workflows, Versions, Execution & Approval Gates
  // --------------------------------------------------------------------------
  getFlowWorkspace: () =>
    apiRequest<FlowWorkspacePayload>('/api/flow/workspace', { method: 'GET' }),

  createFlowWorkflow: (payload: {
    name: string;
    description?: string;
    category?: FlowCategory;
    templateKey?: string | null;
    autoPublish?: boolean;
    graph?: FlowGraphDefinition;
  }) =>
    apiRequest<FlowWorkflowDetailPayload>('/api/flow/workflows', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getFlowWorkflowDetail: (workflowId: string) =>
    apiRequest<FlowWorkflowDetailPayload>(
      `/api/flow/workflows/${encodeURIComponent(workflowId)}`,
      { method: 'GET' },
    ),

  saveFlowDraftVersion: (
    workflowId: string,
    payload: { graph: FlowGraphDefinition; changeNote?: string | null },
  ) =>
    apiRequest<FlowWorkflowDetailPayload>(
      `/api/flow/workflows/${encodeURIComponent(workflowId)}/versions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  publishFlowVersion: (workflowId: string, versionNumber?: number) =>
    apiRequest<FlowWorkflowDetailPayload>(
      `/api/flow/workflows/${encodeURIComponent(workflowId)}/publish`,
      {
        method: 'POST',
        body: JSON.stringify(versionNumber !== undefined ? { versionNumber } : {}),
      },
    ),

  executeFlowWorkflow: (
    workflowId: string,
    payload: { idempotencyKey?: string | null; triggerPayload: Record<string, unknown> },
  ) =>
    apiRequest<FlowRunDetailPayload & { deduplicated: boolean }>(
      `/api/flow/workflows/${encodeURIComponent(workflowId)}/execute`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  getFlowRunDetail: (runId: string) =>
    apiRequest<FlowRunDetailPayload>(`/api/flow/runs/${encodeURIComponent(runId)}`, {
      method: 'GET',
    }),

  retryFlowRun: (runId: string) =>
    apiRequest<FlowRunDetailPayload>(`/api/flow/runs/${encodeURIComponent(runId)}/retry`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  decideFlowApproval: (
    approvalId: string,
    payload: { decision: 'approved' | 'rejected'; decisionNote?: string | null },
  ) =>
    apiRequest<{ approval: FlowApprovalRecord; runDetail: FlowRunDetailPayload }>(
      `/api/flow/approvals/${encodeURIComponent(approvalId)}/decide`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // --------------------------------------------------------------------------
  // Slate Scout — Authorized External Research, Monitoring & Competitive Intel
  // --------------------------------------------------------------------------
  getScoutWorkspace: () =>
    apiRequest<ScoutWorkspacePayload>('/api/scout/workspace', { method: 'GET' }),

  createScoutMission: (payload: {
    title: string;
    objective: string;
    missionType: ScoutMissionType;
    scheduleCadence?: ScoutScheduleCadence;
    competitorNames?: string[];
  }) =>
    apiRequest<{ mission: ScoutMissionRecord }>('/api/scout/missions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateScoutMission: (
    missionId: string,
    payload: { status?: ScoutMissionStatus; scheduleCadence?: ScoutScheduleCadence },
  ) =>
    apiRequest<{ mission: ScoutMissionRecord }>(
      `/api/scout/missions/${encodeURIComponent(missionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  createScoutTopic: (payload: {
    missionId: string;
    name: string;
    keywords?: string[];
    category?: ScoutTopicCategory;
    priority?: 'high' | 'medium' | 'low';
  }) =>
    apiRequest<{ topic: ScoutTopicRecord }>('/api/scout/topics', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createScoutSource: (payload: {
    name: string;
    sourceType: ScoutSourceType;
    endpointUrl?: string | null;
    domain?: string;
    trustTier?: 'primary' | 'authorized' | 'monitored';
  }) =>
    apiRequest<{ source: ScoutSourceRecord }>('/api/scout/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runScoutMission: (
    missionId: string,
    payload?: { sourceId?: string | null; useGeminiSearchGrounding?: boolean },
  ) =>
    apiRequest<{
      findingsCreated: ScoutFindingRecord[];
      providerMessages: string[];
      tokensUsed: number;
    }>(`/api/scout/missions/${encodeURIComponent(missionId)}/run`, {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  generateScoutReport: (payload: { title: string; missionId?: string | null }) =>
    apiRequest<{ report: ScoutReportRecord }>('/api/scout/reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // --------------------------------------------------------------------------
  // Slate Signal — Deterministic Threshold Rules, Real Event Ingestion & Alerts
  // --------------------------------------------------------------------------
  getSignalWorkspace: () =>
    apiRequest<SignalWorkspacePayload>('/api/signal/workspace', { method: 'GET' }),

  createSignalSource: (payload: {
    name: string;
    sourceKey: string;
    sourceType: SignalSourceType;
    description?: string | null;
  }) =>
    apiRequest<{ source: SignalSourceRecord }>('/api/signal/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createSignalRule: (payload: {
    sourceId?: string | null;
    name: string;
    description?: string | null;
    metricKey: string;
    operator: SignalRuleOperator;
    thresholdValue?: number | null;
    thresholdText?: string | null;
    priority?: SignalPriority;
    escalationTarget?: string | null;
    escalationSlaMinutes?: number;
  }) =>
    apiRequest<{ rule: SignalRuleRecord }>('/api/signal/rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleSignalRule: (ruleId: string, isEnabled: boolean) =>
    apiRequest<{ rule: SignalRuleRecord }>(
      `/api/signal/rules/${encodeURIComponent(ruleId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ isEnabled }),
      },
    ),

  ingestSignalEvent: (payload: {
    sourceId: string;
    eventType: string;
    metricKey: string;
    metricValue?: number | null;
    previousValue?: number | null;
    textValue?: string | null;
    payload?: Record<string, unknown>;
  }) =>
    apiRequest<{ event: SignalEventRecord; triggeredAlerts: SignalAlertRecord[] }>(
      '/api/signal/events',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  generateSignalAiObservation: (payload?: { focusPrompt?: string }) =>
    apiRequest<{ alert: SignalAlertRecord }>('/api/signal/observations', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  actOnSignalAlert: (
    alertId: string,
    payload: {
      action: 'assign' | 'acknowledge' | 'escalate' | 'resolve';
      assignedToName?: string;
      escalatedTo?: string;
      resolutionNote?: string;
    },
  ) =>
    apiRequest<{ alert: SignalAlertRecord }>(
      `/api/signal/alerts/${encodeURIComponent(alertId)}/action`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  // --------------------------------------------------------------------------
  // Slate Pulse — Validated Datasets, SQL-Backed KPIs, Dashboards & NL Analytics
  // --------------------------------------------------------------------------
  getPulseWorkspace: () =>
    apiRequest<PulseWorkspacePayload>('/api/pulse/workspace', { method: 'GET' }),

  createPulseDataset: (payload: {
    name: string;
    datasetKey: string;
    description?: string | null;
    sourceSystem?: string;
    schema: PulseColumnSchema[];
    rows?: Array<Record<string, unknown>>;
    csvText?: string;
  }) =>
    apiRequest<{ dataset: PulseDatasetRecord }>('/api/pulse/datasets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createPulseKpi: (payload: {
    datasetId: string;
    kpiKey: string;
    name: string;
    description?: string | null;
    aggregation: PulseAggregation;
    valueColumn: string;
    denominatorColumn?: string | null;
    periodColumn?: string | null;
    filterColumn?: string | null;
    filterValue?: string | null;
    unit?: PulseUnit;
    targetValue?: number | null;
    direction?: PulseDirection;
  }) =>
    apiRequest<{ kpi: PulseKpiDefinitionRecord; snapshots: PulseKpiSnapshotRecord[] }>(
      '/api/pulse/kpis',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  recomputePulseKpi: (kpiId: string) =>
    apiRequest<{ snapshots: PulseKpiSnapshotRecord[] }>(
      `/api/pulse/kpis/${encodeURIComponent(kpiId)}/compute`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      },
    ),

  savePulseDashboard: (payload: {
    dashboardId?: string;
    name: string;
    description?: string | null;
    layout: PulseDashboardWidgetConfig[];
  }) =>
    apiRequest<{ dashboard: PulseDashboardRecord }>('/api/pulse/dashboards', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  generatePulseReport: (payload: { title: string; dashboardId?: string | null }) =>
    apiRequest<{ report: PulseReportRecord }>('/api/pulse/reports', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  queryPulseAnalytics: (question: string) =>
    apiRequest<PulseNlAnalyticsResponse>('/api/pulse/analytics/query', {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  // --------------------------------------------------------------------------
  // Commercial Subscriptions & Billing
  // --------------------------------------------------------------------------
  getBillingWorkspace: () =>
    apiRequest<BillingWorkspacePayload>('/api/billing/workspace', { method: 'GET' }),

  startSubscriptionTrial: (payload: { planKey: string; billingInterval: BillingInterval }) =>
    apiRequest<{
      subscription: OrganizationSubscriptionRecord;
      workspace: BillingWorkspacePayload;
    }>('/api/billing/trial', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  initiateSubscriptionCheckout: (payload: {
    planKey: string;
    billingInterval: BillingInterval;
  }) =>
    apiRequest<{
      result: BillingCheckoutInitResult;
      workspace: BillingWorkspacePayload;
    }>('/api/billing/checkout', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setSubscriptionCancelSchedule: (cancelAtPeriodEnd: boolean) =>
    apiRequest<{
      subscription: OrganizationSubscriptionRecord;
      workspace: BillingWorkspacePayload;
    }>('/api/billing/cancel-schedule', {
      method: 'POST',
      body: JSON.stringify({ cancelAtPeriodEnd }),
    }),

  recordUsageSnapshot: () =>
    apiRequest<{
      snapshot: BillingUsageRecord;
      workspace: BillingWorkspacePayload;
    }>('/api/billing/usage/snapshot', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  // --------------------------------------------------------------------------
  // Organization Administration
  // --------------------------------------------------------------------------
  getOrgAdminWorkspace: () =>
    apiRequest<OrgAdminPayload>('/api/org-admin/workspace', { method: 'GET' }),

  createOrgDepartment: (payload: {
    name: string;
    code: string;
    description?: string | null;
    leadName?: string | null;
  }) =>
    apiRequest<{ department: OrgDepartmentRecord; workspace: OrgAdminPayload }>(
      '/api/org-admin/departments',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  createOrgTeam: (payload: {
    name: string;
    description?: string | null;
    departmentId?: string | null;
    workspaceId?: string | null;
  }) =>
    apiRequest<{ team: OrgTeamRecord; workspace: OrgAdminPayload }>('/api/org-admin/teams', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  upsertOrgIntegration: (payload: {
    integrationKey: string;
    displayName: string;
    category: OrgIntegrationRecord['category'];
    status: OrgIntegrationRecord['status'];
    endpointHost?: string | null;
    configSummary?: Record<string, unknown>;
  }) =>
    apiRequest<{ integration: OrgIntegrationRecord; workspace: OrgAdminPayload }>(
      '/api/org-admin/integrations',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  // --------------------------------------------------------------------------
  // Platform Super Administration (Strictly Server-Authorized)
  // --------------------------------------------------------------------------
  getPlatformAdminWorkspace: () =>
    apiRequest<PlatformAdminWorkspacePayload>('/api/platform-admin/workspace', {
      method: 'GET',
    }),

  platformUpsertPlan: (payload: {
    planKey: string;
    name: string;
    description: string;
    isActive: boolean;
    isPublic: boolean;
    monthlyPriceCents: number;
    annualPriceCents: number;
    trialDays: number;
    maxUsers: number;
    maxWorkspaces: number;
    aiTokensMonthlyLimit: number;
    aiRequestsMonthlyLimit: number;
    storageLimitMb: number;
    workflowRunsMonthlyLimit: number;
    moduleEntitlements: ModuleEntitlements;
    stripeMonthlyPriceId?: string | null;
    stripeAnnualPriceId?: string | null;
  }) =>
    apiRequest<{ plan: SubscriptionPlanRecord; workspace: PlatformAdminWorkspacePayload }>(
      '/api/platform-admin/plans',
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      },
    ),

  platformUpdateOrganizationControl: (
    orgId: string,
    payload: {
      orgStatus?: 'active' | 'suspended';
      planKey?: string;
      subscriptionStatus?: SubscriptionStatus;
      billingInterval?: BillingInterval;
      entitlementOverrides?: EntitlementOverrides;
      reason?: string;
    },
  ) =>
    apiRequest<{ ok: boolean; workspace: PlatformAdminWorkspacePayload }>(
      `/api/platform-admin/organizations/${encodeURIComponent(orgId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  platformCreateSupportNote: (payload: {
    organizationId: string;
    category: PlatformSupportNoteRecord['category'];
    note: string;
  }) =>
    apiRequest<{ note: PlatformSupportNoteRecord; workspace: PlatformAdminWorkspacePayload }>(
      '/api/platform-admin/support-notes',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
};
