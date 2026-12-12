import { cn } from './cn';
import { Skeleton } from './Skeleton';
import { Spinner } from './Spinner';

/** "Loading…" with a spinner, for a panel or a form that waits for its data. */
export function LoadingState({ className, label = 'Loading…' }: { className?: string; label?: string }) {
  return (
    <div className={cn('flex items-center justify-center gap-2 py-12 text-sm text-slate-500', className)}>
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

/** Placeholder for a document page while it loads: title, a facts card and a table card. */
export function DocPageSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-4 w-28" />
      <div className="flex items-center gap-3">
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <div className="grid gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-100 sm:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="space-y-2 bg-white px-5 py-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-4 w-32" />
          </div>
        ))}
      </div>
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-4 w-full" />
        ))}
      </div>
    </div>
  );
}
