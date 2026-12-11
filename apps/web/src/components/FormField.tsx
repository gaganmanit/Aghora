import type { ReactNode } from 'react';

/**
 * Label + control, then the hint or error text. The control sits inside the label so it is
 * announced with it; hint and error sit outside so they do not change the control's name.
 */
export function FormField({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-slate-800">{label}</span>
        {children}
      </label>
      {hint && !error && <span className="mt-1 block text-sm text-slate-600">{hint}</span>}
      {error && (
        <span role="alert" className="mt-1 block text-sm text-red-700">
          {error}
        </span>
      )}
    </div>
  );
}
