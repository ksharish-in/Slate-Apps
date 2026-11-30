/**
 * Unified Enterprise SaaS Header for Slate AI.
 * Includes:
 * - Organization switcher
 * - Workspace switcher
 * - Global search (live Supabase tenant search + route jump, Cmd/Ctrl+K)
 * - Notifications dropdown (backed by Supabase user_notifications)
 * - Theme selector (Light / Dark / System synced with Supabase user_preferences)
 * - User profile dropdown
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Building2,
  Check,
  ChevronDown,
  FolderKanban,
  Loader2,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Plus,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import {
  APP_NAVIGATION,
  canAccessNavItem,
} from '../../../lib/supabase/navigation';
import type { TableRow, ThemePreference } from '../../../lib/supabase/types';
import type { GlobalSearchResultItem } from '../../../server/command-center';
import type {
  SessionOrganizationSummary,
  SessionWorkspaceSummary,
} from '../../../server/session-context';
import { useTheme } from '../../contexts/ThemeContext';
import { slateApi } from '../../lib/api';
import { SlateBrandIcon, SlateWordmark } from '../auth/AuthLayout';
import { formatRelativeTime } from '../widgets/CommandCenterWidgets';

type DropdownKey = 'org' | 'workspace' | 'notifications' | 'theme' | 'profile' | null;

export function AppHeader({
  user,
  organizations,
  activeOrganization,
  workspaces,
  activeWorkspace,
  permissions,
  notifications,
  switchingContext,
  onOpenMobileMenu,
  onSwitchOrganization,
  onSwitchWorkspace,
  onMarkNotificationRead,
  onNavigate,
  onLogout,
}: {
  user: { id: string; email: string; fullName: string | null };
  organizations: SessionOrganizationSummary[];
  activeOrganization: SessionOrganizationSummary;
  workspaces: SessionWorkspaceSummary[];
  activeWorkspace: SessionWorkspaceSummary | null;
  permissions: ReadonlyArray<string>;
  notifications: TableRow<'user_notifications'>[];
  switchingContext: boolean;
  onOpenMobileMenu: () => void;
  onSwitchOrganization: (orgId: string) => Promise<void>;
  onSwitchWorkspace: (workspaceId: string) => Promise<void>;
  onMarkNotificationRead: (notificationId: string) => Promise<void>;
  onNavigate: (path: string) => void;
  onLogout: () => Promise<void>;
}) {
  const { preference, setTheme } = useTheme();
  const [openMenu, setOpenMenu] = useState<DropdownKey>(null);

  // Global search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<GlobalSearchResultItem[]>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read_at).length,
    [notifications],
  );

  // Close menus on outside click or Escape
  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(event.target as Node)) {
        setOpenMenu(null);
        setSearchOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu(null);
        setSearchOpen(false);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpenMenu(null);
        setSearchOpen(true);
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Debounced tenant-scoped search against Supabase
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await slateApi.searchWorkspace(
          activeOrganization.id,
          trimmed,
          activeWorkspace?.id ?? null,
        );
        if (!cancelled) {
          setSearchResults(res.results);
        }
      } catch {
        if (!cancelled) {
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, activeOrganization.id, activeWorkspace?.id]);

  // Matching navigation routes for instant jump
  const matchingRoutes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return APP_NAVIGATION.filter(
      (item) =>
        canAccessNavItem(item, permissions) &&
        (item.label.toLowerCase().includes(q) || item.description.toLowerCase().includes(q)),
    ).slice(0, 4);
  }, [searchQuery, permissions]);

  const initials = useMemo(() => {
    const source = user.fullName?.trim() || user.email;
    const parts = source.split(/[\s@]+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return source.slice(0, 2).toUpperCase();
  }, [user.fullName, user.email]);

  const ThemeIcon = preference === 'dark' ? Moon : preference === 'light' ? Sun : Monitor;

  const toggleMenu = (key: DropdownKey) => {
    setSearchOpen(false);
    setOpenMenu((curr) => (curr === key ? null : key));
  };

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-20 flex h-[60px] items-center justify-between gap-3 border-b border-zinc-200 bg-white/95 px-4 backdrop-blur-sm dark:border-zinc-800 dark:bg-[#0E1116]/95 sm:px-6"
    >
      {/* Left: Mobile drawer trigger + Organization & Workspace Switchers */}
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 text-zinc-700 hover:bg-zinc-100 lg:hidden dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          aria-label="Open navigation menu"
        >
          <Menu className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/command-center')}
          className="inline-flex items-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86BC25]/60 lg:hidden"
          aria-label="Go to Slate AI Command Center"
        >
          <span className="sm:hidden">
            <SlateBrandIcon size={30} className="rounded-md" />
          </span>
          <span className="hidden sm:inline-flex">
            <SlateWordmark size="sm" />
          </span>
        </button>

        {/* Organization Switcher */}
        <div className="relative">
          <button
            type="button"
            disabled={switchingContext}
            onClick={() => toggleMenu('org')}
            aria-expanded={openMenu === 'org'}
            aria-label="Switch organization"
            className="inline-flex h-8 max-w-[170px] items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 disabled:opacity-60 whitespace-nowrap dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800 sm:max-w-[210px]"
          >
            <Building2 className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
            <span className="truncate">{activeOrganization.name}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
          </button>

          {openMenu === 'org' && (
            <div className="absolute left-0 mt-1.5 w-64 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-800 dark:bg-[#13161B]">
              <p className="px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Organizations
              </p>
              <div className="max-h-56 overflow-y-auto space-y-0.5">
                {organizations.map((org) => {
                  const isActive = org.id === activeOrganization.id;
                  return (
                    <button
                      key={org.id}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        if (!isActive) void onSwitchOrganization(org.id);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                        isActive
                          ? 'bg-zinc-100 font-semibold text-zinc-950 dark:bg-zinc-800 dark:text-white'
                          : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate">{org.name}</p>
                        <p className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
                          {org.roleName}
                        </p>
                      </div>
                      {isActive && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 border-t border-zinc-200 pt-1 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onNavigate('/onboarding');
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60"
                >
                  <Plus className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                  <span>Create organization</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <span className="hidden text-zinc-300 dark:text-zinc-700 sm:inline" aria-hidden="true">
          /
        </span>

        {/* Workspace Switcher */}
        <div className="relative">
          <button
            type="button"
            disabled={switchingContext || workspaces.length === 0}
            onClick={() => toggleMenu('workspace')}
            aria-expanded={openMenu === 'workspace'}
            aria-label="Switch workspace"
            className="inline-flex h-8 max-w-[155px] items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 disabled:opacity-60 whitespace-nowrap dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800 sm:max-w-[200px]"
          >
            <FolderKanban className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
            <span className="truncate">{activeWorkspace?.name ?? 'Workspace'}</span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
          </button>

          {openMenu === 'workspace' && (
            <div className="absolute left-0 mt-1.5 w-60 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-800 dark:bg-[#13161B]">
              <p className="px-2.5 py-1.5 font-mono text-[10px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Workspaces
              </p>
              <div className="max-h-56 overflow-y-auto space-y-0.5">
                {workspaces.map((ws) => {
                  const isActive = ws.id === activeWorkspace?.id;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        if (!isActive) void onSwitchWorkspace(ws.id);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                        isActive
                          ? 'bg-zinc-100 font-semibold text-zinc-950 dark:bg-zinc-800 dark:text-white'
                          : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60'
                      }`}
                    >
                      <span className="truncate">{ws.name}</span>
                      {isActive && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#4B6E10] dark:text-[#86BC25]" aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-1 border-t border-zinc-200 pt-1 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onNavigate('/command-center/settings');
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60"
                >
                  <Settings className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                  <span>Manage workspaces</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Center: Global Search */}
      <div className="relative hidden flex-1 max-w-md md:block">
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400"
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onFocus={() => {
              setOpenMenu(null);
              setSearchOpen(true);
            }}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchOpen(true);
            }}
            placeholder="Search documents, alerts, workflows, modules..."
            aria-label="Global workspace search"
            className="h-8 w-full rounded-md border border-zinc-200 bg-zinc-50/80 pl-8 pr-14 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-[#86BC25] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#86BC25]/20 dark:border-zinc-800 dark:bg-zinc-900/80 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:bg-zinc-950"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchResults([]);
              }}
              aria-label="Clear search"
              className="absolute right-2 rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 hidden rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 lg:inline-block dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-500">
              ⌘K
            </kbd>
          )}
        </div>

        {searchOpen && (searchQuery.trim().length > 0 || matchingRoutes.length > 0) && (
          <div className="absolute left-0 right-0 mt-1.5 max-h-96 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-2 shadow-lg dark:border-zinc-800 dark:bg-[#13161B]">
            {matchingRoutes.length > 0 && (
              <div className="mb-2">
                <p className="px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Navigation
                </p>
                {matchingRoutes.map((route) => (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      setSearchQuery('');
                      onNavigate(route.path);
                    }}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs hover:bg-zinc-50 dark:hover:bg-zinc-800/70"
                  >
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {route.label}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">{route.path}</span>
                  </button>
                ))}
              </div>
            )}

            <div>
              <p className="px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Workspace records
              </p>
              {searching ? (
                <div className="flex items-center gap-2 px-2.5 py-3 text-xs text-zinc-500 dark:text-zinc-400">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  <span>Searching tenant workspace...</span>
                </div>
              ) : searchQuery.trim().length < 2 ? (
                <p className="px-2.5 py-2 text-xs text-zinc-500 dark:text-zinc-400">
                  Type at least 2 characters to search documents, alerts, workflows, and tasks.
                </p>
              ) : searchResults.length === 0 ? (
                <p className="px-2.5 py-3 text-xs text-zinc-500 dark:text-zinc-400">
                  No records matched &ldquo;{searchQuery.trim()}&rdquo; in this workspace.
                </p>
              ) : (
                searchResults.map((res) => (
                  <button
                    key={`${res.type}-${res.id}`}
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      setSearchQuery('');
                      onNavigate(res.targetPath);
                    }}
                    className="flex w-full items-start justify-between gap-2 rounded-md px-2.5 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/70"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {res.title}
                      </p>
                      <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                        {res.subtitle}
                      </p>
                    </div>
                    <span className="font-mono text-[10px] uppercase text-zinc-400 shrink-0">
                      {res.type}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right: Ask Slate Quick-Launch, Notifications, Theme Selector, User Profile */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            setOpenMenu(null);
            setSearchOpen(false);
            onNavigate('/command-center/ask');
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#86BC25]/45 bg-[#86BC25]/10 px-2.5 text-xs font-semibold text-[#3F5D0D] transition-colors hover:bg-[#86BC25]/20 whitespace-nowrap dark:border-[#86BC25]/40 dark:bg-[#86BC25]/15 dark:text-[#A4D844] dark:hover:bg-[#86BC25]/25"
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">Ask Slate</span>
        </button>

        {/* Notifications */}
        <div className="relative">
          <button
            type="button"
            onClick={() => toggleMenu('notifications')}
            aria-expanded={openMenu === 'notifications'}
            aria-label="Notifications"
            className="relative inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            {unreadCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-[4px] bg-[#86BC25] px-1 font-mono text-[10px] font-bold text-[#0A0C0F] tabular-nums">
                {unreadCount}
              </span>
            )}
          </button>

          {openMenu === 'notifications' && (
            <div className="absolute right-0 mt-1.5 w-80 rounded-lg border border-zinc-200 bg-white shadow-lg dark:border-zinc-800 dark:bg-[#13161B]">
              <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
                <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-100">
                  Notifications
                </span>
                <span className="font-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                  {unreadCount} unread
                </span>
              </div>

              <div className="max-h-80 overflow-y-auto divide-y divide-zinc-200/80 dark:divide-zinc-800">
                {notifications.length === 0 ? (
                  <p className="px-4 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
                    No notifications for this organization yet.
                  </p>
                ) : (
                  notifications.map((n) => {
                    const isUnread = !n.read_at;
                    return (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          setOpenMenu(null);
                          if (isUnread) void onMarkNotificationRead(n.id);
                          const moduleRoutes: Record<string, string> = {
                            vault: '/command-center/vault',
                            scout: '/command-center/scout',
                            signal: '/command-center/signal',
                            pulse: '/command-center/pulse',
                            flow: '/command-center/flow',
                            verify: '/command-center/approvals',
                            tasks: '/command-center/tasks',
                          };
                          const target = moduleRoutes[n.module];
                          if (target) onNavigate(target);
                        }}
                        className={`flex w-full flex-col gap-1 px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60 ${
                          isUnread ? 'bg-zinc-50/60 dark:bg-zinc-900/60' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`text-xs ${
                              isUnread
                                ? 'font-semibold text-zinc-950 dark:text-zinc-50'
                                : 'font-medium text-zinc-700 dark:text-zinc-300'
                            }`}
                          >
                            {n.title}
                          </span>
                          <span className="font-mono text-[10px] text-zinc-400 tabular-nums shrink-0">
                            {formatRelativeTime(n.created_at)}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                          {n.body}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* Theme Selector */}
        <div className="relative">
          <button
            type="button"
            onClick={() => toggleMenu('theme')}
            aria-expanded={openMenu === 'theme'}
            aria-label="Theme selector"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <ThemeIcon className="h-4 w-4" aria-hidden="true" />
          </button>

          {openMenu === 'theme' && (
            <div className="absolute right-0 mt-1.5 w-40 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-800 dark:bg-[#13161B]">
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
                      setOpenMenu(null);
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

        {/* User Profile */}
        <div className="relative">
          <button
            type="button"
            onClick={() => toggleMenu('profile')}
            aria-expanded={openMenu === 'profile'}
            aria-label="User profile menu"
            className="inline-flex h-8 items-center gap-2 rounded-md border border-zinc-200 bg-white pl-1.5 pr-2 text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            <span className="flex h-5 w-5 items-center justify-center rounded bg-[#0C0E12] font-mono text-[10px] font-semibold text-[#86BC25]">
              {initials}
            </span>
            <span className="hidden max-w-[110px] truncate sm:inline">
              {user.fullName || user.email}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
          </button>

          {openMenu === 'profile' && (
            <div className="absolute right-0 mt-1.5 w-60 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-800 dark:bg-[#13161B]">
              <div className="border-b border-zinc-200 px-2.5 py-2 dark:border-zinc-800">
                <p className="truncate text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                  {user.fullName || 'Slate AI User'}
                </p>
                <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  {user.email}
                </p>
                <p className="mt-1 font-mono text-[10px] uppercase text-[#4B6E10] dark:text-[#86BC25]">
                  {activeOrganization.roleName} · {activeOrganization.name}
                </p>
              </div>
              <div className="pt-1 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    onNavigate('/command-center/settings');
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-800/60"
                >
                  <Settings className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                  <span>Workspace &amp; member settings</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpenMenu(null);
                    void onLogout();
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50/70 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sign out</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
