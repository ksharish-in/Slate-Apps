/**
 * Clean, single-elevation feedback alert component.
 * Uses subtle all-around hairline border + explicit icon and prose (never thick left stripes or hue-only cues).
 */

import React from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from 'lucide-react';

export type FeedbackVariant = 'error' | 'success' | 'info' | 'warning';

const VARIANT_STYLES: Record<
  FeedbackVariant,
  { container: string; icon: React.ComponentType<{ className?: string }>; iconColor: string }
> = {
  error: {
    container:
      'bg-red-50/80 border-red-200 text-red-900 dark:bg-red-950/35 dark:border-red-900/60 dark:text-red-200',
    icon: AlertCircle,
    iconColor: 'text-red-600 dark:text-red-400',
  },
  success: {
    container:
      'bg-emerald-50/80 border-emerald-200 text-emerald-950 dark:bg-emerald-950/30 dark:border-emerald-900/60 dark:text-emerald-200',
    icon: CheckCircle2,
    iconColor: 'text-emerald-600 dark:text-[#86BC25]',
  },
  warning: {
    container:
      'bg-amber-50/80 border-amber-200 text-amber-950 dark:bg-amber-950/35 dark:border-amber-900/60 dark:text-amber-200',
    icon: TriangleAlert,
    iconColor: 'text-amber-600 dark:text-amber-400',
  },
  info: {
    container:
      'bg-slate-50 border-slate-200 text-slate-800 dark:bg-zinc-900 dark:border-zinc-800 dark:text-zinc-200',
    icon: Info,
    iconColor: 'text-slate-600 dark:text-zinc-400',
  },
};

export function FeedbackBanner({
  variant,
  title,
  message,
  action,
}: {
  variant: FeedbackVariant;
  title?: string;
  message: string;
  action?: React.ReactNode;
}) {
  const style = VARIANT_STYLES[variant];
  const Icon = style.icon;

  return (
    <div
      role={variant === 'error' ? 'alert' : 'status'}
      className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm leading-relaxed ${style.container}`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${style.iconColor}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        {title && <p className="font-medium">{title}</p>}
        <p className="text-sm opacity-90">{message}</p>
        {action && <div className="pt-1.5">{action}</div>}
      </div>
    </div>
  );
}
