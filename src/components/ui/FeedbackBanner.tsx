/**
 * High-contrast, single-elevation validation & feedback banner.
 * Uses crisp all-around border, clear semantic color surface, explicit icon, and auto-scrolls
 * into view when validation errors or confirmations appear so users never miss feedback.
 */

import React, { useEffect, useRef } from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';

export type FeedbackVariant = 'error' | 'success' | 'info' | 'warning';

const LIGHT_VARIANT_STYLES: Record<
  FeedbackVariant,
  { container: string; titleColor: string; icon: React.ComponentType<{ className?: string }>; iconColor: string }
> = {
  error: {
    container: 'bg-red-50 border-red-300 text-red-900',
    titleColor: 'text-red-950',
    icon: AlertCircle,
    iconColor: 'text-red-600',
  },
  success: {
    container: 'bg-emerald-50 border-emerald-300 text-emerald-950',
    titleColor: 'text-emerald-950',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600',
  },
  warning: {
    container: 'bg-amber-50 border-amber-300 text-amber-950',
    titleColor: 'text-amber-950',
    icon: TriangleAlert,
    iconColor: 'text-amber-600',
  },
  info: {
    container: 'bg-sky-50 border-sky-300 text-sky-950',
    titleColor: 'text-sky-950',
    icon: Info,
    iconColor: 'text-sky-600',
  },
};

const AUTO_VARIANT_STYLES: Record<
  FeedbackVariant,
  { container: string; titleColor: string; icon: React.ComponentType<{ className?: string }>; iconColor: string }
> = {
  error: {
    container:
      'bg-red-50 border-red-300 text-red-900 dark:bg-red-950/90 dark:border-red-700/80 dark:text-red-100',
    titleColor: 'text-red-950 dark:text-red-50',
    icon: AlertCircle,
    iconColor: 'text-red-600 dark:text-red-400',
  },
  success: {
    container:
      'bg-emerald-50 border-emerald-300 text-emerald-950 dark:bg-emerald-950/90 dark:border-emerald-700/80 dark:text-emerald-100',
    titleColor: 'text-emerald-950 dark:text-emerald-50',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600 dark:text-[#86BC25]',
  },
  warning: {
    container:
      'bg-amber-50 border-amber-300 text-amber-950 dark:bg-amber-950/90 dark:border-amber-700/80 dark:text-amber-100',
    titleColor: 'text-amber-950 dark:text-amber-50',
    icon: TriangleAlert,
    iconColor: 'text-amber-600 dark:text-amber-400',
  },
  info: {
    container:
      'bg-sky-50 border-sky-300 text-sky-950 dark:bg-sky-950/85 dark:border-sky-800/80 dark:text-sky-100',
    titleColor: 'text-sky-950 dark:text-sky-50',
    icon: Info,
    iconColor: 'text-sky-600 dark:text-sky-400',
  },
};

export function FeedbackBanner({
  variant,
  title,
  message,
  action,
  surface = 'auto',
  autoScroll = true,
}: {
  variant: FeedbackVariant;
  title?: string;
  message: string;
  action?: React.ReactNode;
  /** Use 'light' on light-only cards (such as auth forms) so dark theme classes never wash out contrast. */
  surface?: 'auto' | 'light';
  autoScroll?: boolean;
}) {
  const bannerRef = useRef<HTMLDivElement | null>(null);
  const style = surface === 'light' ? LIGHT_VARIANT_STYLES[variant] : AUTO_VARIANT_STYLES[variant];
  const Icon = style.icon;

  useEffect(() => {
    if (!autoScroll || (variant !== 'error' && variant !== 'success')) return;
    bannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [autoScroll, variant, message]);

  return (
    <div
      ref={bannerRef}
      role={variant === 'error' ? 'alert' : 'status'}
      aria-live={variant === 'error' ? 'assertive' : 'polite'}
      className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-sm leading-snug shadow-xs ${style.container}`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconColor}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        {title && <p className={`text-sm font-semibold ${style.titleColor}`}>{title}</p>}
        <p className="text-[13px] font-medium leading-relaxed">{message}</p>
        {action && <div className="pt-1.5">{action}</div>}
      </div>
    </div>
  );
}
