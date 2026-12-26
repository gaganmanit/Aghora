import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from './cn';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
  /** A muted line under the label. */
  description?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

/** A checkbox with its label (and optional help line); the whole row is the hit target (44px on phones). */
export function Checkbox({ label, description, className, ...rest }: CheckboxProps) {
  return (
    <label className={cn('flex min-h-11 cursor-pointer items-start gap-3 py-1.5 md:min-h-9', className)}>
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 cursor-pointer rounded border-slate-300 accent-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        {...rest}
      />
      <span className="min-w-0 text-sm">
        <span className="block font-medium text-slate-800">{label}</span>
        {description && <span className="mt-0.5 block text-label text-slate-500">{description}</span>}
      </span>
    </label>
  );
}
