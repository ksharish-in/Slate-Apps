/**
 * Dashboard-Embedded Organization Onboarding Page (/onboarding).
 *
 * Renders directly inside the Slate AI Dashboard Shell (obsidian #0C0E12 sidebar +
 * sticky enterprise top header + #F6F7F8 / #0B0D10 workspace canvas) instead of an
 * auth split page, so newly signed-in users configure their organization right inside
 * their live dashboard environment with a real-time Workspace Blueprint preview.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Bot,
  Building2,
  Check,
  CheckSquare,
  Compass,
  Database,
  FileBarChart2,
  GitBranch,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Plug,
  Radio,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import {
  PRIMARY_NAV_ITEMS,
  SECONDARY_NAV_ITEMS,
  type AppSectionId,
} from '../../../lib/supabase/navigation';
import { isValidSlug, slugifyName } from '../../../lib/supabase/slug';
import type { ThemePreference } from '../../../lib/supabase/types';
import { SlateBrandIcon, SlateWordmark } from '../../components/auth/AuthLayout';
import { FeedbackBanner } from '../../components/ui/FeedbackBanner';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { ClientApiError, slateApi } from '../../lib/api';
import { AppLink, useRouter } from '../../lib/router';

const SECTION_ICONS: Record<AppSectionId, React.ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  'ask-slate': Sparkles,
  'ai-agents': Bot,
  vault: Database,
  scout: Compass,
  signal: Radio,
  pulse: Activity,
  flow: GitBranch,
  verify: ShieldCheck,
  tasks: CheckSquare,
  approvals: UserCheck,
  reports: FileBarChart2,
  integrations: Plug,
  settings: Settings,
  billing: SlidersHorizontal,
  'platform-admin': ShieldCheck,
};

const WORKSPACE_PRESETS = [
  'General',
  'Operations & Finance',
  'Strategy & Research',
  'Compliance & Audit',
] as const;

const PROVISIONED_MODULES = [
  {
    name: 'Command Center & Briefings',
    detail: 'Unified executive overview, priority approvals, and task queue',
  },
  {
    name: 'Ask Slate & AI Agents',
    detail: 'Grounded intelligence chat with cited action proposals',
  },
  {
    name: 'Slate Vault & Slate Verify',
    detail: 'Tenant-isolated knowledge spaces and evidence-first verification',
  },
  {
    name: 'Slate Flow Automation',
    detail: 'Multi-step workflows with human-in-the-loop approval gates',
  },
  {
    name: 'Slate Scout, Signal & Pulse',
    detail: 'Competitive monitoring, anomaly alerts, and KPI dashboards',
  },
] as const;

function getInitials(nameOrEmail: string): string {
  const parts = nameOrEmail
    .trim()
    .split(/[\s@._-]+/)
    .filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function OnboardingPage() {
  const { session, applySession, logout } = useAuth();
  const { preference, setTheme } = useTheme();
  const { navigate } = useRouter();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);
  const [accountType, setAccountType] = useState<'individual' | 'business'>('business');
  const [organizationName, setOrganizationName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [workspaceName, setWorkspaceName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasExistingOrgs = (session?.organizations.length ?? 0) > 0;
  const userDisplayName = session?.user?.fullName || session?.user?.email || 'Workspace Owner';
  const userEmail = session?.user?.email || '';
  const userInitials = useMemo(() => getInitials(userDisplayName), [userDisplayName]);

  const trimmedName = organizationName.trim();
  const effectiveSlug = (slug || slugifyName(trimmedName)).trim();
  const slugLooksValid = effectiveSlug.length === 0 || (effectiveSlug.length >= 3 && isValidSlug(effectiveSlug));
  const stepTwoReady = trimmedName.length >= 2 && slugLooksValid;

  const handleNameChange = (value: string) => {
    setOrganizationName(value);
    if (!slugTouched) {
      setSlug(slugifyName(value));
    }
  };

  const handleSlugChange = (value: string) => {
    setSlugTouched(true);
    setSlug(
      value
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '')
        .slice(0, 63),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (trimmedName.length < 2) {
      setError(
        accountType === 'individual'
          ? 'Enter a name for your personal workspace.'
          : 'Enter your organization name.',
      );
      return;
    }

    if (effectiveSlug.length >= 3 && !isValidSlug(effectiveSlug)) {
      setError('Slug must start and end with a lowercase letter or number (hyphens allowed).');
      return;
    }

    setSubmitting(true);
    try {
      const result = await slateApi.onboardOrganization({
        accountType,
        organizationName: trimmedName,
        slug: effectiveSlug.length >= 3 ? effectiveSlug : undefined,
        workspaceName:
          accountType === 'business' && workspaceName.trim().length >= 2
            ? workspaceName.trim()
            : undefined,
      });

      applySession(result.session);
      navigate('/command-center', { replace: true });
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to create your organization right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  useEffect(() => {
    if (!themeMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(event.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setThemeMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [themeMenuOpen]);

  const ThemeIcon = preference === 'dark' ? Moon : preference === 'light' ? Sun : Monitor;

  const sidebarContent = (
    <div className="flex h-full flex-col border-r border-white/[0.08] bg-[#0C0E12] text-zinc-200">
      {/* Brand Bar matching AppSidebar */}
      <div className="flex h-[68px] shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
        <button
          type="button"
          onClick={() => {
            if (hasExistingOrgs) navigate('/command-center');
          }}
          className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/60"
        >
          <SlateWordmark dark size="md" />
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
          className="rounded-md p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-white lg:hidden"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {/* Navigation List */}
      <nav aria-label="Workspace setup navigation" className="flex-1 overflow-y-auto px-3 py-4">
        <div className="space-y-1">
          <div className="px-3 pb-1.5 text-[11px] font-medium tracking-wide text-zinc-500">
            Getting Started
          </div>
          <div
            aria-current="page"
            className="relative flex w-full items-center justify-between gap-2 rounded-md bg-white/[0.08] px-3 py-2 text-[13px] font-medium text-white"
          >
            <span
              aria-hidden="true"
              className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r bg-[#86BC25]"
            />
            <span className="flex min-w-0 items-center gap-2.5">
              <SlidersHorizontal className="h-4 w-4 shrink-0 text-[#86BC25]" aria-hidden="true" />
              <span className="truncate">Workspace Setup</span>
            </span>
          </div>
        </div>

        <div className="mt-6 space-y-1">
          <div className="flex items-center justify-between px-3 pb-1.5 text-[11px] font-medium tracking-wide text-zinc-500">
            <span>Intelligence Modules</span>
            {!hasExistingOrgs && <span className="text-[10px] text-zinc-600">After setup</span>}
          </div>
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = SECTION_ICONS[item.id] ?? LayoutDashboard;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!hasExistingOrgs}
                onClick={() => {
                  if (hasExistingOrgs) {
                    navigate(item.path);
                    setMobileMenuOpen(false);
                  }
                }}
                title={
                  hasExistingOrgs
                    ? `Open ${item.label}`
                    : `Complete workspace setup to unlock ${item.label}`
                }
                className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-[13px] font-medium transition-colors ${
                  hasExistingOrgs
                    ? 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'
                    : 'cursor-not-allowed text-zinc-600'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </span>
                {!hasExistingOrgs && <Lock className="h-3 w-3 shrink-0 text-zinc-700" aria-hidden="true" />}
              </button>
            );
          })}
        </div>

        <div className="mt-6 space-y-1 border-t border-white/[0.08] pt-4">
          <div className="px-3 pb-1.5 text-[11px] font-medium tracking-wide text-zinc-500">
            Operations & Governance
          </div>
          {SECONDARY_NAV_ITEMS.map((item) => {
            const Icon = SECTION_ICONS[item.id] ?? Settings;
            return (
              <button
                key={item.id}
                type="button"
                disabled={!hasExistingOrgs}
                onClick={() => {
                  if (hasExistingOrgs) {
                    navigate(item.path);
                    setMobileMenuOpen(false);
                  }
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-[13px] font-medium transition-colors ${
                  hasExistingOrgs
                    ? 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'
                    : 'cursor-not-allowed text-zinc-600'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0 text-zinc-600" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </span>
                {!hasExistingOrgs && <Lock className="h-3 w-3 shrink-0 text-zinc-700" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      </nav>

      {/* Sidebar Footer */}
      <div className="border-t border-white/[0.08] px-4 py-3 text-xs text-zinc-500">
        <p className="truncate font-medium text-zinc-300">{userDisplayName}</p>
        <p className="truncate text-[11px] text-zinc-500">{userEmail}</p>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#F6F7F8] text-zinc-900 dark:bg-[#0B0D10] dark:text-zinc-100">
      {/* Desktop Fixed Dashboard Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{sidebarContent}</aside>

      {/* Mobile Slide-Over Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 z-50 w-64 max-w-[85vw]">{sidebarContent}</aside>
        </div>
      )}

      {/* Main Dashboard Shell Container */}
      <div className="flex min-h-screen min-w-0 flex-col lg:pl-64">
        {/* Sticky Dashboard Top Header */}
        <header className="sticky top-0 z-30 flex h-[60px] w-full items-center justify-between gap-2 border-b border-zinc-200 bg-white/95 px-3 backdrop-blur-sm sm:gap-3 sm:px-5 lg:px-8 dark:border-zinc-800 dark:bg-[#11141A]/95">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-zinc-200 text-zinc-700 hover:bg-zinc-100 lg:hidden dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <Menu className="h-4 w-4" aria-hidden="true" />
            </button>
            <span className="hidden shrink-0 sm:inline-flex lg:hidden">
              <SlateBrandIcon size={28} className="rounded-md" />
            </span>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden whitespace-nowrap text-zinc-500 sm:inline dark:text-zinc-400">
                Slate AI
              </span>
              <span className="hidden text-zinc-300 sm:inline dark:text-zinc-700" aria-hidden="true">
                /
              </span>
              <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                {hasExistingOrgs ? 'New Organization' : 'Workspace Setup'}
              </span>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            {hasExistingOrgs && (
              <button
                type="button"
                onClick={() => navigate('/command-center')}
                aria-label="Back to Command Center"
                title="Command Center"
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-900 whitespace-nowrap dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden md:inline">Command Center</span>
              </button>
            )}

            {/* Theme Selector Dropdown (Light default, switchable to Dark or System) */}
            <div ref={themeMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setThemeMenuOpen((prev) => !prev)}
                aria-expanded={themeMenuOpen}
                aria-label={`Theme selector (current: ${preference})`}
                title={`Theme: ${preference.charAt(0).toUpperCase() + preference.slice(1)}`}
                className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ThemeIcon className="h-4 w-4" aria-hidden="true" />
              </button>

              {themeMenuOpen && (
                <div className="fixed right-3 top-[64px] z-40 w-44 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-zinc-800 dark:bg-[#13161B] sm:absolute sm:right-0 sm:top-full sm:mt-1.5 sm:w-40">
                  <p className="px-2.5 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Theme
                  </p>
                  {(
                    [
                      { id: 'light', label: 'Light', Icon: Sun },
                      { id: 'dark', label: 'Dark', Icon: Moon },
                      { id: 'system', label: 'System', Icon: Monitor },
                    ] as const
                  ).map(({ id, label, Icon }) => {
                    const active = preference === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          setThemeMenuOpen(false);
                          void setTheme(id as ThemePreference);
                        }}
                        className={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                          active
                            ? 'bg-zinc-100 font-semibold text-zinc-950 dark:bg-zinc-800 dark:text-white'
                            : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{label}</span>
                        </span>
                        {active && (
                          <Check className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="hidden items-center gap-2.5 border-l border-zinc-200 pl-3 md:flex dark:border-zinc-800">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-semibold text-white dark:bg-[#86BC25] dark:text-[#0C0E12]">
                {userInitials}
              </span>
              <div className="max-w-[150px] leading-tight">
                <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {userDisplayName}
                </p>
                <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">{userEmail}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-900 whitespace-nowrap dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </header>

        {/* Main Dashboard Workspace Canvas */}
        <main className="mx-auto w-full max-w-[1280px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="space-y-6">
            {/* Page Title & Live 3-Step Setup Progress Bar */}
            <div className="flex flex-col justify-between gap-4 border-b border-zinc-200 pb-6 lg:flex-row lg:items-end dark:border-zinc-800">
              <div className="space-y-1.5">
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 sm:text-[28px] dark:text-zinc-100">
                  {hasExistingOrgs
                    ? 'Create an additional Slate AI organization'
                    : 'Configure your Slate AI workspace'}
                </h1>
                <p className="max-w-2xl text-sm text-zinc-600 dark:text-zinc-400">
                  Provision your isolated tenant environment right inside the dashboard. You are
                  assigned as organization owner automatically with full access controls.
                </p>
              </div>

              <ol
                aria-label="Onboarding progress"
                className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-zinc-500 dark:text-zinc-400"
              >
                <li className="flex items-center gap-1.5 font-medium text-zinc-900 dark:text-zinc-100">
                  <Check className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                  <span className="font-mono tabular-nums">01.</span>
                  <span>Account type</span>
                </li>
                <li
                  className={`flex items-center gap-1.5 ${
                    stepTwoReady
                      ? 'font-medium text-zinc-900 dark:text-zinc-100'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  {stepTwoReady ? (
                    <Check
                      className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]"
                      aria-hidden="true"
                    />
                  ) : (
                    <span className="font-mono tabular-nums">02.</span>
                  )}
                  <span>Organization & URL</span>
                </li>
                <li className="flex items-center gap-1.5">
                  <span className="font-mono tabular-nums">03.</span>
                  <span>Launch Command Center</span>
                </li>
              </ol>
            </div>

            {/* 12-Column Dashboard Grid: Form (7 cols) + Live Workspace Blueprint (5 cols) */}
            <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
              {/* Left 7 Columns — Main Onboarding Configuration Form */}
              <section className="rounded-xl border border-zinc-200 bg-white p-6 sm:p-8 lg:col-span-7 dark:border-zinc-800 dark:bg-[#11141A]">
                <form onSubmit={handleSubmit} className="space-y-7" noValidate>
                  {error && <FeedbackBanner variant="error" message={error} />}

                  {/* Step 1: Account Structure */}
                  <fieldset className="space-y-3">
                    <legend className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      01. Choose account structure
                    </legend>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Select whether you are working solo or coordinating teams across workspaces.
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setAccountType('individual')}
                        aria-pressed={accountType === 'individual'}
                        className={`flex flex-col items-start gap-2.5 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/60 ${
                          accountType === 'individual'
                            ? 'border-zinc-900 bg-zinc-50 text-zinc-900 dark:border-[#86BC25] dark:bg-[#86BC25]/[0.08] dark:text-zinc-100'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <User
                            className={`h-4 w-4 ${
                              accountType === 'individual'
                                ? 'text-[#4B6E10] dark:text-[#86BC25]'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                            aria-hidden="true"
                          />
                          {accountType === 'individual' && (
                            <Check
                              className="h-4 w-4 text-[#4B6E10] dark:text-[#86BC25]"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Individual
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                            Solo research, private knowledge vault, and personal verification
                            workflows.
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAccountType('business')}
                        aria-pressed={accountType === 'business'}
                        className={`flex flex-col items-start gap-2.5 rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/60 ${
                          accountType === 'business'
                            ? 'border-zinc-900 bg-zinc-50 text-zinc-900 dark:border-[#86BC25] dark:bg-[#86BC25]/[0.08] dark:text-zinc-100'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300 dark:hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <Building2
                            className={`h-4 w-4 ${
                              accountType === 'business'
                                ? 'text-[#4B6E10] dark:text-[#86BC25]'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                            aria-hidden="true"
                          />
                          {accountType === 'business' && (
                            <Check
                              className="h-4 w-4 text-[#4B6E10] dark:text-[#86BC25]"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Business
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                            Multi-workspace teams, member invitations, approval gates, and RBAC.
                          </p>
                        </div>
                      </button>
                    </div>
                  </fieldset>

                  {/* Step 2: Organization Identity & Workspace URL */}
                  <div className="space-y-5 border-t border-zinc-200 pt-6 dark:border-zinc-800">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        02. Organization & Workspace Identity
                      </h2>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        This name and URL identify your tenant across Slate AI modules and team
                        invitations.
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="onboard-org-name"
                        className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
                      >
                        {accountType === 'individual' ? 'Workspace name' : 'Organization name'}
                      </label>
                      <input
                        id="onboard-org-name"
                        type="text"
                        required
                        value={organizationName}
                        onChange={(e) => handleNameChange(e.target.value)}
                        placeholder={
                          accountType === 'individual'
                            ? 'Alex Rivera Research'
                            : 'Acme Intelligence Group'
                        }
                        className="h-11 w-full rounded-lg border border-zinc-300 bg-white px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-[#86BC25]"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="onboard-slug"
                        className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
                      >
                        Workspace URL slug
                      </label>
                      <div className="flex h-11 items-center overflow-hidden rounded-lg border border-zinc-300 bg-white focus-within:border-zinc-900 focus-within:ring-2 focus-within:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-900 dark:focus-within:border-[#86BC25]">
                        <span className="shrink-0 border-r border-zinc-200 bg-zinc-50 px-3.5 font-mono text-xs text-zinc-500 whitespace-nowrap leading-[42px] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400">
                          slateai.dev/w/
                        </span>
                        <input
                          id="onboard-slug"
                          type="text"
                          value={slug}
                          onChange={(e) => handleSlugChange(e.target.value)}
                          placeholder="acme-intelligence"
                          className="h-full w-full bg-transparent px-3 font-mono text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
                        />
                      </div>
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        Lowercase letters, numbers, and hyphens only. A unique suffix is allocated
                        automatically if taken.
                      </p>
                    </div>

                    {accountType === 'business' && (
                      <div className="space-y-2.5">
                        <div className="space-y-1.5">
                          <label
                            htmlFor="onboard-ws-name"
                            className="block text-sm font-medium text-zinc-800 dark:text-zinc-200"
                          >
                            Initial workspace name{' '}
                            <span className="font-normal text-zinc-400">(optional)</span>
                          </label>
                          <input
                            id="onboard-ws-name"
                            type="text"
                            value={workspaceName}
                            onChange={(e) => setWorkspaceName(e.target.value)}
                            placeholder="General"
                            className="h-11 w-full rounded-lg border border-zinc-300 bg-white px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-[#86BC25]/25 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-[#86BC25]"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mr-1 text-xs text-zinc-500 dark:text-zinc-400">
                            Quick presets:
                          </span>
                          {WORKSPACE_PRESETS.map((preset) => {
                            const activePreset = workspaceName.trim() === preset;
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => setWorkspaceName(preset)}
                                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                                  activePreset
                                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-[#86BC25] dark:bg-[#86BC25] dark:text-[#0C0E12]'
                                    : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700'
                                }`}
                              >
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Submit Action */}
                  <div className="flex flex-col-reverse items-stretch justify-between gap-3 border-t border-zinc-200 pt-6 sm:flex-row sm:items-center dark:border-zinc-800">
                    <span className="text-xs text-zinc-500 dark:text-zinc-400">
                      Isolated with PostgreSQL Row Level Security
                    </span>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-zinc-900 px-5 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap dark:bg-[#86BC25] dark:text-[#0C0E12] dark:hover:bg-[#76A81F]"
                    >
                      {submitting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          <span>Creating workspace...</span>
                        </>
                      ) : (
                        <>
                          <span>Create Workspace & Continue</span>
                          <ArrowRight className="h-4 w-4" aria-hidden="true" />
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </section>

              {/* Right 5 Columns — Live Dashboard Workspace Blueprint Preview */}
              <aside className="rounded-xl border border-zinc-200 bg-white p-6 lg:col-span-5 dark:border-zinc-800 dark:bg-[#11141A]">
                <div className="space-y-1">
                  <p className="text-xs font-medium text-[#4B6E10] dark:text-[#86BC25]">
                    Live Provisioning Preview
                  </p>
                  <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Workspace Blueprint
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Review your organization topology before launching Command Center.
                  </p>
                </div>

                {/* Live Summary Table */}
                <dl className="mt-5 divide-y divide-zinc-200/80 border-y border-zinc-200/80 text-xs dark:divide-zinc-800 dark:border-zinc-800">
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">
                      {accountType === 'individual' ? 'Workspace' : 'Organization'}
                    </dt>
                    <dd className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {trimmedName || 'Untitled workspace'}
                    </dd>
                  </div>

                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">Workspace URL</dt>
                    <dd className="truncate font-mono text-[11px] font-medium text-[#4B6E10] dark:text-[#86BC25]">
                      slateai.dev/w/{effectiveSlug || 'your-workspace'}
                    </dd>
                  </div>

                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">Account mode</dt>
                    <dd className="font-medium text-zinc-900 dark:text-zinc-100">
                      {accountType === 'business' ? 'Business Multi-Workspace' : 'Individual Solo'}
                    </dd>
                  </div>

                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">Initial space</dt>
                    <dd className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {accountType === 'business'
                        ? workspaceName.trim() || 'General'
                        : 'Personal Workspace'}
                    </dd>
                  </div>

                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-zinc-500 dark:text-zinc-400">Assigned role</dt>
                    <dd className="font-medium text-zinc-900 dark:text-zinc-100">
                      Owner · Full access
                    </dd>
                  </div>
                </dl>

                {/* Modules Ready Upon Launch */}
                <div className="mt-5">
                  <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Included on launch
                  </h3>
                  <ul className="mt-3 divide-y divide-zinc-100 dark:divide-zinc-800/80">
                    {PROVISIONED_MODULES.map((mod) => (
                      <li key={mod.name} className="flex items-start gap-2.5 py-2.5">
                        <Check
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#4B6E10] dark:text-[#86BC25]"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                            {mod.name}
                          </p>
                          <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                            {mod.detail}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </aside>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
