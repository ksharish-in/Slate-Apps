/**
 * Slate Scout Workspace — Research Missions, Topics, Authorized Source Management,
 * Verified Findings, Competitor Research, Scheduled Monitoring & Grounded Reports.
 *
 * Security & Integrity:
 * - Never invents sources or research findings.
 * - All external citation links are sanitized to http(s) and opened with rel="noopener noreferrer".
 * - Mutating controls require `scout.manage` (or `org.manage`).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Compass,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Tag,
} from 'lucide-react';
import type {
  ScoutFindingType,
  ScoutMissionRecord,
  ScoutMissionStatus,
  ScoutMissionType,
  ScoutScheduleCadence,
  ScoutSourceType,
  ScoutTopicCategory,
  ScoutWorkspacePayload,
} from '../../../lib/scout/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { DevDemoTag } from '../widgets/DashboardWidget';

type ScoutTab = 'missions' | 'findings' | 'sources' | 'reports';

function safeExternalHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function humanizeSnake(val: string): string {
  return val.replace(/_/g, ' ');
}

export function SlateScoutWorkspace({
  organizationName,
  workspaceName,
  permissions,
  onWorkspaceMutated,
}: {
  organizationName: string;
  workspaceName: string;
  permissions: ReadonlyArray<string>;
  onWorkspaceMutated?: () => Promise<void>;
}) {
  const canManage = permissions.includes('scout.manage') || permissions.includes('org.manage');

  const [tab, setTab] = useState<ScoutTab>('missions');
  const [data, setData] = useState<ScoutWorkspacePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [providerMessages, setProviderMessages] = useState<string[]>([]);

  // Mission creation state
  const [showNewMission, setShowNewMission] = useState(false);
  const [missionTitle, setMissionTitle] = useState('');
  const [missionObjective, setMissionObjective] = useState('');
  const [missionType, setMissionType] = useState<ScoutMissionType>('competitor_research');
  const [missionCadence, setMissionCadence] = useState<ScoutScheduleCadence>('daily');
  const [missionCompetitors, setMissionCompetitors] = useState('');
  const [submittingMission, setSubmittingMission] = useState(false);

  // Topic creation state
  const [topicMissionId, setTopicMissionId] = useState<string>('');
  const [topicName, setTopicName] = useState('');
  const [topicKeywords, setTopicKeywords] = useState('');
  const [topicCategory, setTopicCategory] = useState<ScoutTopicCategory>('competitor');
  const [topicPriority, setTopicPriority] = useState<'high' | 'medium' | 'low'>('high');
  const [submittingTopic, setSubmittingTopic] = useState(false);

  // Run mission state
  const [runningMissionId, setRunningMissionId] = useState<string | null>(null);
  const [updatingMissionId, setUpdatingMissionId] = useState<string | null>(null);

  // Findings filter state
  const [findingTypeFilter, setFindingTypeFilter] = useState<'all' | ScoutFindingType>('all');
  const [competitorFilter, setCompetitorFilter] = useState<string>('all');
  const [findingSearch, setFindingSearch] = useState('');

  // Source creation state
  const [sourceName, setSourceName] = useState('');
  const [sourceType, setSourceType] = useState<ScoutSourceType>('rss_feed');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceDomain, setSourceDomain] = useState('');
  const [sourceTier, setSourceTier] = useState<'primary' | 'authorized' | 'monitored'>('authorized');
  const [submittingSource, setSubmittingSource] = useState(false);

  // Report generation state
  const [reportTitle, setReportTitle] = useState('');
  const [reportMissionId, setReportMissionId] = useState<string>('');
  const [generatingReport, setGeneratingReport] = useState(false);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    setError(null);
    try {
      const payload = await slateApi.getScoutWorkspace();
      setData(payload);
      if (payload.missions.length > 0 && !topicMissionId) {
        setTopicMissionId(payload.missions[0].id);
      }
      if (payload.reports.length > 0 && !selectedReportId) {
        setSelectedReportId(payload.reports[0].id);
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate Scout workspace.');
    } finally {
      setLoading(false);
    }
  }, [selectedReportId, topicMissionId]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const competitorsList = useMemo(() => {
    if (!data) return [];
    const set = new Set<string>();
    for (const f of data.findings) {
      if (f.competitorName) set.add(f.competitorName);
    }
    for (const m of data.missions) {
      for (const c of m.competitorNames) set.add(c);
    }
    return Array.from(set).sort();
  }, [data]);

  const filteredFindings = useMemo(() => {
    if (!data) return [];
    const q = findingSearch.trim().toLowerCase();
    return data.findings.filter((f) => {
      if (findingTypeFilter !== 'all' && f.findingType !== findingTypeFilter) return false;
      if (competitorFilter !== 'all' && (f.competitorName ?? '') !== competitorFilter) return false;
      if (q) {
        const hay = `${f.title} ${f.summary} ${f.sourceDomain} ${f.competitorName ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, findingTypeFilter, competitorFilter, findingSearch]);

  const activeReport = useMemo(() => {
    if (!data || data.reports.length === 0) return null;
    return data.reports.find((r) => r.id === selectedReportId) ?? data.reports[0];
  }, [data, selectedReportId]);

  const handleCreateMission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setError(null);
    setSuccess(null);
    setSubmittingMission(true);
    try {
      const competitorNames = missionCompetitors
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const res = await slateApi.createScoutMission({
        title: missionTitle.trim(),
        objective: missionObjective.trim(),
        missionType,
        scheduleCadence: missionCadence,
        competitorNames,
      });
      setMissionTitle('');
      setMissionObjective('');
      setMissionCompetitors('');
      setShowNewMission(false);
      setTopicMissionId(res.mission.id);
      setSuccess(`Research mission "${res.mission.title}" created.`);
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create mission.');
    } finally {
      setSubmittingMission(false);
    }
  };

  const handleUpdateMission = async (
    mission: ScoutMissionRecord,
    patch: { status?: ScoutMissionStatus; scheduleCadence?: ScoutScheduleCadence },
  ) => {
    if (!canManage) return;
    setError(null);
    setUpdatingMissionId(mission.id);
    try {
      await slateApi.updateScoutMission(mission.id, patch);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to update mission schedule.');
    } finally {
      setUpdatingMissionId(null);
    }
  };

  const handleRunMission = async (mission: ScoutMissionRecord) => {
    if (!canManage) return;
    setError(null);
    setSuccess(null);
    setProviderMessages([]);
    setRunningMissionId(mission.id);
    try {
      const res = await slateApi.runScoutMission(mission.id, {
        useGeminiSearchGrounding: true,
      });
      setProviderMessages(res.providerMessages);
      if (res.findingsCreated.length > 0) {
        setSuccess(
          `Mission "${mission.title}" captured ${res.findingsCreated.length} verified finding(s) from authorized sources.`,
        );
      } else {
        setSuccess(
          `Mission "${mission.title}" executed without fabricating findings. Review provider messages below.`,
        );
      }
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to execute mission.');
    } finally {
      setRunningMissionId(null);
    }
  };

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || !topicMissionId) return;
    setError(null);
    setSuccess(null);
    setSubmittingTopic(true);
    try {
      const keywords = topicKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
      const res = await slateApi.createScoutTopic({
        missionId: topicMissionId,
        name: topicName.trim(),
        keywords,
        category: topicCategory,
        priority: topicPriority,
      });
      setTopicName('');
      setTopicKeywords('');
      setSuccess(`Monitoring topic "${res.topic.name}" added.`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create topic.');
    } finally {
      setSubmittingTopic(false);
    }
  };

  const handleCreateSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setError(null);
    setSuccess(null);
    setSubmittingSource(true);
    try {
      const res = await slateApi.createScoutSource({
        name: sourceName.trim(),
        sourceType,
        endpointUrl: sourceUrl.trim() ? sourceUrl.trim() : null,
        domain: sourceDomain.trim() || undefined,
        trustTier: sourceTier,
      });
      setSourceName('');
      setSourceUrl('');
      setSourceDomain('');
      setSuccess(`Authorized source "${res.source.name}" registered (${res.source.domain}).`);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to register source.');
    } finally {
      setSubmittingSource(false);
    }
  };

  const handleGenerateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    setError(null);
    setSuccess(null);
    setGeneratingReport(true);
    try {
      const res = await slateApi.generateScoutReport({
        title: reportTitle.trim(),
        missionId: reportMissionId || null,
      });
      setReportTitle('');
      setSelectedReportId(res.report.id);
      setSuccess(`Citation-backed research report "${res.report.title}" compiled.`);
      await loadWorkspace();
      await onWorkspaceMutated?.();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to compile research report.');
    } finally {
      setGeneratingReport(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2.5 py-12 text-sm text-zinc-500 dark:text-zinc-400">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>Loading Slate Scout research workspace...</span>
      </div>
    );
  }

  const hasDemo =
    data?.missions.some((m) => m.isDemo) || data?.findings.some((f) => f.isDemo) || false;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              Slate Scout
            </h1>
            {hasDemo && <DevDemoTag label="Includes review demo data" />}
          </div>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Authorized external market intelligence, competitor monitoring, and citation-backed reports for{' '}
            <span className="font-medium text-zinc-900 dark:text-zinc-200">{organizationName}</span> ·{' '}
            {workspaceName}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setTab('missions');
                setShowNewMission((prev) => !prev);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-3.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New research mission</span>
            </button>
          )}
        </div>
      </div>

      {data?.migrationPending && (
        <FeedbackBanner
          variant="info"
          message="Slate Scout database tables are not yet applied in Supabase. Apply migration 20261129001200_slate_scout_signal_pulse_tables.sql to persist missions, sources, findings, and reports."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {success && <FeedbackBanner variant="success" message={success} />}

      {providerMessages.length > 0 && (
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
          <p className="font-semibold text-zinc-900 dark:text-zinc-100">Provider execution log</p>
          <ul className="mt-1.5 space-y-1">
            {providerMessages.map((msg, idx) => (
              <li key={idx} className="leading-relaxed">
                · {msg}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* KPI & Provider Status Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Active missions
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.missions.filter((m) => m.status === 'active').length ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
            {data?.providerStatus.activeScheduledMissionsCount ?? 0} scheduled monitors
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Verified findings
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.findings.length ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
            {competitorsList.length} tracked competitor(s)
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Authorized providers
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.sources.filter((s) => s.isEnabled).length ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Search Grounding:{' '}
            <span
              className={
                data?.providerStatus.geminiSearchGroundingConfigured
                  ? 'font-medium text-[#4B6E10] dark:text-[#86BC25]'
                  : 'text-zinc-600 dark:text-zinc-400'
              }
            >
              {data?.providerStatus.geminiSearchGroundingConfigured ? 'Configured' : 'API key unset'}
            </span>
          </p>
        </div>

        <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            30d module usage
          </p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
            {data?.usage.requests30d ?? 0}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
            {(data?.usage.tokens30d ?? 0).toLocaleString()} tokens · {data?.reports.length ?? 0} report(s)
          </p>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="inline-flex flex-wrap rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {(
            [
              { id: 'missions', label: `Missions (${data?.missions.length ?? 0})` },
              { id: 'findings', label: `Findings (${data?.findings.length ?? 0})` },
              { id: 'sources', label: `Authorized Sources (${data?.sources.length ?? 0})` },
              { id: 'reports', label: `Reports (${data?.reports.length ?? 0})` },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                tab === item.id
                  ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <p className="flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
          <ShieldCheck className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
          <span>Strict source verification · Zero fabricated findings</span>
        </p>
      </div>

      {/* TAB 1: MISSIONS & MONITORING */}
      {tab === 'missions' && (
        <div className="space-y-6">
          {showNewMission && canManage && (
            <form
              onSubmit={handleCreateMission}
              className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Create research mission
                </h2>
                <button
                  type="button"
                  onClick={() => setShowNewMission(false)}
                  className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="scout-mission-title" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Mission title
                  </label>
                  <input
                    id="scout-mission-title"
                    type="text"
                    required
                    value={missionTitle}
                    onChange={(e) => setMissionTitle(e.target.value)}
                    placeholder="Q4 Enterprise Pricing & Compliance Watch"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label htmlFor="scout-mission-type" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Mission type
                    </label>
                    <select
                      id="scout-mission-type"
                      value={missionType}
                      onChange={(e) => setMissionType(e.target.value as ScoutMissionType)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="competitor_research">Competitor research</option>
                      <option value="market_intelligence">Market intelligence</option>
                      <option value="regulatory_watch">Regulatory watch</option>
                      <option value="technology_radar">Technology radar</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="scout-mission-cadence" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Schedule cadence
                    </label>
                    <select
                      id="scout-mission-cadence"
                      value={missionCadence}
                      onChange={(e) => setMissionCadence(e.target.value as ScoutScheduleCadence)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="manual">Manual only</option>
                      <option value="hourly">Hourly</option>
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="scout-mission-objective" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Research objective
                </label>
                <textarea
                  id="scout-mission-objective"
                  required
                  rows={2}
                  value={missionObjective}
                  onChange={(e) => setMissionObjective(e.target.value)}
                  placeholder="Track tier pricing adjustments, enterprise security attestations, and public filings across key competitors."
                  className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="scout-mission-competitors" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Tracked competitors (comma-separated, optional)
                </label>
                <input
                  id="scout-mission-competitors"
                  type="text"
                  value={missionCompetitors}
                  onChange={(e) => setMissionCompetitors(e.target.value)}
                  placeholder="Northwind Cloud, Contoso Data, Fabrikam AI"
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={submittingMission}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                >
                  {submittingMission && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  <span>Save mission</span>
                </button>
              </div>
            </form>
          )}

          {/* Missions list */}
          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Research missions &amp; scheduled monitoring
              </h2>
              <span className="font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {data?.missions.length ?? 0} total
              </span>
            </div>

            {!data || data.missions.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <Compass className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  No research missions configured yet
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Create a market intelligence or competitor research mission to monitor authorized feeds and search providers.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {data.missions.map((mission) => {
                  const missionTopics = data.topics.filter((t) => t.missionId === mission.id);
                  const missionFindingsCount = data.findings.filter((f) => f.missionId === mission.id).length;
                  const isRunning = runningMissionId === mission.id;
                  const isUpdating = updatingMissionId === mission.id;

                  return (
                    <li key={mission.id} className="px-5 py-4 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                              {mission.title}
                            </h3>
                            {mission.isDemo && <DevDemoTag label="Demo" />}
                          </div>
                          <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                            {mission.objective}
                          </p>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            <span className="font-mono uppercase">{humanizeSnake(mission.missionType)}</span> ·{' '}
                            <span
                              className={
                                mission.status === 'active'
                                  ? 'font-medium text-[#4B6E10] dark:text-[#86BC25]'
                                  : 'text-zinc-600 dark:text-zinc-400'
                              }
                            >
                              {mission.status}
                            </span>{' '}
                            · <span className="tabular-nums">{missionFindingsCount} findings</span>
                            {mission.competitorNames.length > 0
                              ? ` · Competitors: ${mission.competitorNames.join(', ')}`
                              : ''}
                          </p>
                          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              Cadence: {mission.scheduleCadence}
                            </span>
                            <span>Last run: {formatDateTime(mission.lastRunAt)}</span>
                            <span>Next run: {formatDateTime(mission.nextRunAt)}</span>
                          </p>
                        </div>

                        {canManage && (
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <select
                              aria-label={`Schedule cadence for ${mission.title}`}
                              disabled={isUpdating}
                              value={mission.scheduleCadence}
                              onChange={(e) =>
                                void handleUpdateMission(mission, {
                                  scheduleCadence: e.target.value as ScoutScheduleCadence,
                                })
                              }
                              className="h-8 rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                            >
                              <option value="manual">Manual</option>
                              <option value="hourly">Hourly</option>
                              <option value="daily">Daily</option>
                              <option value="weekly">Weekly</option>
                            </select>
                            <button
                              type="button"
                              disabled={isUpdating}
                              onClick={() =>
                                void handleUpdateMission(mission, {
                                  status: mission.status === 'active' ? 'paused' : 'active',
                                })
                              }
                              className="inline-flex h-8 items-center rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              {mission.status === 'active' ? 'Pause' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              disabled={isRunning}
                              onClick={() => void handleRunMission(mission)}
                              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                            >
                              {isRunning ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>Run now</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {missionTopics.length > 0 && (
                        <div className="border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
                          <p className="text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                            Tracked topics ({missionTopics.length})
                          </p>
                          <ul className="mt-1.5 space-y-1">
                            {missionTopics.map((topic) => (
                              <li
                                key={topic.id}
                                className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300"
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <Tag className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                                  <span className="font-medium">{topic.name}</span>
                                  {topic.keywords.length > 0 && (
                                    <span className="text-zinc-500 dark:text-zinc-400">
                                      — {topic.keywords.join(', ')}
                                    </span>
                                  )}
                                </span>
                                <span className="font-mono text-[11px] uppercase text-zinc-500 dark:text-zinc-400">
                                  {topic.category} · {topic.priority}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Add Topic to Mission */}
          {canManage && data && data.missions.length > 0 && (
            <form
              onSubmit={handleCreateTopic}
              className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Add research topic to mission
              </h2>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
                <div className="space-y-1">
                  <label htmlFor="scout-topic-mission" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Mission
                  </label>
                  <select
                    id="scout-topic-mission"
                    value={topicMissionId}
                    onChange={(e) => setTopicMissionId(e.target.value)}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    {data.missions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label htmlFor="scout-topic-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Topic name
                  </label>
                  <input
                    id="scout-topic-name"
                    type="text"
                    required
                    value={topicName}
                    onChange={(e) => setTopicName(e.target.value)}
                    placeholder="Enterprise seat pricing"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="scout-topic-keywords" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Keywords
                  </label>
                  <input
                    id="scout-topic-keywords"
                    type="text"
                    value={topicKeywords}
                    onChange={(e) => setTopicKeywords(e.target.value)}
                    placeholder="pricing, enterprise, SLA"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label htmlFor="scout-topic-cat" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Category
                    </label>
                    <select
                      id="scout-topic-cat"
                      value={topicCategory}
                      onChange={(e) => setTopicCategory(e.target.value as ScoutTopicCategory)}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="competitor">Competitor</option>
                      <option value="market">Market</option>
                      <option value="pricing">Pricing</option>
                      <option value="regulatory">Regulatory</option>
                      <option value="product">Product</option>
                      <option value="supply_chain">Supply chain</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="scout-topic-prio" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      Priority
                    </label>
                    <select
                      id="scout-topic-prio"
                      value={topicPriority}
                      onChange={(e) => setTopicPriority(e.target.value as 'high' | 'medium' | 'low')}
                      className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="high">High</option>
                      <option value="medium">Medium</option>
                      <option value="low">Low</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={submittingTopic}
                    className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-zinc-300 bg-zinc-900 px-3 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                  >
                    {submittingTopic ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Add topic</span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 2: VERIFIED FINDINGS */}
      {tab === 'findings' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              <input
                type="text"
                value={findingSearch}
                onChange={(e) => setFindingSearch(e.target.value)}
                placeholder="Filter verified findings by title, summary, or domain..."
                className="h-8 w-full rounded-md border border-zinc-300 bg-white pl-8 pr-3 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <select
              aria-label="Filter findings by type"
              value={findingTypeFilter}
              onChange={(e) => setFindingTypeFilter(e.target.value as 'all' | ScoutFindingType)}
              className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="all">All finding types</option>
              <option value="market_intelligence">Market intelligence</option>
              <option value="competitor_move">Competitor move</option>
              <option value="pricing_shift">Pricing shift</option>
              <option value="regulatory_update">Regulatory update</option>
              <option value="product_launch">Product launch</option>
            </select>

            <select
              aria-label="Filter findings by competitor"
              value={competitorFilter}
              onChange={(e) => setCompetitorFilter(e.target.value)}
              className="h-8 rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="all">All competitors</option>
              {competitorsList.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            {filteredFindings.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  No verified findings match the current filter
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Run a research mission with an authorized RSS/JSON source or Gemini Search Grounding to capture real external citations.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {filteredFindings.map((finding) => {
                  const safeUrl = safeExternalHref(finding.sourceUrl);
                  return (
                    <li key={finding.id} className="px-5 py-4 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                              {finding.title}
                            </h3>
                            {finding.isDemo && <DevDemoTag label="Demo" />}
                          </div>
                          <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                            {finding.summary}
                          </p>
                        </div>
                        <span className="font-mono text-xs text-zinc-500 tabular-nums shrink-0 dark:text-zinc-400">
                          {Math.round(finding.confidence * 100)}% conf
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="font-mono uppercase">{humanizeSnake(finding.findingType)}</span>
                          <span>·</span>
                          <span>Provider: {humanizeSnake(finding.sourceProvider)}</span>
                          {finding.competitorName && (
                            <>
                              <span>·</span>
                              <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                {finding.competitorName}
                              </span>
                            </>
                          )}
                          <span>·</span>
                          <span className="tabular-nums">{formatDateTime(finding.publishedAt ?? finding.createdAt)}</span>
                        </div>

                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-[#4B6E10] hover:underline dark:text-[#86BC25]"
                          >
                            <span>{finding.sourceDomain}</span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: AUTHORIZED SOURCES */}
      {tab === 'sources' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Authorized research providers &amp; feeds
              </h2>
              <span className="font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {data?.sources.length ?? 0} configured
              </span>
            </div>

            {!data || data.sources.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <Globe className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
                <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  No external sources registered
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Register public HTTPS RSS/Atom feeds, JSON endpoints, or enable Google Search Grounding.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {data.sources.map((src) => {
                  const safeUrl = src.endpointUrl ? safeExternalHref(src.endpointUrl) : null;
                  return (
                    <li key={src.id} className="px-5 py-4 space-y-1.5">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                              {src.name}
                            </p>
                            {src.isDemo && <DevDemoTag label="Demo" />}
                          </div>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            <span className="font-mono uppercase">{humanizeSnake(src.sourceType)}</span> ·{' '}
                            {src.domain} · {src.trustTier} trust tier
                          </p>
                        </div>
                        <span
                          className={`font-mono text-xs uppercase ${
                            src.lastStatus === 'ok'
                              ? 'text-[#4B6E10] dark:text-[#86BC25]'
                              : src.lastStatus === 'error'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-zinc-500 dark:text-zinc-400'
                          }`}
                        >
                          {src.lastStatus}
                        </span>
                      </div>
                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 break-all font-mono text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                        >
                          <span>{safeUrl}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                        </a>
                      )}
                      {src.lastError && (
                        <p className="text-xs text-red-700 dark:text-red-400">
                          Last error: {src.lastError}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {canManage && (
            <form
              onSubmit={handleCreateSource}
              className="rounded-lg border border-zinc-200 bg-white p-5 space-y-4 h-fit dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div>
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Register authorized source
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Private network and localhost URLs are blocked automatically by server-side SSRF validation.
                </p>
              </div>

              <div className="space-y-1">
                <label htmlFor="scout-src-name" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Source name
                </label>
                <input
                  id="scout-src-name"
                  type="text"
                  required
                  value={sourceName}
                  onChange={(e) => setSourceName(e.target.value)}
                  placeholder="SEC EDGAR Filings Feed"
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="scout-src-type" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Provider type
                </label>
                <select
                  id="scout-src-type"
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value as ScoutSourceType)}
                  className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="rss_feed">Public RSS / Atom feed</option>
                  <option value="json_api">Public JSON API</option>
                  <option value="gemini_search_grounding">Gemini Google Search Grounding</option>
                  <option value="manual_verified">Manually verified reference</option>
                </select>
              </div>

              {(sourceType === 'rss_feed' || sourceType === 'json_api' || sourceType === 'manual_verified') && (
                <div className="space-y-1">
                  <label htmlFor="scout-src-url" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Public HTTPS endpoint URL
                  </label>
                  <input
                    id="scout-src-url"
                    type="url"
                    required={sourceType === 'rss_feed' || sourceType === 'json_api'}
                    value={sourceUrl}
                    onChange={(e) => setSourceUrl(e.target.value)}
                    placeholder="https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&output=atom"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="scout-src-domain" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Domain (optional)
                  </label>
                  <input
                    id="scout-src-domain"
                    type="text"
                    value={sourceDomain}
                    onChange={(e) => setSourceDomain(e.target.value)}
                    placeholder="sec.gov"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="scout-src-tier" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Trust tier
                  </label>
                  <select
                    id="scout-src-tier"
                    value={sourceTier}
                    onChange={(e) => setSourceTier(e.target.value as 'primary' | 'authorized' | 'monitored')}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    <option value="primary">Primary</option>
                    <option value="authorized">Authorized</option>
                    <option value="monitored">Monitored</option>
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={submittingSource}
                className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
              >
                {submittingSource && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>Save authorized source</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* TAB 4: RESEARCH REPORTS */}
      {tab === 'reports' && (
        <div className="space-y-6">
          {canManage && (
            <form
              onSubmit={handleGenerateReport}
              className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[220px] flex-1 space-y-1">
                  <label htmlFor="scout-report-title" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Compile citation-backed research report
                  </label>
                  <input
                    id="scout-report-title"
                    type="text"
                    required
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    placeholder="Monthly Competitive & Market Intelligence Brief"
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div className="w-56 space-y-1">
                  <label htmlFor="scout-report-mission" className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Scope
                  </label>
                  <select
                    id="scout-report-mission"
                    value={reportMissionId}
                    onChange={(e) => setReportMissionId(e.target.value)}
                    className="h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  >
                    <option value="">All workspace verified findings</option>
                    {data?.missions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={generatingReport}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
                >
                  {generatingReport ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Compile report</span>
                </button>
              </div>
            </form>
          )}

          {!data || data.reports.length === 0 ? (
            <div className="rounded-lg border border-zinc-200 bg-white px-5 py-10 text-center dark:border-zinc-800 dark:bg-[#13161B]">
              <FileText className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
              <p className="mt-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                No research reports compiled yet
              </p>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Compile a report above from verified workspace findings to generate a competitor matrix and citation index.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Saved reports ({data.reports.length})
                  </h2>
                </div>
                <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {data.reports.map((rep) => {
                    const selected = activeReport?.id === rep.id;
                    return (
                      <li key={rep.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedReportId(rep.id)}
                          className={`w-full px-4 py-3 text-left transition-colors ${
                            selected
                              ? 'bg-zinc-100 dark:bg-zinc-800/70'
                              : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                          }`}
                        >
                          <p className="text-sm font-medium text-zinc-950 dark:text-zinc-100">
                            {rep.title}
                          </p>
                          <p className="mt-0.5 font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                            {rep.citations.length} citations · {formatDateTime(rep.createdAt)}
                          </p>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>

              {activeReport && (
                <div className="lg:col-span-2 rounded-lg border border-zinc-200 bg-white p-6 space-y-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="border-b border-zinc-200 pb-4 dark:border-zinc-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                        {activeReport.title}
                      </h3>
                      {activeReport.isDemo && <DevDemoTag label="Demo" />}
                    </div>
                    <p className="mt-1 font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                      Compiled {formatDateTime(activeReport.createdAt)} · Provider: {activeReport.generatedByProvider} ·{' '}
                      {activeReport.findingIds.length} verified finding(s)
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                      Executive summary
                    </h4>
                    <p className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {activeReport.executiveSummary}
                    </p>
                  </div>

                  {activeReport.keyTakeaways.length > 0 && (
                    <div className="space-y-1.5">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Key takeaways
                      </h4>
                      <ul className="space-y-1.5 text-sm text-zinc-700 dark:text-zinc-300">
                        {activeReport.keyTakeaways.map((item, idx) => (
                          <li key={idx} className="leading-relaxed">
                            · {item}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {activeReport.competitorMatrix.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                        Competitor intelligence matrix
                      </h4>
                      <div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                            <tr>
                              <th className="px-3 py-2 font-medium">Competitor</th>
                              <th className="px-3 py-2 font-medium text-right">Signals</th>
                              <th className="px-3 py-2 font-medium">Latest verified move</th>
                              <th className="px-3 py-2 font-medium">Primary domain</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {activeReport.competitorMatrix.map((row) => (
                              <tr key={row.competitor}>
                                <td className="px-3 py-2 font-medium text-zinc-900 dark:text-zinc-100">
                                  {row.competitor}
                                </td>
                                <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                                  {row.signalsCount}
                                </td>
                                <td className="px-3 py-2 text-zinc-600 dark:text-zinc-400">
                                  {row.latestMove}
                                </td>
                                <td className="px-3 py-2 font-mono text-zinc-500 dark:text-zinc-400">
                                  {row.primarySourceDomain}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                      Verified source citations ({activeReport.citations.length})
                    </h4>
                    <ul className="divide-y divide-zinc-200 rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                      {activeReport.citations.map((cit, idx) => {
                        const safeUrl = safeExternalHref(cit.url);
                        return (
                          <li key={`${cit.url}-${idx}`} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                            <div className="min-w-0">
                              <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                                [{idx + 1}] {cit.title}
                              </p>
                              <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                                {cit.domain} · {humanizeSnake(cit.provider)}
                              </p>
                            </div>
                            {safeUrl && (
                              <a
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-[#4B6E10] hover:underline shrink-0 dark:text-[#86BC25]"
                              >
                                <span>Open source</span>
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
