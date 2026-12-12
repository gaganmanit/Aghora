import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';
import { Skeleton } from './Skeleton';

const TONES = {
  blue: 'bg-blue-50 text-blue-600 ring-blue-100',
  green: 'bg-emerald-50 text-emerald-600 ring-emerald-100',
  amber: 'bg-amber-50 text-amber-600 ring-amber-100',
  red: 'bg-red-50 text-red-600 ring-red-100',
  violet: 'bg-violet-50 text-violet-600 ring-violet-100',
  slate: 'bg-slate-100 text-slate-600 ring-slate-200',
} as const;

/**
 * A key figure: label, big value, a sub-label (or delta) underneath, an icon chip. With
 * `to`, the whole card is a link.
 */
export function StatCard({
  label,
  value,
  sub,
  icon: Icon,
  tone = 'blue',
  to,
  loading = false,
  className,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  icon?: LucideIcon;
  tone?: keyof typeof TONES;
  to?: string;
  loading?: boolean;
  className?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="text-label leading-5 font-medium text-slate-500">{label}</p>
        {Icon && (
          <span className={cn('-mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset md:size-8', TONES[tone])}>
            <Icon className="size-3.5 md:size-4" aria-hidden="true" strokeWidth={2} />
          </span>
        )}
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-32" />
      ) : (
        <p className="mt-1.5 truncate text-xl leading-8 font-semibold tracking-tight text-slate-900 tabular-nums md:mt-1 md:text-[26px] md:leading-9">{value}</p>
      )}
      {sub && (
        <div className="mt-1 flex items-center gap-1 text-xs text-slate-500 md:text-label">
          {loading ? <Skeleton className="h-4 w-24" /> : sub}
        </div>
      )}
    </>
  );
  const cls = cn('group relative block rounded-xl border border-slate-200 bg-white p-4 shadow-card md:p-5', className);
  if (to)
    return (
      <Link to={to} className={cn(cls, 'transition-[border-color,box-shadow] hover:border-slate-300 hover:shadow-sm')}>
        {body}
      </Link>
    );
  return <div className={cls}>{body}</div>;
}
