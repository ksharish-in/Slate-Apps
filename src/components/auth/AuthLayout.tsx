/**
 * Slate AI Branded Authentication & Onboarding Split Shell.
 * 50/50 desktop split with obsidian architectural brand panel and crisp white form panel.
 */

import React from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { AppLink } from '../../lib/router';
import { FeedbackBanner } from '../ui/FeedbackBanner';

export function SlateWordmark({ dark = false }: { dark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0">
      <svg
        width="26"
        height="26"
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect
          x="1.5"
          y="1.5"
          width="25"
          height="25"
          rx="6"
          fill={dark ? '#181C24' : '#0C0E12'}
          stroke={dark ? '#2B313D' : '#0C0E12'}
          strokeWidth="1"
        />
        <path
          d="M8.5 10.25L14 7L19.5 10.25L14 13.5L8.5 10.25Z"
          fill="#86BC25"
        />
        <path
          d="M8.5 14.75L14 18L19.5 14.75"
          stroke="#FFFFFF"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M8.5 18.75L14 22L19.5 18.75"
          stroke="#94A3B8"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className={`font-[var(--font-display)] text-[15px] font-semibold tracking-tight ${
          dark ? 'text-white' : 'text-zinc-950 dark:text-white'
        }`}
      >
        Slate AI
      </span>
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

        <div className="relative z-10 flex items-center justify-between">
          <AppLink href="/login" className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 rounded">
            <SlateWordmark dark />
          </AppLink>
          <span className="text-xs tracking-wide text-slate-400">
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
            <SlateWordmark />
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

        <footer className="mx-auto w-full max-w-[420px] text-xs text-slate-500">
          Slate AI · Protected by Supabase Auth and PostgreSQL Row Level Security
        </footer>
      </main>
    </div>
  );
}
