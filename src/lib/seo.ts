/**
 * Route-aware SEO, OpenGraph, Twitter Card, Canonical URL, and Schema.org JSON-LD manager for Slate AI.
 *
 * Ensures every public and application route maintains:
 * - Specific, branded titles (30–60 characters)
 * - Concise, actionable meta descriptions (120–160 characters)
 * - Targeted enterprise AI & BI keywords
 * - Canonical URLs and absolute social image URLs
 * - Appropriate Googlebot indexing directives (public entry pages indexed; private/token routes noindexed)
 */

import { useEffect } from 'react';

export interface RouteSeoConfig {
  title: string;
  description: string;
  keywords: string;
  indexable: boolean;
}

export const BRAND_LOGO_PATH = '/assets/aistudio/SAT-Logo-Black_5e2f61b6.png';
export const BRAND_FAVICON_PATH = '/assets/aistudio/SLATE-Favicon_d87356bf.png';

const DEFAULT_KEYWORDS =
  'Slate AI, enterprise AI platform, business intelligence, AI agents, knowledge management, semantic document search, workflow automation, document verification, market intelligence, KPI analytics, real-time monitoring, multi-tenant SaaS';

const DEFAULT_SEO: RouteSeoConfig = {
  title: 'Slate AI – Enterprise Intelligence & Workflow Platform',
  description:
    'Unify enterprise knowledge, AI agents, market intelligence, live alerts, KPI analytics, document verification, and automated workflows with Slate AI.',
  keywords: DEFAULT_KEYWORDS,
  indexable: true,
};

