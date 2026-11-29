/**
 * Domain types for Slate Scout — Authorized External Research & Competitive Intelligence.
 */

export type ScoutMissionType =
  | 'market_intelligence'
  | 'competitor_research'
  | 'regulatory_watch'
  | 'technology_radar';

export type ScoutMissionStatus = 'draft' | 'active' | 'paused' | 'completed' | 'archived';

export type ScoutScheduleCadence = 'manual' | 'hourly' | 'daily' | 'weekly';

export type ScoutTopicCategory =
  | 'market'
  | 'competitor'
  | 'regulatory'
  | 'pricing'
  | 'product'
  | 'supply_chain';

export type ScoutSourceType =
  | 'rss_feed'
  | 'json_api'
  | 'gemini_search_grounding'
  | 'manual_verified';

export type ScoutFindingType =
  | 'market_intelligence'
  | 'competitor_move'
  | 'regulatory_update'
  | 'pricing_shift'
  | 'product_launch';

export interface ScoutCitation {
  title: string;
  url: string;
  domain: string;
  provider: ScoutSourceType;
  publishedAt?: string | null;
  excerpt?: string;
}

export interface ScoutMissionRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  title: string;
  objective: string;
  missionType: ScoutMissionType;
  status: ScoutMissionStatus;
  scheduleCadence: ScoutScheduleCadence;
  nextRunAt: string | null;
  lastRunAt: string | null;
  competitorNames: string[];
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ScoutTopicRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  missionId: string;
  name: string;
  keywords: string[];
  category: ScoutTopicCategory;
  priority: 'high' | 'medium' | 'low';
  isActive: boolean;
  createdAt: string;
}

export interface ScoutSourceRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  sourceType: ScoutSourceType;
  endpointUrl: string | null;
  domain: string;
  trustTier: 'primary' | 'authorized' | 'monitored';
  isEnabled: boolean;
  lastFetchedAt: string | null;
  lastStatus: 'idle' | 'ok' | 'error' | 'unconfigured';
  lastError: string | null;
  isDemo: boolean;
  createdAt: string;
}

export interface ScoutFindingRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  missionId: string | null;
  topicId: string | null;
  sourceId: string | null;
  findingType: ScoutFindingType;
  title: string;
  summary: string;
  competitorName: string | null;
  sourceProvider: ScoutSourceType;
  sourceTitle: string;
  sourceUrl: string;
  sourceDomain: string;
  publishedAt: string | null;
  confidence: number;
  citations: ScoutCitation[];
  isDemo: boolean;
  createdAt: string;
}

export interface ScoutCompetitorMatrixRow {
  competitor: string;
  signalsCount: number;
  latestMove: string;
  primarySourceDomain: string;
}

export interface ScoutReportRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  missionId: string | null;
  title: string;
  executiveSummary: string;
  keyTakeaways: string[];
  competitorMatrix: ScoutCompetitorMatrixRow[];
  citations: ScoutCitation[];
  findingIds: string[];
  generatedByProvider: string;
  isDemo: boolean;
  createdAt: string;
}

export interface ScoutProviderStatus {
  geminiSearchGroundingConfigured: boolean;
  configuredFeedSourcesCount: number;
  activeScheduledMissionsCount: number;
}

export interface ModuleUsageSummary {
  module: 'scout' | 'signal' | 'pulse';
  requests30d: number;
  units30d: number;
  tokens30d: number;
  estimatedCostUsd30d: number;
}

export interface ScoutWorkspacePayload {
  migrationPending: boolean;
  providerStatus: ScoutProviderStatus;
  missions: ScoutMissionRecord[];
  topics: ScoutTopicRecord[];
  sources: ScoutSourceRecord[];
  findings: ScoutFindingRecord[];
  reports: ScoutReportRecord[];
  usage: ModuleUsageSummary;
}
