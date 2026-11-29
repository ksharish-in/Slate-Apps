/**
 * Shared Server-Only Module Usage Tracking & Notification Helpers for Slate Scout, Signal, and Pulse.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ModuleUsageSummary } from '../scout/types';
import type { Database } from '../supabase/types';

export function isMigrationPendingError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  const msg = String((err as { message?: string } | null)?.message ?? '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === '42883' ||
    /relation .* does not exist|could not find the table|could not find the function/i.test(msg)
  );
}

export async function recordModuleUsage(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  module: 'scout' | 'signal' | 'pulse';
  operation: string;
  provider?: string;
  units?: number;
  tokensUsed?: number;
  estimatedCostUsd?: number;
  durationMs?: number;
  status?: 'completed' | 'failed' | 'skipped';
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    const db = params.supabase as unknown as SupabaseClient;
    await db.from('module_usage_events').insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      user_id: params.userId,
      module: params.module,
      operation: params.operation,
      provider: params.provider ?? 'internal',
      units: params.units ?? 1,
      tokens_used: params.tokensUsed ?? 0,
      estimated_cost_usd: params.estimatedCostUsd ?? 0,
      duration_ms: params.durationMs ?? 0,
      status: params.status ?? 'completed',
      metadata_json: params.metadata ?? {},
    });
  } catch {
    // Non-fatal usage logging when migration is pending
  }
}

export async function loadModuleUsageSummary(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  module: 'scout' | 'signal' | 'pulse',
): Promise<ModuleUsageSummary> {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  try {
    const db = supabase as unknown as SupabaseClient;
    const { data, error } = await db
      .from('module_usage_events')
      .select('units, tokens_used, estimated_cost_usd')
      .eq('organization_id', organizationId)
      .eq('module', module)
      .gte('created_at', since)
      .limit(1000);

    if (error || !Array.isArray(data)) {
      return { module, requests30d: 0, units30d: 0, tokens30d: 0, estimatedCostUsd30d: 0 };
    }

    let units30d = 0;
    let tokens30d = 0;
    let estimatedCostUsd30d = 0;
    for (const row of data as Array<{
      units?: number;
      tokens_used?: number;
      estimated_cost_usd?: number;
    }>) {
      units30d += Number(row.units ?? 0);
      tokens30d += Number(row.tokens_used ?? 0);
      estimatedCostUsd30d += Number(row.estimated_cost_usd ?? 0);
    }

    return {
      module,
      requests30d: data.length,
      units30d,
      tokens30d,
      estimatedCostUsd30d: Number(estimatedCostUsd30d.toFixed(6)),
    };
  } catch {
    return { module, requests30d: 0, units30d: 0, tokens30d: 0, estimatedCostUsd30d: 0 };
  }
}

export async function createWorkspaceNotification(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  userId: string;
  title: string;
  body: string;
  severity: 'info' | 'warning' | 'critical';
  linkPath: string;
}): Promise<void> {
  try {
    const db = params.supabase as unknown as SupabaseClient;
    await db.from('user_notifications').insert({
      organization_id: params.organizationId,
      user_id: params.userId,
      title: params.title.slice(0, 180),
      body: params.body.slice(0, 500),
      severity: params.severity,
      link_path: params.linkPath,
      is_demo: false,
    });
  } catch {
    // Non-fatal notification insert
  }
}
