import type { ReactNode } from 'react';
import { cn } from './cn';

export interface TotalsRow {
  label: string;
  value: string;
  /** The figure the document is about (grand total, payable): larger, bold, ruled above. */
  emphasis?: boolean;
  /** A subtotal: semibold. */
  strong?: boolean;
  /** A deduction (shown in red). */
  negative?: boolean;
  /** Muted helper line (e.g. round off). */
  muted?: boolean;
  /** A hairline above the row (a subtotal after its parts). */
  rule?: boolean;
}

/**
 * Right-aligned totals block of a bill or invoice. Each label is a `<dt>` whose next sibling
 * `<dd>` holds the amount. `label` names the region for screen readers.
 */
export function TotalsPanel({
  label,
  rows,
  live = false,
  footer,
  className,
}: {
  label: string;
  rows: TotalsRow[];
  live?: boolean;
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={label} aria-live={live ? 'polite' : undefined} className={cn('w-full rounded-xl border border-slate-200 bg-slate-50/70 md:max-w-sm', className)}>
      <dl className="px-4 py-3 text-sm tabular-nums md:px-5">
        {rows.map((r) => (
          <div
            key={r.label}
            className={cn(
              'flex items-baseline justify-between gap-6 py-1',
              r.rule && 'mt-1 border-t border-slate-200 pt-2',
              r.emphasis && 'mt-2 border-t border-slate-300 pt-3',
            )}
          >
            <dt className={cn('text-slate-600', r.strong && 'font-semibold text-slate-900', r.muted && 'text-slate-500', r.emphasis && 'text-[15px] font-semibold text-slate-900')}>
              {r.label}
            </dt>
            <dd
              className={cn(
                'text-right text-slate-900',
                r.strong && 'font-semibold',
                r.muted && 'text-slate-500',
                r.negative && 'text-red-700',
                r.emphasis && 'text-lg font-semibold tracking-tight',
              )}
            >
              {r.value}
            </dd>
          </div>
        ))}
      </dl>
      {footer && <div className="border-t border-slate-200 px-4 py-2.5 text-label text-slate-600 md:px-5">{footer}</div>}
    </section>
  );
}