const ROUTE_SEO_MAP: Record<string, RouteSeoConfig> = {
  '/': DEFAULT_SEO,
  '/login': {
    title: 'Sign In to Slate AI – Enterprise Intelligence Platform',
    description:
      'Sign in to your Slate AI workspace to access Vault knowledge search, AI agents, Scout intelligence, Signal alerts, Pulse analytics, and Flow workflows.',
    keywords: `Slate AI login, enterprise AI sign in, ${DEFAULT_KEYWORDS}`,
    indexable: true,
  },
  '/signup': {
    title: 'Create a Slate AI Account – Start Your Free Trial',
    description:
      'Launch a secure multi-tenant Slate AI organization with Vault knowledge indexing, AI agents, automated workflows, and executive BI dashboards.',
    keywords: `Slate AI signup, enterprise AI free trial, create workspace, ${DEFAULT_KEYWORDS}`,
    indexable: true,
  },
  '/forgot-password': {
    title: 'Reset Your Password – Slate AI Account Recovery',
    description:
      'Request a secure password reset link for your Slate AI enterprise account.',
    keywords: 'Slate AI password reset, account recovery, enterprise authentication',
    indexable: false,
  },
  '/reset-password': {
    title: 'Set New Password – Slate AI Security',
    description:
      'Complete password recovery and choose a new password for your Slate AI account.',
    keywords: 'Slate AI reset password, account security',
    indexable: false,
  },
  '/verify-email': {
    title: 'Verify Your Email – Slate AI Onboarding',
    description:
      'Confirm your email address to activate your Slate AI account and provision your organization.',
    keywords: 'Slate AI email verification, account activation',
    indexable: false,
  },
  '/review-login': {
    title: 'Screen Review Access – Slate AI',
    description:
      'Protected review login for inspecting Slate AI workspace modules.',
    keywords: 'Slate AI review access',
    indexable: false,
  },
  '/onboarding': {
    title: 'Workspace Onboarding – Slate AI',
    description:
      'Configure your isolated Slate AI organization, initial workspace, and owner permissions.',
    keywords: 'Slate AI onboarding, organization setup, multi-tenant workspace',
    indexable: false,
  },
  '/command-center': {
    title: 'Command Center – Slate AI Executive Overview',
    description:
      'Monitor daily briefings, pending approvals, active workflows, AI agent runs, priority alerts, and business KPIs in Slate AI.',
    keywords: `Slate AI command center, executive briefing, ${DEFAULT_KEYWORDS}`,
    indexable: false,
  },
  '/command-center/ask': {
    title: 'Ask Slate – Conversational AI Assistant | Slate AI',
    description:
      'Query organizational knowledge, receive source-grounded citations, and review governed AI action proposals with Ask Slate.',
    keywords: 'Ask Slate, enterprise AI assistant, source citations, governed AI actions',
    indexable: false,
  },
  '/command-center/ask-slate': {
    title: 'Ask Slate – Conversational AI Assistant | Slate AI',
    description:
      'Query organizational knowledge, receive source-grounded citations, and review governed AI action proposals with Ask Slate.',
    keywords: 'Ask Slate, enterprise AI assistant, source citations, governed AI actions',
    indexable: false,
  },
  '/command-center/agents': {
    title: 'AI Agents – Governed Agent Orchestration | Slate AI',
    description:
      'Configure and monitor specialized Research, Knowledge, Operations, Finance, Verification, Reporting, and Monitoring AI agents.',
    keywords: 'Slate AI agents, enterprise agent orchestration, governed AI workflows',
    indexable: false,
  },
  '/command-center/vault': {
    title: 'Slate Vault – Enterprise Knowledge & Semantic Search',
    description:
      'Upload, version, index, and semantically search PDF, DOCX, XLSX, CSV, PPTX, and TXT documents with tenant-isolated pgvector retrieval.',
    keywords: 'Slate Vault, semantic document search, pgvector knowledge base, document Q&A',
    indexable: false,
  },
  '/command-center/scout': {
    title: 'Slate Scout – Market & Competitor Intelligence',
    description:
      'Run source-grounded research missions, track competitors, monitor market signals, and publish cited intelligence reports.',
    keywords: 'Slate Scout, market intelligence, competitor research, source-cited reports',
    indexable: false,
  },
  '/command-center/signal': {
    title: 'Slate Signal – Real-Time Monitoring & Alerting',
    description:
      'Build threshold monitoring rules, ingest live operational events, triage priority alerts, and track escalations and resolutions.',
    keywords: 'Slate Signal, operational monitoring, threshold alerts, incident triage',
    indexable: false,
  },
  '/command-center/pulse': {
    title: 'Slate Pulse – SQL-Backed KPI & Executive Analytics',
    description:
      'Define KPIs on validated datasets, inspect historical snapshots, visualize trends, and run source-verified analytics.',
    keywords: 'Slate Pulse, KPI analytics, SQL-backed metrics, executive dashboards',
    indexable: false,
  },
  '/command-center/flow': {
    title: 'Slate Flow – Visual Workflow Automation',
    description:
      'Design, version, publish, and execute structured node-based workflows with triggers, conditions, actions, and approval gates.',
    keywords: 'Slate Flow, visual workflow editor, business process automation, approval gates',
    indexable: false,
  },
  '/command-center/verify': {
    title: 'Slate Verify – Automated Document Verification',
    description:
      'Run structured field extraction, cross-document invoice-to-PO checks, inconsistency detection, and human review queues.',
    keywords: 'Slate Verify, document verification, invoice PO matching, compliance review',
    indexable: false,
  },
  '/command-center/tasks': {
    title: 'Tasks – Operational Action Queue | Slate AI',
    description:
      'Track workspace tasks across Vault, Scout, Signal, Pulse, Flow, and Verify with priority and completion tracking.',
    keywords: 'Slate AI tasks, workspace operations',
    indexable: false,
  },
  '/command-center/approvals': {
    title: 'Approvals – Human-in-the-Loop Governance | Slate AI',
    description:
      'Review and decide pending AI action proposals, verification findings, and workflow approval gates.',
    keywords: 'Slate AI approvals, human-in-the-loop governance',
    indexable: false,
  },
  '/command-center/reports': {
    title: 'Reports – Executive Intelligence Briefs | Slate AI',
    description:
      'Access generated executive briefings, verification summaries, and intelligence reports across your organization.',
    keywords: 'Slate AI reports, executive briefings',
    indexable: false,
  },
  '/command-center/integrations': {
    title: 'Integrations – Organization Connectors | Slate AI',
    description:
      'Manage connected data sources, event feeds, and enterprise integrations for your Slate AI organization.',
    keywords: 'Slate AI integrations, enterprise connectors',
    indexable: false,
  },
  '/command-center/billing': {
    title: 'Billing & Plans – Subscription Management | Slate AI',
    description:
      'Manage monthly or annual subscription plans, free trials, metered usage limits, entitlements, and billing history.',
    keywords: 'Slate AI billing, SaaS subscription plans, usage entitlements',
    indexable: false,
  },
  '/command-center/settings': {
    title: 'Organization Admin – Members, Roles & Governance',
    description:
      'Administer organization members, invitations, teams, departments, roles, permissions, workspaces, and audit logs.',
    keywords: 'Slate AI organization admin, RBAC, teams, audit logs',
    indexable: false,
  },
  '/command-center/platform-admin': {
    title: 'Platform Super Admin – Slate AI Operations Console',
    description:
      'Manage organizations, users, subscription plans, entitlements, platform analytics, system health, and support operations.',
    keywords: 'Slate AI platform admin, SaaS governance',
    indexable: false,
  },
};

