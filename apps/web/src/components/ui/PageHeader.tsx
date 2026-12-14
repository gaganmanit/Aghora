import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Page title row: title (h1), description, actions on the right; `tabs` render underneath
 * on the same border line.
 */
export function PageHeader({
  title,
  description,
  actions,
  tabs,
  eyebrow,
  badge,
  meta,
  flush = false,
  className,
}: {
  title: ReactNode;
  /** Shown beside the title, outside the heading (e.g. a status pill). */
  badge?: ReactNode;
  /** A muted line of facts under the title (instead of, or after, the description). */
  meta?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  /** Small line above the title (e.g. a breadcrumb or back link). */
  eyebrow?: ReactNode;
  /** No bottom margin (the parent spaces its children). */
  flush?: boolean;
  className?: string;
}) {
  return (
    <div className={cn(!flush && 'mb-5 md:mb-6', className)}>
      {eyebrow && <div className="mb-2 text-sm text-slate-500">{eyebrow}</div>}
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-[22px] leading-8 font-semibold tracking-tight text-slate-900 md:text-2xl">{title}</h1>
            {badge}
          </div>
          {description && <p className="mt-1 text-sm text-slate-500 md:text-[15px]">{description}</p>}
          {meta && <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-500">{meta}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {tabs && <div className="mt-4">{tabs}</div>}
    </div>
  );
}
