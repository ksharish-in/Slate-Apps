/**
 * Near-black (#0C0E12) Enterprise Navigation Sidebar for Slate AI.
 * Renders all 9 Primary navigation items and all 5 Secondary navigation items
 * with consistent Lucide icons, #86BC25 active accent, and mobile slide-over support.
 */

import React from 'react';
import {
  Activity,
  BarChart3,
  Bot,
  CheckSquare,
  Compass,
  CreditCard,
  Database,
  FileBarChart2,
  GitBranch,
  LayoutDashboard,
  Lock,
  Plug,
  Radio,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import {
  BILLING_NAV_ITEM,
  canAccessNavItem,
  PLATFORM_ADMIN_NAV_ITEM,
  PRIMARY_NAV_ITEMS,
  SECONDARY_NAV_ITEMS,
  type AppSectionId,
  type NavRouteItem,
} from '../../../lib/supabase/navigation';
import { SlateBrandIcon, SlateWordmark } from '../auth/AuthLayout';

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
  billing: CreditCard,
  'platform-admin': ShieldAlert,
};

function NavItemButton({
  item,
  active,
  allowed,
  count,
  onSelect,
}: {
  item: NavRouteItem;
  active: boolean;
  allowed: boolean;
  count?: number;
  onSelect: (path: string) => void;
}) {
  const Icon = SECTION_ICONS[item.id] ?? BarChart3;

  return (
    <button
      type="button"
      onClick={() => onSelect(item.path)}
      aria-current={active ? 'page' : undefined}
      title={allowed ? item.label : `${item.label} — requires ${item.requiredPermission}`}
      className={`group relative flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-[13px] font-medium transition-colors ${
        active
          ? 'bg-white/[0.08] text-white'
          : allowed
            ? 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100'
            : 'text-zinc-600 hover:bg-white/[0.03] hover:text-zinc-400'
      }`}
    >
      {active && (
        <span
          aria-hidden="true"
          className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r bg-[#86BC25]"
        />
      )}

      <span className="flex min-w-0 items-center gap-2.5">
        <Icon
          className={`h-4 w-4 shrink-0 transition-colors ${
            active
              ? 'text-[#86BC25]'
              : allowed
                ? 'text-zinc-500 group-hover:text-zinc-300'
                : 'text-zinc-600'
          }`}
          aria-hidden="true"
        />
        <span className="truncate">{item.label}</span>
      </span>

      <span className="flex items-center gap-1.5 shrink-0">
        {!allowed && <Lock className="h-3 w-3 text-zinc-600" aria-hidden="true" />}
        {allowed && typeof count === 'number' && count > 0 && (
          <span
            className={`font-mono text-[11px] tabular-nums ${
              active ? 'text-[#86BC25]' : 'text-zinc-500'
            }`}
          >
            {count}
          </span>
        )}
      </span>
    </button>
  );
}

export function AppSidebar({
  activeSectionId,
  permissions,
  isPlatformAdmin = false,
  counts,
  mobileOpen,
  onCloseMobile,
  onNavigate,
}: {
  activeSectionId: AppSectionId;
  permissions: ReadonlyArray<string>;
  isPlatformAdmin?: boolean;
  counts?: Partial<Record<AppSectionId, number>>;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNavigate: (path: string) => void;
}) {
  const handleSelect = (path: string) => {
    onNavigate(path);
    onCloseMobile();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#0C0E12] text-zinc-200 border-r border-white/[0.08]">
      {/* Brand Bar */}
      <div className="flex h-[68px] items-center justify-between border-b border-white/[0.08] px-4 shrink-0">
        <button
          type="button"
          onClick={() => handleSelect('/command-center')}
          className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/60"
        >
          <SlateWordmark dark size="md" />
        </button>
        <button
          type="button"
          onClick={onCloseMobile}
          className="rounded-md p-1.5 text-zinc-400 hover:bg-white/[0.06] hover:text-white lg:hidden"
          aria-label="Close navigation menu"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Navigation Regions */}
      <nav aria-label="Primary application navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div className="space-y-0.5">
          <p className="px-3 pb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            Intelligence
          </p>
          {PRIMARY_NAV_ITEMS.map((item) => (
            <NavItemButton
              key={item.id}
              item={item}
              active={item.id === activeSectionId}
              allowed={canAccessNavItem(item, permissions)}
              count={counts?.[item.id]}
              onSelect={handleSelect}
            />
          ))}
        </div>

        <div className="space-y-0.5 border-t border-white/[0.08] pt-5">
          <p className="px-3 pb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500">
            Operations
          </p>
          {SECONDARY_NAV_ITEMS.map((item) => (
            <NavItemButton
              key={item.id}
              item={item}
              active={item.id === activeSectionId}
              allowed={canAccessNavItem(item, permissions)}
              count={counts?.[item.id]}
              onSelect={handleSelect}
            />
          ))}
          <NavItemButton
            item={BILLING_NAV_ITEM}
            active={activeSectionId === 'billing'}
            allowed={canAccessNavItem(BILLING_NAV_ITEM, permissions)}
            onSelect={handleSelect}
          />
        </div>

        {isPlatformAdmin && (
          <div className="space-y-0.5 border-t border-white/[0.08] pt-5">
            <p className="px-3 pb-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500">
              Platform
            </p>
            <NavItemButton
              item={PLATFORM_ADMIN_NAV_ITEM}
              active={activeSectionId === 'platform-admin'}
              allowed={canAccessNavItem(PLATFORM_ADMIN_NAV_ITEM, permissions, {
                isPlatformAdmin,
              })}
              onSelect={handleSelect}
            />
          </div>
        )}
      </nav>

      {/* Compact Footer */}
      <div className="border-t border-white/[0.08] px-4 py-3 text-[11px] text-zinc-500 shrink-0">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-2">
            <SlateBrandIcon size={22} className="rounded-[5px]" />
            <span>Slate AI Platform</span>
          </span>
          <span className="font-mono text-[10px] text-zinc-600">RLS Active</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Fixed Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-64 lg:flex-col">
        {sidebarContent}
      </aside>

      {/* Mobile / Tablet Slide-over Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 z-50 w-64 max-w-[82vw] shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
