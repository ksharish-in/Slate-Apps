/**
 * Server-Only Authorized External Research Providers for Slate Scout.
 *
 * Security & Integrity Invariants:
 * - Strictly SSRF-protected URL validation (`assertSafeExternalUrl`): blocks loopback,
 *   private RFC1918 ranges, cloud metadata (169.254.169.254), link-local, ULA IPv6,
 *   non-HTTP(S) schemes, and DNS resolution to private IPs.
 * - Uses `@google/genai` (`gemini-4-hydrogen` with `{ googleSearch: {} }`) on the server
 *   only when `GEMINI_API_KEY` is configured, extracting verified `groundingChunks[].web`.
 * - NEVER invents sources, URLs, or research findings.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI } from '@google/genai';
import type {
  ScoutCitation,
  ScoutCompetitorMatrixRow,
  ScoutFindingRecord,
  ScoutFindingType,
  ScoutMissionRecord,
  ScoutSourceType,
} from './types';

export interface ExternalResearchItem {
  title: string;
  summary: string;
  url: string;
  domain: string;
  publishedAt: string | null;
  provider: ScoutSourceType;
  confidence: number;
  citations: ScoutCitation[];
}

export interface ExternalProviderExecutionResult {
  provider: ScoutSourceType;
  status: 'ok' | 'unconfigured' | 'no_verified_sources' | 'error';
  items: ExternalResearchItem[];
  message: string;
  tokensUsed: number;
  estimatedCostUsd: number;
}

const MAX_FEED_BYTES = 1024 * 1024; // 1 MB
const FETCH_TIMEOUT_MS = 8000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('::ffff:')) {
    return isPrivateIpv4(normalized.slice(7));
  }
  if (
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb') ||
    normalized.startsWith('ff')
  ) {
    return true;
  }
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const ipType = net.isIP(ip);
  if (ipType === 4) return isPrivateIpv4(ip);
  if (ipType === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * Synchronous lexical URL validation (safe for both sync unit tests and pre-DNS checks).
 */
export function validateExternalUrlSyntax(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Source URL must be a valid absolute http(s) URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// source URLs are permitted.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('Credentials embedded in source URLs are not permitted.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Private, loopback, or internal hostnames are blocked for security.');
  }

  if (net.isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    throw new Error('Private, loopback, or link-local IP addresses are blocked for security.');
  }

  return parsed;
}

/**
 * Full SSRF guard including DNS resolution check against private/loopback/metadata IPs.
 */
export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  const parsed = validateExternalUrlSyntax(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (net.isIP(host) === 0) {
    const records = await dns.lookup(host, { all: true });
    if (!records || records.length === 0) {
      throw new Error(`Unable to resolve source host "${host}".`);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error(`Source host "${host}" resolves to a blocked private/internal IP address.`);
      }
    }
  }

  return parsed;
}

function stripXmlTags(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function extractXmlTag(block: string, tagName: string): string | null {
  const match = block.match(new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i'));
  return match?.[1] ? stripXmlTags(match[1]) : null;
}

export function parseRssOrAtomFeed(
  xmlText: string,
  fallbackDomain: string,
  maxItems = 8,
): ExternalResearchItem[] {
  const items: ExternalResearchItem[] = [];
  const blocks = [
    ...Array.from(xmlText.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)).map((m) => m[1] ?? ''),
    ...Array.from(xmlText.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)).map((m) => m[1] ?? ''),
  ];

  for (const block of blocks.slice(0, maxItems)) {
    const title = extractXmlTag(block, 'title');
    let link = extractXmlTag(block, 'link');
    if (!link) {
      const hrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/i);
      link = hrefMatch?.[1]?.trim() ?? null;
    }
    const summary =
      extractXmlTag(block, 'description') ??
      extractXmlTag(block, 'summary') ??
      extractXmlTag(block, 'content') ??
      '';
    const pubDate =
      extractXmlTag(block, 'pubDate') ??
      extractXmlTag(block, 'published') ??
      extractXmlTag(block, 'updated') ??
      null;

    if (!title || !link) continue;

    let validatedLink: URL;
    try {
      validatedLink = validateExternalUrlSyntax(link);
    } catch {
      continue;
    }

    const domain = validatedLink.hostname.replace(/^www\./, '') || fallbackDomain;
    items.push({
      title: title.slice(0, 220),
      summary: (summary || title).slice(0, 1200),
      url: validatedLink.toString(),
      domain,
      publishedAt: pubDate && !Number.isNaN(Date.parse(pubDate)) ? new Date(pubDate).toISOString() : null,
      provider: 'rss_feed',
      confidence: 0.92,
      citations: [
        {
          title: title.slice(0, 200),
          url: validatedLink.toString(),
          domain,
          provider: 'rss_feed',
          publishedAt: pubDate && !Number.isNaN(Date.parse(pubDate)) ? new Date(pubDate).toISOString() : null,
        },
      ],
    });
  }

  return items;
}

