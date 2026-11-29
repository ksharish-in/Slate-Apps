/**
 * Reusable single-elevation enterprise dashboard widget container.
 * Uses 1px hairline borders, restrained typography, tabular numerals, and explicit
 * development demo data labeling when displaying seeded demo records.
 */

import React from 'react';

export function DevDemoTag({ label = 'Dev demo' }: { label?: string }) {
  return (
    <span
      title="Development demo data — not production tenant data"
      className="inline-flex items-center rounded-[4px] border border-amber-300/80 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-amber-800 whitespace-nowrap shrink-0 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-300"
    >
      {label}
    </span>
  );
}

export function DashboardWidget({
  title,
  subtitle,
  count,
  action,
  isDemo = false,
  loading = false,
  isEmpty = false,
  emptyTitle,
  emptyMessage,
  emptyAction,
  noPadding = false,
  children,
}: {
  title: string;
  subtitle?: string;
  count?: number;
  action?: React.ReactNode;
  isDemo?: boolean;
  loading?: boolean;
  isEmpty?: boolean;
  emptyTitle?: string;
  emptyMessage?: string;
  emptyAction?: React.ReactNode;
  noPadding?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <section className="flex flex-col rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
      <header className="flex items-start justify-between gap-3 border-b border-zinc-200/80 px-5 py-3.5 dark:border-zinc-800/90">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-[14px] font-semibold tracking-tight text-zinc-950 dark:text-zinc-100">
              {title}
            </h2>
            {typeof count === 'number' && (
              <span className="font-mono text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                {count}
              </span>
            )}
            {isDemo && <DevDemoTag />}
          </div>
          {subtitle && (
            <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">{subtitle}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </header>

      <div className={noPadding ? 'flex-1' : 'flex-1 p-5'}>
        {loading ? (
          <div className="space-y-3 py-2" aria-busy="true" aria-label={`Loading ${title}`}>
            <div className="h-3.5 w-2/3 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-3.5 w-full animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
            <div className="h-3.5 w-5/6 animate-pulse rounded bg-zinc-100 dark:bg-zinc-800" />
          </div>
        ) : isEmpty ? (
          <div className="py-6 text-center">
            <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
              {emptyTitle ?? 'No records yet'}
            </p>
            {emptyMessage && (
              <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {emptyMessage}
              </p>
            )}
            {emptyAction && <div className="mt-4 flex justify-center">{emptyAction}</div>}
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
