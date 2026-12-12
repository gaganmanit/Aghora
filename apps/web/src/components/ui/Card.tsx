import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

/**
 * White surface with a hairline border. Give `title` (and optionally `description`,
 * `actions`) for a header row, `footer` for a footer bar. `flush` drops the body padding
 * (tables, lists that run edge to edge).
 */
export function Card({
  title,
  description,
  actions,
  footer,
  flush = false,
  className,
  bodyClassName,
  children,
  titleId,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, 'title'> & {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  bodyClassName?: string;
  titleId?: string;
}) {
  return (
    <section className={cn('overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card', className)} {...rest}>
      {(title || actions) && (
        <CardHeader title={title} description={description} actions={actions} titleId={titleId} />
      )}
      <div className={cn(!flush && 'p-4 md:p-5', bodyClassName)}>{children}</div>
      {footer && <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-3 md:px-5">{footer}</div>}
    </section>
  );
}

export function CardHeader({
  title,
  description,
  actions,
  titleId,
  className,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  titleId?: string;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-x-3 gap-y-2 border-b border-slate-200 px-4 py-3.5 md:px-5', className)}>
      <div className="min-w-0 flex-[1_1_12rem]">
        {title && (
          <h2 id={titleId} className="text-base font-semibold text-slate-900">
            {title}
          </h2>
        )}
        {description && <p className="mt-0.5 text-label text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