export function resolveRouteSeo(pathname: string): RouteSeoConfig {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (ROUTE_SEO_MAP[normalized]) {
    return ROUTE_SEO_MAP[normalized];
  }
  if (normalized.startsWith('/invite/')) {
    return {
      title: 'Accept Organization Invitation – Slate AI',
      description:
        'Accept your secure workspace invitation and join your team on Slate AI.',
      keywords: 'Slate AI invitation, join workspace',
      indexable: false,
    };
  }
  if (normalized.startsWith('/command-center')) {
    return ROUTE_SEO_MAP['/command-center'];
  }
  return DEFAULT_SEO;
}

function upsertMetaTag(attr: 'name' | 'property', key: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonicalLink(href: string): void {
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function updateJsonLdUrls(origin: string): void {
  const script = document.getElementById('slate-jsonld');
  if (!script || !script.textContent) return;
  try {
    const data = JSON.parse(script.textContent) as {
      '@context'?: string;
      '@graph'?: Array<Record<string, unknown>>;
    };
    if (!Array.isArray(data['@graph'])) return;

    const absoluteLogo = `${origin}${BRAND_LOGO_PATH}`;
    const absoluteIcon = `${origin}${BRAND_FAVICON_PATH}`;

    for (const node of data['@graph']) {
      if (node['@type'] === 'SoftwareApplication') {
        node.url = origin;
        node.image = absoluteIcon;
      } else if (node['@type'] === 'Organization') {
        node.url = origin;
        node.logo = absoluteLogo;
      } else if (node['@type'] === 'WebSite') {
        node.url = origin;
      }
    }
    script.textContent = JSON.stringify(data);
  } catch {
    // Keep existing static JSON-LD intact if parsing fails
  }
}

export function applyRouteSeo(pathname: string): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const seo = resolveRouteSeo(pathname);
  const origin = window.location.origin.replace(
    /^(https?:\/\/)www\.(one\.slateai\.dev)(:\d+)?$/i,
    '$1$2$3',
  );
  const cleanPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
  const canonicalUrl = `${origin}${cleanPath}`;
  const absoluteOgImage = `${origin}${BRAND_FAVICON_PATH}`;
  const robotsValue = seo.indexable
    ? 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'
    : 'noindex, nofollow';

  document.title = seo.title;
  upsertCanonicalLink(canonicalUrl);

  upsertMetaTag('name', 'description', seo.description);
  upsertMetaTag('name', 'keywords', seo.keywords);
  upsertMetaTag('name', 'robots', robotsValue);
  upsertMetaTag('name', 'googlebot', robotsValue);

  upsertMetaTag('property', 'og:type', 'website');
  upsertMetaTag('property', 'og:site_name', 'Slate AI');
  upsertMetaTag('property', 'og:url', canonicalUrl);
  upsertMetaTag('property', 'og:title', seo.title);
  upsertMetaTag('property', 'og:description', seo.description);
  upsertMetaTag('property', 'og:image', absoluteOgImage);

  upsertMetaTag('name', 'twitter:card', 'summary_large_image');
  upsertMetaTag('name', 'twitter:title', seo.title);
  upsertMetaTag('name', 'twitter:description', seo.description);
  upsertMetaTag('name', 'twitter:image', absoluteOgImage);

  const gscToken = (import.meta.env.VITE_GOOGLE_SITE_VERIFICATION as string | undefined)?.trim();
  if (gscToken) {
    upsertMetaTag('name', 'google-site-verification', gscToken);
  }

  updateJsonLdUrls(origin);
}

export function useRouteSeo(pathname: string): void {
  useEffect(() => {
    applyRouteSeo(pathname);
  }, [pathname]);
}
