import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

export interface DetailItem {
  label: string;
  value: ReactNode;
  /** Small muted second line (e.g. a GSTIN under a party). */
  sub?: ReactNode;
  icon?: LucideIcon;
  /** Span the full width (long text such as notes). */
  wide?: boolean;
}

/**
 * Key facts of a document as a grid of label/value cells (a `<dl>`), hairline-separated.
 * Use inside a Card with `flush`.
 */
export function DetailList({ items, columns = 3, className }: { items: (DetailItem | false | null | undefined | '')[]; columns?: 2 | 3 | 4; className?: string }) {
  const shown = items.filter(Boolean) as DetailItem[];
  const cols = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-2 lg:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-4' }[columns];
  return (
    // Each cell draws its right and bottom rule; the wrapper clips the outer ones.
    <div className={cn('overflow-hidden', className)}>
    <dl className={cn('-mr-px -mb-px grid grid-cols-1', cols)}>
      {shown.map((it) => (
        <div key={it.label} className={cn('min-w-0 border-r border-b border-slate-100 px-4 py-3.5 md:px-5', it.wide && 'sm:col-span-full')}>
          <dt className="flex items-center gap-1.5 text-label font-medium text-slate-500">
            {it.icon && <it.icon className="size-3.5 text-slate-400" aria-hidden="true" />}
            {it.label}
          </dt>
          <dd className="mt-1 text-sm font-medium break-words text-slate-900 md:text-[15px]">{it.value}</dd>
          {it.sub && <dd className="mt-0.5 text-label text-slate-500">{it.sub}</dd>}
        </div>
      ))}
    </dl>
    </div>
  );
}
