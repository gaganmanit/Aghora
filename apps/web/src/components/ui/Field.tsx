import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Label + control, then the hint or error text. The control sits inside the label so it is
 * announced with it; hint and error sit outside so they do not change the control's name.
 */
export function Field({
  label,
  error,
  hint,
  required,
  compact = false,
  className,
  children,
}: {
  label: string;
  /** Smaller label (fields inside a lines table). */
  compact?: boolean;
  error?: string;
  hint?: string;
  /** Shows a subtle marker; validation stays with the form. */
  required?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      <label className="block">
        <span className={cn('block font-medium', compact ? 'mb-1 text-label text-slate-500' : 'mb-1.5 text-sm text-slate-700')}>
          {label}
          {required && (
            <span className="ml-0.5 text-red-600" aria-hidden="true">
              *
            </span>
          )}
        </span>
        {children}
      </label>
      {hint && !error && <span className="mt-1.5 block text-label text-slate-500">{hint}</span>}
      {error && (
        <span role="alert" className="mt-1.5 flex items-center gap-1 text-label font-medium text-red-700">
          <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
          {error}
        </span>
      )}
    </div>
  );
}

/** A label for a filter control in a toolbar: visually small, still the control's name. */
export function FilterField({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <label className={cn('block min-w-0', className)}>
      <span className="mb-1 block text-label font-medium text-slate-500">{label}</span>
      {children}
    </label>
  );
}
