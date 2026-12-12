import type { ReactNode } from 'react';
import { cn } from './cn';

export type BadgeTone = 'slate' | 'blue' | 'green' | 'amber' | 'red' | 'violet';

/** Soft background + emphasis text; contrast checked against WCAG AA (≥ 4.5:1). */
const TONES: Record<BadgeTone, { pill: string; dot: string }> = {
  slate: { pill: 'bg-slate-100 text-slate-700 ring-slate-500/15', dot: 'bg-slate-400' },
  blue: { pill: 'bg-blue-50 text-blue-700 ring-blue-600/15', dot: 'bg-blue-500' },
  green: { pill: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20', dot: 'bg-emerald-500' },
  amber: { pill: 'bg-amber-50 text-amber-800 ring-amber-600/20', dot: 'bg-amber-500' },
  red: { pill: 'bg-red-50 text-red-700 ring-red-600/15', dot: 'bg-red-500' },
  violet: { pill: 'bg-violet-50 text-violet-700 ring-violet-600/15', dot: 'bg-violet-500' },
};

export function Badge({
  tone = 'slate',
  dot = false,
  size = 'md',
  className,
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  children: ReactNode;
}) {
  const t = TONES[tone];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full font-medium whitespace-nowrap ring-1 ring-inset',
        size === 'sm' ? 'px-2 py-px text-micro' : 'px-2 py-0.5 text-xs',
        t.pill,
        className,
      )}
    >
      {dot && <span aria-hidden="true" className={cn('size-1.5 rounded-full', t.dot)} />}
      {children}
    </span>
  );
}

/** Small count bubble (e.g. pending approvals in the nav). */
export function CountBadge({ count, tone = 'blue', className }: { count: number; tone?: 'blue' | 'amber' | 'slate'; className?: string }) {
  const tones = { blue: 'bg-blue-500 text-white', amber: 'bg-amber-400 text-slate-950', slate: 'bg-slate-700 text-slate-100' };
  return (
    <span className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-micro font-semibold tabular-nums', tones[tone], className)}>
      {count > 99 ? '99+' : count}
    </span>
  );
}
