import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { cn } from './cn';

const VARIANTS = {
  ghost: 'text-slate-500 hover:bg-slate-100 hover:text-slate-900',
  secondary: 'bg-white text-slate-600 shadow-xs ring-1 ring-inset ring-slate-300 hover:bg-slate-50 hover:text-slate-900',
  dark: 'text-slate-400 hover:bg-slate-800 hover:text-white',
} as const;

const SIZES = { sm: 'size-10 md:size-8', md: 'size-11 md:size-9' } as const;

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: LucideIcon;
  /** Accessible name; also shown as the tooltip. */
  label: string;
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
  ref?: Ref<HTMLButtonElement>;
}

/** Square icon-only button. `label` is required so it always has a name. */
export function IconButton({ icon: Icon, label, variant = 'ghost', size = 'md', className, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:pointer-events-none disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      <Icon className="size-[18px]" aria-hidden="true" strokeWidth={2} />
    </button>
  );
}
