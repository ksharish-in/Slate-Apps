/**
 * Slate AI Branded Authentication & Onboarding Split Shell.
 * 50/50 desktop split with obsidian architectural brand panel and crisp white form panel.
 */

import React from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { AppLink } from '../../lib/router';
import { FeedbackBanner } from '../ui/FeedbackBanner';

import { BRAND_FAVICON_PATH, BRAND_LOGO_PATH } from '../../lib/seo';

export function SlateBrandIcon({
  size = 24,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <img
      src={BRAND_FAVICON_PATH}
      alt="Slate AI"
      width={size}
      height={size}
      className={`shrink-0 rounded-md object-cover ${className}`.trim()}
      decoding="async"
    />
  );
}

const WORDMARK_SIZE_CLASSES = {
  sm: {
    img: 'h-7 sm:h-8 w-auto',
    darkBox: 'rounded-md bg-white px-2.5 py-1 shadow-xs ring-1 ring-white/15',
    lightBox: 'rounded-md dark:bg-white dark:px-2.5 dark:py-1',
  },
  md: {
    img: 'h-8 sm:h-9 w-auto',
    darkBox: 'rounded-lg bg-white px-3 py-1.5 shadow-sm ring-1 ring-white/15',
    lightBox: 'rounded-lg dark:bg-white dark:px-3 dark:py-1.5',
  },
  lg: {
    img: 'h-9 sm:h-10 lg:h-11 xl:h-12 w-auto',
    darkBox: 'rounded-lg bg-white px-3.5 py-2 shadow-sm ring-1 ring-white/15',
    lightBox: 'rounded-lg dark:bg-white dark:px-3 dark:py-1.5',
  },
} as const;

export function SlateWordmark({
  dark = false,
  size = 'md',
}: {
  dark?: boolean;
  size?: 'sm' | 'md' | 'lg';
}) {
  const styles = WORDMARK_SIZE_CLASSES[size];
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap shrink-0 ${
        dark ? styles.darkBox : styles.lightBox
      }`}
    >
      <img
        src={BRAND_LOGO_PATH}
        alt="Slate AI"
        className={`${styles.img} max-w-full object-contain select-none`}
        decoding="async"
      />
    </span>
  );
}

const PLATFORM_PILLARS = [
  { num: '01.', name: 'Slate Vault', desc: 'Tenant-isolated semantic knowledge repository and citation index.' },
  { num: '02.', name: 'Slate Scout', desc: 'Continuous discovery monitors and structured intelligence briefs.' },
  { num: '03.', name: 'Slate Signal', desc: 'Real-time anomaly triage and cross-source alert correlation.' },
  { num: '04.', name: 'Slate Pulse', desc: 'Executive intelligence dashboards and scheduled briefings.' },
  { num: '05.', name: 'Slate Flow', desc: 'Audited multi-step automation connecting every workspace.' },
  { num: '06.', name: 'Slate Verify', desc: 'Evidence-first claim auditing and human approval gates.' },
];

export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const { session } = useAuth();
  const isUnconfigured = session !== null && !session.configured;

  return (
    <div className="min-h-screen bg-white lg:grid lg:grid-cols-2 lg:items-stretch">
      {/* Left Brand Panel — Obsidian Architectural Slate */}
      <aside className="relative hidden flex-col justify-between overflow-hidden bg-[#0B1120] p-12 text-slate-100 lg:flex xl:p-16">
        {/* Subtle architectural grid pattern */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #94a3b8 1px, transparent 1px), linear-gradient(to bottom, #94a3b8 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />

        <div className="relative z-10 flex items-center justify-between gap-4">
          <AppLink href="/login" className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 rounded-lg">
            <SlateWordmark dark size="lg" />
          </AppLink>
          <span className="text-xs tracking-wide text-slate-400 text-right">
            Unified Intelligence Platform
          </span>
        </div>

        <div className="relative z-10 my-auto max-w-lg py-12">
          <h2 className="text-3xl font-semibold tracking-tight text-white xl:text-4xl leading-[1.18]">
            One governed workspace for institutional intelligence.
          </h2>
          <p className="mt-4 text-sm leading-relaxed tracking-[0.01em] text-slate-300">
            Ingest proprietary knowledge, monitor external shifts, verify claims against primary
            sources, and coordinate teams with organization-level access controls.
          </p>

          <dl className="mt-10 grid grid-cols-2 gap-x-8 gap-y-5 border-t border-slate-800/90 pt-8">
            {PLATFORM_PILLARS.map((item) => (
              <div key={item.name} className="space-y-1">
                <dt className="text-sm font-medium tracking-[0.01em] text-white">
                  <span className="mr-1.5 font-mono text-xs text-slate-400 tabular-nums">
                    {item.num}
                  </span>
                  {item.name}
                </dt>
                <dd className="text-xs leading-relaxed text-slate-400">{item.desc}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="relative z-10 flex items-center gap-3 text-xs text-slate-400">
          <span>Multi-tenant isolation</span>
          <span aria-hidden="true">·</span>
          <span>Server-verified sessions</span>
          <span aria-hidden="true">·</span>
          <span>Role-based governance</span>
        </div>
      </aside>

      {/* Right Interactive Form Panel */}
      <main className="flex min-h-screen flex-col justify-between px-6 py-10 sm:px-12 lg:min-h-0 lg:px-16 xl:px-24">
        <div className="flex items-center justify-between lg:hidden">
          <AppLink href="/login">
            <SlateWordmark size="lg" />
          </AppLink>
        </div>

        <div className="mx-auto my-auto w-full max-w-[420px] py-10">
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px]">
              {title}
            </h1>
            <p className="text-sm leading-relaxed text-slate-600">{subtitle}</p>
          </div>

          {isUnconfigured && !session?.reviewAccess?.available && (
            <div className="mt-6">
              <FeedbackBanner
                surface="light"
                variant="warning"
                title="Supabase connection required"
                message="Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SECRET_KEY in your environment and apply migrations in supabase/migrations/ to enable live authentication."
              />
            </div>
          )}

          <div className="mt-7">{children}</div>

          {footer && (
            <div className="mt-8 border-t border-slate-200 pt-6 text-sm text-slate-600">
              {footer}
            </div>
          )}
        </div>

        <footer className="mx-auto flex w-full max-w-[420px] flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <a
            href="https://www.slateai.dev"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 font-medium text-slate-800 underline decoration-slate-300 underline-offset-4 transition-colors hover:text-slate-950 hover:decoration-slate-950"
          >
            <SlateBrandIcon size={14} className="h-3.5 w-3.5 rounded-[3px]" />
            <span>slateai.dev</span>
          </a>
          <span aria-hidden="true">·</span>
          <span>Protected by Supabase Auth and PostgreSQL Row Level Security</span>
        </footer>
      </main>
    </div>
  );
}
