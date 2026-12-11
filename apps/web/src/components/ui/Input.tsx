import type { LucideIcon } from 'lucide-react';
import type { InputHTMLAttributes, Ref, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from './cn';

/** Shared look of text inputs, selects and text areas. */
export const controlClass =
  'block w-full rounded-lg border border-slate-300 bg-white text-[16px] text-slate-900 shadow-xs transition-[border-color,box-shadow] duration-150 placeholder:text-slate-400 hover:border-slate-400 focus:border-blue-500 focus:outline-none focus:ring-3 focus:ring-blue-500/15 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 aria-[invalid=true]:border-red-500 aria-[invalid=true]:focus:ring-red-500/15 md:text-sm';

/** 44px on phones, 36px on desktop. */
export const controlHeight = 'min-h-11 md:min-h-9';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Icon shown inside the field on the left (e.g. a search glass). */
  icon?: LucideIcon;
  /** lg: 44px everywhere (sign-in, prominent fields). */
  inputSize?: 'md' | 'lg';
  ref?: Ref<HTMLInputElement>;
}

export function Input({ icon: Icon, inputSize = 'md', className, ...rest }: InputProps) {
  const input = <input className={cn(controlClass, inputSize === 'lg' ? 'min-h-11 md:text-[15px]' : controlHeight, 'px-3', Icon && (inputSize === 'lg' ? 'pl-10' : 'pl-9'), className)} {...rest} />;
  if (!Icon) return input;
  return (
    <div className="relative">
      <Icon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
      {input}
    </div>
  );
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  ref?: Ref<HTMLSelectElement>;
  /** Extra classes for the wrapper (width). */
  wrapperClassName?: string;
}

/** Native select (keeps phone pickers and accessibility) with our own chevron. */
export function Select({ className, wrapperClassName, children, ...rest }: SelectProps) {
  return (
    <div className={cn('relative', wrapperClassName)}>
      <select data-ui-select="" className={cn(controlClass, controlHeight, 'appearance-none truncate py-0 pr-9 pl-3', className)} {...rest}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
    </div>
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
}

export function Textarea({ className, rows = 3, ...rest }: TextareaProps) {
  return <textarea rows={rows} className={cn(controlClass, 'px-3 py-2 leading-relaxed', className)} {...rest} />;
}
