import type { LucideIcon } from 'lucide-react';
import { Inbox } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

/** Friendly "nothing here" block: icon in a soft circle, title, one line, optional action. */
export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  compact = false,
  bordered = false,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  /** Draw its own card (when not already inside one). */
  bordered?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center',
        compact ? 'px-4 py-8' : 'px-6 py-14',
        bordered && 'rounded-xl border border-slate-200 bg-white shadow-card',
        className,
      )}
    >
      <div className="relative mb-4">
        <div className="flex size-12 items-center justify-center rounded-full bg-slate-100 ring-8 ring-slate-50">
          <Icon className="size-5 text-slate-500" aria-hidden="true" strokeWidth={1.75} />
        </div>
      </div>
      <p className="text-[15px] font-semibold text-slate-900">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-slate-500">{description}</p>}
      {action && <div className="mt-5 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
