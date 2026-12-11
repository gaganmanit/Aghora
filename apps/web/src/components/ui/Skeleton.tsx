import { cn } from './cn';

/** Grey placeholder block shown while data loads. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('animate-shimmer rounded-md bg-slate-200/80', className)} />;
}
