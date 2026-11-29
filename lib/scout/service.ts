/**
 * Server-Only Slate Scout Service (Supabase + Authorized External Research Providers).
 *
 * Security & Integrity Invariants:
 * - All queries run through the authenticated user's RLS-scoped Supabase client.
 * - Never invents sources, URLs, or research findings.
 * - Syncs verified findings to Command Center (`research_discoveries`), emits notifications,
 *   and records per-organization usage in `module_usage_events`.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createWorkspaceNotification,
  isMigrationPendingError,
  loadModuleUsageSummary,
  recordModuleUsage,
} from '../bi/usage';
import type { Database } from '../supabase/types';
import {
  assertSafeExternalUrl,
  buildGroundedScoutReport,
  fetchAuthorizedFeedSource,
  inferFindingType,
  isGeminiSearchGroundingConfigured,
  runGeminiSearchGrounding,
  validateExternalUrlSyntax,
} from './providers';
import type {
  ScoutCitation,
  ScoutCompetitorMatrixRow,
  ScoutFindingRecord,
  ScoutFindingType,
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
} from './types';

function computeNextRunAt(cadence: ScoutScheduleCadence): string | null {
  if (cadence === 'manual') return null;
  const now = Date.now();
  const deltaMs =
    cadence === 'hourly'
      ? 60 * 60 * 1000
      : cadence === 'daily'
        ? 24 * 60 * 60 * 1000
        : 7 * 24 * 60 * 60 * 1000;
  return new Date(now + deltaMs).toISOString();
}

function mapMission(row: Record<string, unknown>): ScoutMissionRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    title: String(row.title),
    objective: String(row.objective),
    missionType: row.mission_type as ScoutMissionType,
    status: row.status as ScoutMissionStatus,
    scheduleCadence: row.schedule_cadence as ScoutScheduleCadence,
    nextRunAt: row.next_run_at ? String(row.next_run_at) : null,
    lastRunAt: row.last_run_at ? String(row.last_run_at) : null,
    competitorNames: Array.isArray(row.competitor_names_json)
      ? (row.competitor_names_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTopic(row: Record<string, unknown>): ScoutTopicRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    missionId: String(row.mission_id),
    name: String(row.name),
    keywords: Array.isArray(row.keywords_json)
      ? (row.keywords_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    category: row.category as ScoutTopicCategory,
    priority: row.priority as 'high' | 'medium' | 'low',
    isActive: Boolean(row.is_active),
    createdAt: String(row.created_at),
  };
}

function mapSource(row: Record<string, unknown>): ScoutSourceRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    name: String(row.name),
    sourceType: row.source_type as ScoutSourceType,
    endpointUrl: row.endpoint_url ? String(row.endpoint_url) : null,
    domain: String(row.domain),
    trustTier: row.trust_tier as 'primary' | 'authorized' | 'monitored',
    isEnabled: Boolean(row.is_enabled),
    lastFetchedAt: row.last_fetched_at ? String(row.last_fetched_at) : null,
    lastStatus: row.last_status as 'idle' | 'ok' | 'error' | 'unconfigured',
    lastError: row.last_error ? String(row.last_error) : null,
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

function mapFinding(row: Record<string, unknown>): ScoutFindingRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    missionId: row.mission_id ? String(row.mission_id) : null,
    topicId: row.topic_id ? String(row.topic_id) : null,
    sourceId: row.source_id ? String(row.source_id) : null,
    findingType: row.finding_type as ScoutFindingType,
    title: String(row.title),
    summary: String(row.summary),
    competitorName: row.competitor_name ? String(row.competitor_name) : null,
    sourceProvider: row.source_provider as ScoutSourceType,
    sourceTitle: String(row.source_title),
    sourceUrl: String(row.source_url),
    sourceDomain: String(row.source_domain),
    publishedAt: row.published_at ? String(row.published_at) : null,
    confidence: Number(row.confidence ?? 0.85),
    citations: Array.isArray(row.citations_json) ? (row.citations_json as ScoutCitation[]) : [],
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

function mapReport(row: Record<string, unknown>): ScoutReportRecord {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    workspaceId: String(row.workspace_id),
    missionId: row.mission_id ? String(row.mission_id) : null,
    title: String(row.title),
    executiveSummary: String(row.executive_summary),
    keyTakeaways: Array.isArray(row.key_takeaways_json)
      ? (row.key_takeaways_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    competitorMatrix: Array.isArray(row.competitor_matrix_json)
      ? (row.competitor_matrix_json as ScoutCompetitorMatrixRow[])
      : [],
    citations: Array.isArray(row.citations_json) ? (row.citations_json as ScoutCitation[]) : [],
    findingIds: Array.isArray(row.finding_ids_json)
      ? (row.finding_ids_json as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
    generatedByProvider: String(row.generated_by_provider ?? 'deterministic'),
    isDemo: Boolean(row.is_demo),
    createdAt: String(row.created_at),
  };
}

export async function loadScoutWorkspace(
  supabase: SupabaseClient<Database>,
  organizationId: string,
  workspaceId: string,
): Promise<ScoutWorkspacePayload> {
  const db = supabase as unknown as SupabaseClient;
  const [missionsRes, topicsRes, sourcesRes, findingsRes, reportsRes, usage] = await Promise.all([
    db
      .from('scout_missions')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('updated_at', { ascending: false })
      .limit(50),
    db
      .from('scout_topics')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('scout_sources')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(50),
    db
      .from('scout_findings')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(100),
    db
      .from('scout_reports')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: false })
      .limit(30),
    loadModuleUsageSummary(supabase, organizationId, 'scout'),
  ]);

  if (missionsRes.error && isMigrationPendingError(missionsRes.error)) {
    return {
      migrationPending: true,
      providerStatus: {
        geminiSearchGroundingConfigured: isGeminiSearchGroundingConfigured(),
        configuredFeedSourcesCount: 0,
        activeScheduledMissionsCount: 0,
      },
      missions: [],
      topics: [],
      sources: [],
      findings: [],
      reports: [],
      usage,
    };
  }

  const missions = ((missionsRes.data ?? []) as Record<string, unknown>[]).map(mapMission);
  const topics = ((topicsRes.data ?? []) as Record<string, unknown>[]).map(mapTopic);
  const sources = ((sourcesRes.data ?? []) as Record<string, unknown>[]).map(mapSource);
  const findings = ((findingsRes.data ?? []) as Record<string, unknown>[]).map(mapFinding);
  const reports = ((reportsRes.data ?? []) as Record<string, unknown>[]).map(mapReport);

  return {
    migrationPending: false,
    providerStatus: {
      geminiSearchGroundingConfigured: isGeminiSearchGroundingConfigured(),
      configuredFeedSourcesCount: sources.filter(
        (s) => s.isEnabled && (s.sourceType === 'rss_feed' || s.sourceType === 'json_api'),
      ).length,
      activeScheduledMissionsCount: missions.filter(
        (m) => m.status === 'active' && m.scheduleCadence !== 'manual',
      ).length,
    },
    missions,
    topics,
    sources,
    findings,
    reports,
    usage,
  };
}

export async function createScoutMission(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  title: string;
  objective: string;
  missionType: ScoutMissionType;
  scheduleCadence: ScoutScheduleCadence;
  competitorNames: string[];
}): Promise<ScoutMissionRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('scout_missions')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      title: params.title,
      objective: params.objective,
      mission_type: params.missionType,
      status: 'active',
      schedule_cadence: params.scheduleCadence,
      next_run_at: computeNextRunAt(params.scheduleCadence),
      competitor_names_json: params.competitorNames,
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to create research mission.');
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'scout',
    operation: 'create_mission',
  });

  return mapMission(data as Record<string, unknown>);
}

export async function updateScoutMissionSchedule(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  missionId: string;
  status?: ScoutMissionStatus;
  scheduleCadence?: ScoutScheduleCadence;
}): Promise<ScoutMissionRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const patch: Record<string, unknown> = {};
  if (params.status) patch.status = params.status;
  if (params.scheduleCadence) {
    patch.schedule_cadence = params.scheduleCadence;
    patch.next_run_at = computeNextRunAt(params.scheduleCadence);
  }

  const { data, error } = await db
    .from('scout_missions')
    .update(patch)
    .eq('organization_id', params.organizationId)
    .eq('id', params.missionId)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to update research mission.');
  }
  return mapMission(data as Record<string, unknown>);
}

export async function createScoutTopic(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  missionId: string;
  name: string;
  keywords: string[];
  category: ScoutTopicCategory;
  priority: 'high' | 'medium' | 'low';
}): Promise<ScoutTopicRecord> {
  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('scout_topics')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      mission_id: params.missionId,
      name: params.name,
      keywords_json: params.keywords,
      category: params.category,
      priority: params.priority,
      is_active: true,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to create research topic.');
  }
  return mapTopic(data as Record<string, unknown>);
}

export async function createScoutSource(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  name: string;
  sourceType: ScoutSourceType;
  endpointUrl: string | null;
  domain?: string;
  trustTier: 'primary' | 'authorized' | 'monitored';
}): Promise<ScoutSourceRecord> {
  let validatedUrl: string | null = null;
  let derivedDomain = (params.domain ?? '').trim().toLowerCase();

  if (params.sourceType === 'rss_feed' || params.sourceType === 'json_api') {
    if (!params.endpointUrl) {
      throw new Error('Authorized RSS/JSON sources require a valid public https:// endpoint URL.');
    }
    const safeUrl = await assertSafeExternalUrl(params.endpointUrl);
    validatedUrl = safeUrl.toString();
    derivedDomain = derivedDomain || safeUrl.hostname.replace(/^www\./, '');
  } else if (params.endpointUrl) {
    const safeUrl = validateExternalUrlSyntax(params.endpointUrl);
    validatedUrl = safeUrl.toString();
    derivedDomain = derivedDomain || safeUrl.hostname.replace(/^www\./, '');
  } else if (!derivedDomain) {
    derivedDomain = params.sourceType === 'gemini_search_grounding' ? 'google.com' : 'verified-internal';
  }

  const db = params.supabase as unknown as SupabaseClient;
  const { data, error } = await db
    .from('scout_sources')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      name: params.name,
      source_type: params.sourceType,
      endpoint_url: validatedUrl,
      domain: derivedDomain,
      trust_tier: params.trustTier,
      is_enabled: true,
      last_status: 'idle',
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Unable to save research source.');
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'scout',
    operation: 'register_source',
    provider: params.sourceType,
  });

  return mapSource(data as Record<string, unknown>);
}

export async function runScoutMission(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  missionId: string;
  sourceId?: string | null;
  useGeminiSearchGrounding?: boolean;
}): Promise<{
  findingsCreated: ScoutFindingRecord[];
  providerMessages: string[];
  tokensUsed: number;
}> {
  const startedAt = Date.now();
  const db = params.supabase as unknown as SupabaseClient;

  const { data: missionRow, error: mErr } = await db
    .from('scout_missions')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('id', params.missionId)
    .single();

  if (mErr || !missionRow) {
    throw new Error('Research mission not found in active organization.');
  }
  const mission = mapMission(missionRow as Record<string, unknown>);

  const [topicsRes, sourcesRes] = await Promise.all([
    db
      .from('scout_topics')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('mission_id', mission.id)
      .eq('is_active', true),
    db
      .from('scout_sources')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('workspace_id', params.workspaceId)
      .eq('is_enabled', true),
  ]);

  const topics = ((topicsRes.data ?? []) as Record<string, unknown>[]).map(mapTopic);
  const allSources = ((sourcesRes.data ?? []) as Record<string, unknown>[]).map(mapSource);
  const targetSources = params.sourceId
    ? allSources.filter((s) => s.id === params.sourceId)
    : allSources.filter((s) => s.sourceType === 'rss_feed' || s.sourceType === 'json_api');

  const keywords = topics.flatMap((t) => [t.name, ...t.keywords]);
  const providerMessages: string[] = [];
  const findingsCreated: ScoutFindingRecord[] = [];
  let totalTokens = 0;
  let totalCost = 0;

  // 1. Fetch authorized external RSS / JSON feed sources
  for (const source of targetSources) {
    if (!source.endpointUrl || (source.sourceType !== 'rss_feed' && source.sourceType !== 'json_api')) {
      continue;
    }
    const result = await fetchAuthorizedFeedSource({
      url: source.endpointUrl,
      sourceType: source.sourceType,
      keywords,
      maxItems: 5,
    });
    providerMessages.push(`${source.name}: ${result.message}`);

    await db
      .from('scout_sources')
      .update({
        last_fetched_at: new Date().toISOString(),
        last_status: result.status === 'ok' ? 'ok' : result.status === 'error' ? 'error' : 'idle',
        last_error: result.status === 'error' ? result.message : null,
      })
      .eq('organization_id', params.organizationId)
      .eq('id', source.id);

    for (const item of result.items) {
      const matchedCompetitor =
        mission.competitorNames.find((c) =>
          `${item.title} ${item.summary}`.toLowerCase().includes(c.toLowerCase()),
        ) ?? null;

      const { data: inserted } = await db
        .from('scout_findings')
        .insert({
          organization_id: params.organizationId,
          workspace_id: params.workspaceId,
          mission_id: mission.id,
          topic_id: topics[0]?.id ?? null,
          source_id: source.id,
          finding_type: inferFindingType(mission.missionType, `${item.title} ${item.summary}`),
          title: item.title,
          summary: item.summary,
          competitor_name: matchedCompetitor,
          source_provider: item.provider,
          source_title: source.name,
          source_url: item.url,
          source_domain: item.domain,
          published_at: item.publishedAt,
          confidence: item.confidence,
          citations_json: item.citations,
          is_demo: false,
        })
        .select('*')
        .single();

      if (inserted) {
        findingsCreated.push(mapFinding(inserted as Record<string, unknown>));
      }
    }
  }

  // 2. Optional authorized Gemini Google Search Grounding
  const shouldUseGrounding =
    params.useGeminiSearchGrounding !== false &&
    (params.useGeminiSearchGrounding === true || targetSources.length === 0);

  if (shouldUseGrounding) {
    const groundingResult = await runGeminiSearchGrounding({
      missionTitle: mission.title,
      objective: mission.objective,
      topics: topics.map((t) => t.name),
      competitors: mission.competitorNames,
      maxFindings: 4,
    });
    providerMessages.push(`Google Search Grounding: ${groundingResult.message}`);
    totalTokens += groundingResult.tokensUsed;
    totalCost += groundingResult.estimatedCostUsd;

    for (const item of groundingResult.items) {
      const matchedCompetitor =
        mission.competitorNames.find((c) =>
          `${item.title} ${item.summary}`.toLowerCase().includes(c.toLowerCase()),
        ) ?? null;

      const { data: inserted } = await db
        .from('scout_findings')
        .insert({
          organization_id: params.organizationId,
          workspace_id: params.workspaceId,
          mission_id: mission.id,
          topic_id: topics[0]?.id ?? null,
          source_id: null,
          finding_type: inferFindingType(mission.missionType, `${item.title} ${item.summary}`),
          title: item.title,
          summary: item.summary,
          competitor_name: matchedCompetitor,
          source_provider: 'gemini_search_grounding',
          source_title: item.title,
          source_url: item.url,
          source_domain: item.domain,
          published_at: item.publishedAt,
          confidence: item.confidence,
          citations_json: item.citations,
          is_demo: false,
        })
        .select('*')
        .single();

      if (inserted) {
        findingsCreated.push(mapFinding(inserted as Record<string, unknown>));
      }
    }
  }

  // Sync top verified findings into Command Center (`research_discoveries`)
  for (const finding of findingsCreated.slice(0, 4)) {
    await db.from('research_discoveries').insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      title: finding.title,
      category: finding.findingType.replace('_', ' '),
      source_domain: finding.sourceDomain,
      summary: finding.summary.slice(0, 600),
      confidence: finding.confidence,
      discovered_at: finding.createdAt,
      is_demo: false,
    });
  }

  await db
    .from('scout_missions')
    .update({
      last_run_at: new Date().toISOString(),
      next_run_at: computeNextRunAt(mission.scheduleCadence),
    })
    .eq('organization_id', params.organizationId)
    .eq('id', mission.id);

  if (findingsCreated.length > 0) {
    await createWorkspaceNotification({
      supabase: params.supabase,
      organizationId: params.organizationId,
      userId: params.userId,
      title: `Slate Scout: ${findingsCreated.length} verified finding(s) recorded`,
      body: `Mission "${mission.title}" captured ${findingsCreated.length} cited research finding(s).`,
      severity: 'info',
      linkPath: '/command-center/scout',
    });
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'scout',
    operation: 'run_mission',
    provider: totalTokens > 0 ? 'gemini_search_grounding' : 'authorized_feeds',
    units: Math.max(1, findingsCreated.length),
    tokensUsed: totalTokens,
    estimatedCostUsd: totalCost,
    durationMs: Date.now() - startedAt,
    status: findingsCreated.length > 0 ? 'completed' : 'skipped',
  });

  return {
    findingsCreated,
    providerMessages,
    tokensUsed: totalTokens,
  };
}

export async function generateScoutReport(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  title: string;
  missionId?: string | null;
}): Promise<ScoutReportRecord> {
  const db = params.supabase as unknown as SupabaseClient;

  let mission: ScoutMissionRecord | null = null;
  if (params.missionId) {
    const { data: mRow } = await db
      .from('scout_missions')
      .select('*')
      .eq('organization_id', params.organizationId)
      .eq('id', params.missionId)
      .maybeSingle();
    if (mRow) mission = mapMission(mRow as Record<string, unknown>);
  }

  let findingsQuery = db
    .from('scout_findings')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .order('created_at', { ascending: false })
    .limit(25);
  if (params.missionId) {
    findingsQuery = findingsQuery.eq('mission_id', params.missionId);
  }
  const { data: fRows } = await findingsQuery;
  const findings = ((fRows ?? []) as Record<string, unknown>[]).map(mapFinding);

  const built = buildGroundedScoutReport({
    title: params.title,
    mission,
    findings,
  });

  const { data: inserted, error } = await db
    .from('scout_reports')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      mission_id: params.missionId ?? null,
      title: params.title,
      executive_summary: built.executiveSummary,
      key_takeaways_json: built.keyTakeaways,
      competitor_matrix_json: built.competitorMatrix,
      citations_json: built.citations,
      finding_ids_json: built.findingIds,
      generated_by_provider: 'verified_citations',
      created_by: params.userId,
      is_demo: false,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    throw new Error(error?.message ?? 'Unable to generate research report.');
  }

  await recordModuleUsage({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    userId: params.userId,
    module: 'scout',
    operation: 'generate_report',
    units: findings.length,
  });

  return mapReport(inserted as Record<string, unknown>);
}
