/**
 * Futuristic Architectural "Slate-Monolith" Shell for Initial Auth Screens
 * (Sign In, Create Account, Forgot Password, Reset Password).
 *
 * Layout & Viewport Guarantees:
 * - Desktop / Laptop (lg+): Locked to 100% viewport height (`lg:h-[100dvh] lg:overflow-hidden`)
 *   with zero outer page overflow. The left Slate showcase fits cleanly inside viewport height,
 *   while the right form panel scrolls internally (`lg:overflow-y-auto`) when needed.
 * - Mobile (< lg): Clean, simple centered Slate brand logo above the responsive form card.
 * - Footer: Displays the small Slate favicon aligned with the `slateai.dev` text size.
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Compass,
  Database,
  GitBranch,
  Radio,
  ShieldCheck,
} from 'lucide-react';
import slateArchitectureBackdrop from '../../assets/images/slate_obsidian_architecture_1796233147340.jpg';
import { useAuth } from '../../contexts/AuthContext';
import { AppLink, useRouter } from '../../lib/router';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { SlateBrandIcon, SlateWordmark } from './AuthLayout';

interface SlateLayerItem {
  id: string;
  num: string;
  name: string;
  headline: string;
  summary: string;
  icon: React.ComponentType<{ className?: string }>;
  previewLabel: string;
  previewRows: Array<{ label: string; detail: string; value: string }>;
}

const SLATE_LAYERS: SlateLayerItem[] = [
  {
    id: 'vault',
    num: '01',
    name: 'Vault',
    headline: 'Tenant-isolated semantic knowledge repository',
    summary:
      'Index contracts, financial statements, and technical specs into governed spaces with paragraph-level citations.',
    icon: Database,
    previewLabel: 'Finance & Procurement · Citation Index',
    previewRows: [
      { label: 'Vendor Invoice INV-2026-4108', detail: '14 chunks indexed', value: 'Verified' },
      { label: 'Purchase Order PO-2026-882', detail: '9 chunks indexed', value: 'Indexed' },
      { label: 'FY26 Vendor Controls Policy', detail: '22 chunks indexed', value: 'Active' },
    ],
  },
  {
    id: 'verify',
    num: '02',
    name: 'Verify',
    headline: 'Evidence-first reconciliation and approval gates',
    summary:
      'Cross-check invoices, purchase orders, and compliance filings against deterministic rules before human sign-off.',
    icon: ShieldCheck,
    previewLabel: 'Audit Job · INV-2026-4108 vs. PO-2026-882',
    previewRows: [
      { label: 'Line-Item Unit Price Check', detail: 'Northstar Compute Nodes', value: '+$4,250.00' },
      { label: 'Tax & Freight Reconciliation', detail: 'Matches contract schedule', value: '$0.00' },
      { label: 'Human Controller Decision', detail: 'Escalated to Finance Lead', value: 'Pending' },
    ],
  },
  {
    id: 'flow',
    num: '03',
    name: 'Flow',
    headline: 'Audited multi-step automation across workspaces',
    summary:
      'Orchestrate document intake, agent analysis, and mandatory approval checkpoints with full execution traces.',
    icon: GitBranch,
    previewLabel: 'Published Workflow · AP Discrepancy Approval',
    previewRows: [
      { label: 'Step 01 · Extract & Compare', detail: 'Deterministic + LLM check', value: 'Completed' },
      { label: 'Step 02 · Policy Threshold Gate', detail: 'Variance exceeds $1,000', value: 'Triggered' },
      { label: 'Step 03 · Controller Sign-Off', detail: 'Awaiting workspace owner', value: 'Paused' },
    ],
  },
  {
    id: 'signal',
    num: '04',
    name: 'Signal',
    headline: 'Real-time operational anomaly triage and alerts',
    summary:
      'Combine deterministic threshold rules with AI pattern observations so critical risks surface without alert fatigue.',
    icon: Radio,
    previewLabel: 'Active Signal Stream · Operations & Finance',
    previewRows: [
      { label: 'Invoice Overbilling Threshold', detail: 'Rule breach · High priority', value: 'Open' },
      { label: 'Approval Queue Age SLA', detail: 'Assigned to Operations', value: 'Acknowledged' },
      { label: 'Q4 Vendor Spend Drift', detail: 'AI correlation observation', value: 'Review' },
    ],
  },
  {
    id: 'pulse',
    num: '05',
    name: 'Pulse',
    headline: 'SQL-verified KPI dashboards and briefings',
    summary:
      'Track recurring revenue, gross margin, and regional performance from validated datasets with grounded queries.',
    icon: Activity,
    previewLabel: 'Executive Revenue & Margin · H2 2026',
    previewRows: [
      { label: 'Monthly Recurring Revenue', detail: 'Nov 2026 verified close', value: '$1,284,000' },
      { label: 'Enterprise Gross Margin', detail: 'Across 4 operating regions', value: '74.8%' },
      { label: 'Net Revenue Retention', detail: 'Trailing 6-month cohort', value: '118.4%' },
    ],
  },
  {
    id: 'scout',
    num: '06',
    name: 'Scout',
    headline: 'Continuous competitive and regulatory intelligence',
    summary:
      'Monitor market moves, pricing shifts, and regulatory updates into structured briefs backed by source links.',
    icon: Compass,
    previewLabel: 'Active Missions · Enterprise AI & Compliance',
    previewRows: [
      { label: 'EU AI Act Financial Controls', detail: 'Regulatory briefing ready', value: '4 sources' },
      { label: 'Competitor Pricing Shifts', detail: 'Q4 enterprise tier matrix', value: 'Updated' },
      { label: 'Regional Cloud Residency', detail: 'Frankfurt & London nodes', value: 'Tracked' },
    ],
  },
];

export interface FuturisticAuthShellProps {
  mode: 'login' | 'signup' | 'password' | 'verify';
  nextParam?: string | null;
  title: string;
  subtitle: string;
  hideModeSwitch?: boolean;
  onModeTabClick?: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export function FuturisticAuthShell({
  mode,
  nextParam,
  title,
  subtitle,
  hideModeSwitch = false,
  onModeTabClick,
  children,
  footer,
}: FuturisticAuthShellProps) {
  const { session } = useAuth();
  const { navigate } = useRouter();
  const [activeLayerId, setActiveLayerId] = useState<string>('vault');
  const [backdropFailed, setBackdropFailed] = useState(false);
  const rightScrollRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    rightScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [mode]);

  const isUnconfigured = session !== null && !session.configured;
  const activeLayer =
    SLATE_LAYERS.find((layer) => layer.id === activeLayerId) ?? SLATE_LAYERS[0];
  const ActiveIcon = activeLayer.icon;

  const loginHref = nextParam ? `/login?next=${encodeURIComponent(nextParam)}` : '/login';
  const signupHref = nextParam ? `/signup?next=${encodeURIComponent(nextParam)}` : '/signup';

  return (
    <div className="min-h-[100dvh] bg-[#F7F8FA] lg:grid lg:h-[100dvh] lg:grid-cols-12 lg:overflow-hidden lg:bg-[#06080B]">
      {/* Left 7 Columns — Fixed-Height Cleaved Obsidian Slate Architectural Stage (Desktop/Laptop) */}
      <aside className="relative hidden h-full overflow-hidden bg-[#06080B] text-zinc-100 lg:col-span-7 lg:block">
        {/* Bespoke Architectural Cleaved Slate Backdrop with Resilient CSS Fallback */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_24%_20%,rgba(134,188,37,0.12),transparent_46%),linear-gradient(155deg,#0B0F15_0%,#06080B_62%,#0B1014_100%)]"
        />
        {!backdropFailed && (
          <img
            src={slateArchitectureBackdrop}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBackdropFailed(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-[0.34] mix-blend-luminosity select-none"
          />
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#06080B]/88 via-[#070A0F]/76 to-[#06080B]/95"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-20 w-px bg-gradient-to-b from-transparent via-[#86BC25]/35 to-transparent"
        />

        <div className="relative z-10 flex h-full flex-col justify-between overflow-y-auto px-9 py-7 xl:px-14 xl:py-9">
          {/* Top Bar: Clean Wordmark & Unboxed Platform Descriptor */}
          <div className="flex shrink-0 items-center justify-between gap-6">
          <AppLink
            href="/login"
            className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/60"
          >
            <SlateWordmark dark size="md" />
          </AppLink>
          <span className="text-xs font-medium tracking-wide text-zinc-400 whitespace-nowrap">
            Unified Enterprise Intelligence
          </span>
        </div>

        {/* Center Architectural Focal Carrier & Compact Interactive Slate Layer Plane */}
        <div className="relative z-10 my-auto max-w-2xl py-4">
          <p className="text-xs font-medium tracking-[0.04em] text-[#A4D847]">
            Slate Intelligence Architecture
          </p>
          <h2 className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-white xl:text-[2.35rem] leading-[1.12]">
            Precision intelligence, carved into one unified slate.
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed tracking-[0.01em] text-zinc-300">
            Connect proprietary documents, live risk signals, evidence-backed verification, and
            audited automation inside one multi-tenant command workspace.
          </p>

          {/* Interactive Cleaved Slate Plane Preview */}
          <div className="mt-6 overflow-hidden rounded-xl border border-white/[0.1] bg-[#0B0F15]/85 backdrop-blur-md">
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] px-5 py-3.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 text-xs text-zinc-400">
                  <span className="font-mono text-[#A4D847] tabular-nums">{activeLayer.num}.</span>
                  <span className="font-medium text-zinc-200">Slate {activeLayer.name}</span>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">{activeLayer.previewLabel}</span>
                </div>
                <p className="text-sm font-medium text-white">{activeLayer.headline}</p>
              </div>
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-[#A4D847]">
                <ActiveIcon className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>

            <div className="px-5 py-3.5">
              <p className="text-xs leading-relaxed text-zinc-400">{activeLayer.summary}</p>
              <div className="mt-3 divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {activeLayer.previewRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-4 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-zinc-100">{row.label}</p>
                      <p className="truncate text-[11px] text-zinc-400">{row.detail}</p>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] font-medium text-[#A4D847] tabular-nums">
                      {row.value}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Explore Slate AI modules"
              className="grid grid-cols-6 border-t border-white/[0.08] bg-[#080B10]/90"
            >
              {SLATE_LAYERS.map((layer) => {
                const selected = layer.id === activeLayer.id;
                return (
                  <button
                    key={layer.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveLayerId(layer.id)}
                    className={`relative flex flex-col items-start gap-0.5 px-3 py-2.5 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#86BC25]/70 ${
                      selected
                        ? 'bg-white/[0.06] text-white'
                        : 'text-zinc-400 hover:bg-white/[0.03] hover:text-zinc-200'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute inset-x-0 top-0 h-[2px] transition-opacity duration-150 ${
                        selected ? 'bg-[#86BC25] opacity-100' : 'opacity-0'
                      }`}
                    />
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        selected ? 'text-[#A4D847]' : 'text-zinc-500'
                      }`}
                    >
                      {layer.num}
                    </span>
                    <span className="text-xs font-medium whitespace-nowrap">{layer.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

          {/* Quiet Architectural Footer Metadata */}
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
            <span>Tenant-isolated workspaces</span>
            <span aria-hidden="true">·</span>
            <span>Server-verified sessions</span>
            <span aria-hidden="true">·</span>
            <span>Role-based governance</span>
          </div>
        </div>
      </aside>

      {/* Right 5 Columns — Internally Scrollable Form Section (Desktop) & Clean Responsive Layout (Mobile) */}
      <main
        ref={rightScrollRef}
        className="min-h-[100dvh] bg-[#F7F8FA] lg:col-span-5 lg:h-full lg:min-h-0 lg:overflow-y-auto"
      >
        <div className="flex min-h-full flex-col items-center px-4 pt-6 pb-12 sm:px-8 sm:pt-8 sm:pb-14 lg:px-8 lg:pt-8 lg:pb-14 xl:px-10">
          {/* Mobile-Only Simple Centered Brand Logo */}
          <div className="flex shrink-0 justify-center pb-5 pt-1 lg:hidden">
            <AppLink
              href="/login"
              className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
            >
              <SlateWordmark size="md" />
            </AppLink>
          </div>

          {/* Centered Access Card */}
          <div className="my-auto w-full max-w-[440px] shrink-0 py-2">
            <div className="rounded-2xl border border-slate-200/90 bg-white p-6 shadow-[0_24px_48px_-28px_rgba(15,23,42,0.14)] sm:p-7">
              {!hideModeSwitch && (
                <div
                  className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1"
                  role="navigation"
                  aria-label="Authentication mode"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onModeTabClick?.();
                      navigate(loginHref);
                    }}
                    className={`flex h-9 items-center justify-center rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      mode === 'login'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Sign in
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onModeTabClick?.();
                      navigate(signupHref);
                    }}
                    className={`flex h-9 items-center justify-center rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      mode === 'signup'
                        ? 'bg-white text-slate-950 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Create account
                  </button>
                </div>
              )}

              <div className="space-y-1">
                <h1 className="text-xl font-semibold tracking-tight text-slate-950 sm:text-2xl">
                  {title}
                </h1>
                <p className="text-sm leading-relaxed text-slate-600">{subtitle}</p>
              </div>

              {isUnconfigured && !session?.reviewAccess?.available && (
                <div className="mt-5">
                  <FeedbackBanner
                    surface="light"
                    variant="warning"
                    title="Supabase connection required"
                    message="Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY in your environment and apply migrations in supabase/migrations/ to enable live authentication."
                  />
                </div>
              )}

              <div className="mt-5">{children}</div>

              {footer && (
                <div className="mt-6 border-t border-slate-200/80 pt-4 text-sm text-slate-600">
                  {footer}
                </div>
              )}
            </div>
          </div>

          {/* Footer with Small Favicon Aligned to Text Size & Official Website Link */}
          <footer className="mt-6 flex w-full max-w-[440px] shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 pb-2 text-center text-xs text-slate-500">
            <a
              href="https://www.slateai.dev"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xs font-medium text-slate-800 underline decoration-slate-300 underline-offset-4 transition-colors hover:text-slate-950 hover:decoration-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900"
            >
              <SlateBrandIcon size={14} className="h-3.5 w-3.5 rounded-[3px]" />
              <span>slateai.dev</span>
            </a>
            <span aria-hidden="true">·</span>
            <span>Protected by Supabase Auth &amp; Row Level Security</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
