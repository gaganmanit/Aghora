import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * A titled group of fields inside a form or drawer: small heading, one line of help, then
 * the fields in a responsive grid (`columns` 1 or 2). Sections after the first get a rule.
 */
export function FormSection({
  title,
  description,
  icon: Icon,
  columns = 2,
  className,
  gridClassName,
  children,
}: {
  title: string;
  description?: ReactNode;
  icon?: LucideIcon;
  columns?: 1 | 2;
  className?: string;
  /** Replaces the default column classes of the field grid. */
  gridClassName?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className={cn('min-w-0 border-t border-slate-200 pt-5 first:border-t-0 first:pt-0', className)}>
      <legend className="sr-only">{title}</legend>
      <div className="mb-4 flex items-start gap-2.5">
        {Icon && (
          <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
            <Icon className="size-4" aria-hidden="true" />
          </span>
        )}
        <div>
          <p aria-hidden="true" className="text-sm font-semibold text-slate-900">
            {title}
          </p>
          {description && <p className="mt-0.5 text-label text-slate-500">{description}</p>}
        </div>
      </div>
      <div className={cn('grid gap-4', gridClassName ?? (columns === 2 && 'sm:grid-cols-2'))}>{children}</div>
    </fieldset>
  );
}

/** Submit row at the bottom of a drawer form: sticks to the drawer's bottom edge. */
export function FormActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'sticky bottom-0 z-10 -mx-4 -mb-5 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md md:-mx-6 md:px-6',
        className,
      )}
    >
      {children}
    </div>
  );
}