export function parseJsonFeedPayload(
  payload: unknown,
  fallbackDomain: string,
  maxItems = 8,
): ExternalResearchItem[] {
  const rawList = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object'
      ? ((payload as Record<string, unknown>).items ??
          (payload as Record<string, unknown>).articles ??
          (payload as Record<string, unknown>).entries ??
          (payload as Record<string, unknown>).results ??
          [])
      : [];

  if (!Array.isArray(rawList)) return [];

  const items: ExternalResearchItem[] = [];
  for (const entry of rawList.slice(0, maxItems)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const rawLink =
      (typeof obj.url === 'string' && obj.url) ||
      (typeof obj.link === 'string' && obj.link) ||
      '';
    const summary =
      (typeof obj.summary === 'string' && obj.summary.trim()) ||
      (typeof obj.description === 'string' && obj.description.trim()) ||
      (typeof obj.content_text === 'string' && obj.content_text.trim()) ||
      '';
    const rawDate =
      (typeof obj.published_at === 'string' && obj.published_at) ||
      (typeof obj.date_published === 'string' && obj.date_published) ||
      (typeof obj.publishedAt === 'string' && obj.publishedAt) ||
      null;

    if (!title || !rawLink) continue;

    let validatedLink: URL;
    try {
      validatedLink = validateExternalUrlSyntax(rawLink);
    } catch {
      continue;
    }

    const domain = validatedLink.hostname.replace(/^www\./, '') || fallbackDomain;
    items.push({
      title: title.slice(0, 220),
      summary: (summary || title).slice(0, 1200),
      url: validatedLink.toString(),
      domain,
      publishedAt: rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : null,
      provider: 'json_api',
      confidence: 0.9,
      citations: [
        {
          title: title.slice(0, 200),
          url: validatedLink.toString(),
          domain,
          provider: 'json_api',
          publishedAt: rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate).toISOString() : null,
        },
      ],
    });
  }

  return items;
}

/**
 * Fetches an authorized external RSS/Atom/JSON feed with SSRF checks, timeout, and size cap.
 */
export async function fetchAuthorizedFeedSource(params: {
  url: string;
  sourceType: 'rss_feed' | 'json_api';
  keywords?: string[];
  maxItems?: number;
}): Promise<ExternalProviderExecutionResult> {
  try {
    const safeUrl = await assertSafeExternalUrl(params.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const response = await fetch(safeUrl.toString(), {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Accept:
            params.sourceType === 'json_api'
              ? 'application/json'
              : 'application/rss+xml, application/atom+xml, application/xml, text/xml',
          'User-Agent': 'SlateScout/1.0 (Authorized-Feed-Monitor)',
        },
      });

      if (!response.ok) {
        return {
          provider: params.sourceType,
          status: 'error',
          items: [],
          message: `Authorized source returned HTTP ${response.status}.`,
          tokensUsed: 0,
          estimatedCostUsd: 0,
        };
      }

      const rawText = await response.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_FEED_BYTES) {
        return {
          provider: params.sourceType,
          status: 'error',
          items: [],
          message: 'Source response exceeded the 1 MB safety limit.',
          tokensUsed: 0,
          estimatedCostUsd: 0,
        };
      }

      const domain = safeUrl.hostname.replace(/^www\./, '');
      let items =
        params.sourceType === 'json_api'
          ? parseJsonFeedPayload(JSON.parse(rawText), domain, params.maxItems ?? 8)
          : parseRssOrAtomFeed(rawText, domain, params.maxItems ?? 8);

      const kw = (params.keywords ?? []).map((k) => k.toLowerCase().trim()).filter(Boolean);
      if (kw.length > 0) {
        const matched = items.filter((item) => {
          const hay = `${item.title} ${item.summary}`.toLowerCase();
          return kw.some((k) => hay.includes(k));
        });
        if (matched.length > 0) {
          items = matched;
        }
      }

      return {
        provider: params.sourceType,
        status: items.length > 0 ? 'ok' : 'no_verified_sources',
        items,
        message:
          items.length > 0
            ? `Fetched ${items.length} verified item(s) from ${domain}.`
            : `Connected to ${domain}, but no matching feed items were found.`,
        tokensUsed: 0,
        estimatedCostUsd: 0,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      provider: params.sourceType,
      status: 'error',
      items: [],
      message: err instanceof Error ? err.message : 'Unable to fetch authorized external source.',
      tokensUsed: 0,
      estimatedCostUsd: 0,
    };
  }
}

export function isGeminiSearchGroundingConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

/**
 * Runs real Google Search Grounding via `@google/genai` (`gemini-4-hydrogen` + `{ googleSearch: {} }`).
 * Strictly extracts ONLY real grounded web URLs returned in `groundingMetadata.groundingChunks`.
 * Never invents sources or citations when unconfigured or ungrounded.
 */
export async function runGeminiSearchGrounding(params: {
  missionTitle: string;
  objective: string;
  topics: string[];
  competitors: string[];
  maxFindings?: number;
}): Promise<ExternalProviderExecutionResult> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return {
      provider: 'gemini_search_grounding',
      status: 'unconfigured',
      items: [],
      message:
        'Google Search Grounding requires GEMINI_API_KEY in server secrets. Configure GEMINI_API_KEY or add an authorized RSS/JSON source to run live research without fabricating findings.',
      tokensUsed: 0,
      estimatedCostUsd: 0,
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const prompt = [
    `Research Mission: ${params.missionTitle}`,
    `Objective: ${params.objective}`,
    params.topics.length > 0 ? `Focus Topics: ${params.topics.join(', ')}` : '',
    params.competitors.length > 0 ? `Tracked Competitors: ${params.competitors.join(', ')}` : '',
    '',
    'Using Google Search grounding, summarize up to 4 verifiable, recent market or competitor findings.',
    'Do NOT invent URLs, companies, dates, or statistics. Rely strictly on grounded search results.',
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });

    const summaryText = (response.text ?? '').trim();
    const groundingChunks =
      response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];

    const verifiedCitations: ScoutCitation[] = [];
    const seenUrls = new Set<string>();

    for (const chunk of groundingChunks) {
      const web = (chunk as { web?: { uri?: string; title?: string } }).web;
      if (!web?.uri) continue;
      try {
        const parsed = validateExternalUrlSyntax(web.uri);
        const normalizedUrl = parsed.toString();
        if (seenUrls.has(normalizedUrl)) continue;
        seenUrls.add(normalizedUrl);
        verifiedCitations.push({
          title: (web.title ?? parsed.hostname).trim().slice(0, 200),
          url: normalizedUrl,
          domain: parsed.hostname.replace(/^www\./, ''),
          provider: 'gemini_search_grounding',
          publishedAt: null,
        });
      } catch {
        continue;
      }
    }

    const usageMeta = response.usageMetadata;
    const tokensUsed =
      (usageMeta?.promptTokenCount ?? 0) + (usageMeta?.candidatesTokenCount ?? 0);
    const estimatedCostUsd = Number(((tokensUsed / 1_000_000) * 0.6).toFixed(6));

    // Strict zero-fabrication invariant: if Google Search returned zero verified URLs, refuse to save ungrounded findings.
    if (verifiedCitations.length === 0) {
      return {
        provider: 'gemini_search_grounding',
        status: 'no_verified_sources',
        items: [],
        message:
          'Search execution returned no verifiable external source citations. No ungrounded findings were recorded.',
        tokensUsed,
        estimatedCostUsd,
      };
    }

    const limit = Math.min(params.maxFindings ?? 4, verifiedCitations.length);
    const paragraphs = summaryText
      .split(/\n{2,}/)
      .map((p) => p.replace(/^[-*#\d.\s]+/, '').trim())
      .filter((p) => p.length > 20);

    const items: ExternalResearchItem[] = verifiedCitations.slice(0, limit).map((citation, idx) => ({
      title: citation.title,
      summary: (paragraphs[idx] ?? summaryText.slice(0, 900) ?? citation.title).slice(0, 1500),
      url: citation.url,
      domain: citation.domain,
      publishedAt: citation.publishedAt ?? null,
      provider: 'gemini_search_grounding',
      confidence: 0.88,
      citations: [citation],
    }));

    return {
      provider: 'gemini_search_grounding',
      status: 'ok',
      items,
      message: `Recorded ${items.length} verified finding(s) backed by Google Search grounding citations.`,
      tokensUsed,
      estimatedCostUsd,
    };
  } catch (err) {
    return {
      provider: 'gemini_search_grounding',
      status: 'error',
      items: [],
      message:
        err instanceof Error
          ? `Search grounding provider error: ${err.message}`
          : 'Search grounding provider error.',
      tokensUsed: 0,
      estimatedCostUsd: 0,
    };
  }
}

export function inferFindingType(
  missionType: ScoutMissionRecord['missionType'],
  text: string,
): ScoutFindingType {
  const lower = text.toLowerCase();
  if (/regulat|compliance|sec |gdpr|nis2|ai act|audit|policy/.test(lower)) {
    return 'regulatory_update';
  }
  if (/pricing|price|tier|discount|plan|enterprise license/.test(lower)) {
    return 'pricing_shift';
  }
  if (/launch|release|announc|feature|v\d|platform update/.test(lower)) {
    return 'product_launch';
  }
  if (missionType === 'competitor_research') return 'competitor_move';
  if (missionType === 'regulatory_watch') return 'regulatory_update';
  return 'market_intelligence';
}

export function buildGroundedScoutReport(params: {
  title: string;
  mission: ScoutMissionRecord | null;
  findings: ScoutFindingRecord[];
}): {
  executiveSummary: string;
  keyTakeaways: string[];
  competitorMatrix: ScoutCompetitorMatrixRow[];
  citations: ScoutCitation[];
  findingIds: string[];
} {
  if (params.findings.length === 0) {
    throw new Error(
      'Cannot generate a research report without verified findings. Run an authorized source or record verified findings first.',
    );
  }

  const citationMap = new Map<string, ScoutCitation>();
  for (const f of params.findings) {
    if (!citationMap.has(f.sourceUrl)) {
      citationMap.set(f.sourceUrl, {
        title: f.sourceTitle,
        url: f.sourceUrl,
        domain: f.sourceDomain,
        provider: f.sourceProvider,
        publishedAt: f.publishedAt,
      });
    }
    for (const c of f.citations) {
      if (c.url && !citationMap.has(c.url)) {
        citationMap.set(c.url, c);
      }
    }
  }

  const citations = Array.from(citationMap.values());
  const byCompetitor = new Map<string, ScoutFindingRecord[]>();
  for (const f of params.findings) {
    const key = f.competitorName?.trim();
    if (!key) continue;
    const list = byCompetitor.get(key) ?? [];
    list.push(f);
    byCompetitor.set(key, list);
  }

  const competitorMatrix: ScoutCompetitorMatrixRow[] = Array.from(byCompetitor.entries()).map(
    ([competitor, list]) => ({
      competitor,
      signalsCount: list.length,
      latestMove: list[0].title,
      primarySourceDomain: list[0].sourceDomain,
    }),
  );

  const uniqueDomains = Array.from(new Set(citations.map((c) => c.domain)));
  const executiveSummary = [
    `Compiled from ${params.findings.length} verified research finding(s) across ${uniqueDomains.length} authorized source domain(s) (${uniqueDomains.slice(0, 4).join(', ')}).`,
    params.mission ? `Mission scope: ${params.mission.title} (${params.mission.missionType.replace('_', ' ')}).` : '',
    competitorMatrix.length > 0
      ? `Tracked competitor activity spans ${competitorMatrix.map((c) => `${c.competitor} (${c.signalsCount})`).join(', ')}.`
      : 'All takeaways below link directly to verified primary source citations.',
  ]
    .filter(Boolean)
    .join(' ');

  const keyTakeaways = params.findings.slice(0, 6).map(
    (f) => `${f.title} [${f.sourceDomain}] — ${f.summary.slice(0, 180)}`,
  );

  return {
    executiveSummary,
    keyTakeaways,
    competitorMatrix,
    citations,
    findingIds: params.findings.map((f) => f.id),
  };
}
