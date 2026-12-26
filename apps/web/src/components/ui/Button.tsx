import type { LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cn } from './cn';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-soft';
export type ButtonSize = 'sm' | 'md' | 'lg';

const BASE =
  'inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-[background-color,border-color,color,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:pointer-events-none disabled:opacity-50';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-blue-600 text-white shadow-xs ring-1 ring-inset ring-blue-700/40 hover:bg-blue-700 active:bg-blue-800',
  secondary: 'bg-white text-slate-800 shadow-xs ring-1 ring-inset ring-slate-300 hover:bg-slate-50 hover:text-slate-900 active:bg-slate-100',
  ghost: 'text-slate-700 hover:bg-slate-100 hover:text-slate-900 active:bg-slate-200',
  danger: 'bg-red-600 text-white shadow-xs ring-1 ring-inset ring-red-700/40 hover:bg-red-700 active:bg-red-800',
  'danger-soft': 'bg-white text-red-700 shadow-xs ring-1 ring-inset ring-slate-300 hover:bg-red-50 hover:ring-red-200 active:bg-red-100',
};

/** Heights: 44px touch targets on phones, denser on desktop. */
const SIZES: Record<ButtonSize, string> = {
  sm: 'min-h-10 px-3 text-sm md:min-h-8 md:px-2.5',
  md: 'min-h-11 px-4 text-[15px] md:min-h-9 md:px-3.5 md:text-sm',
  lg: 'min-h-12 px-5 text-base md:min-h-11',
};

const ICON_SIZES: Record<ButtonSize, string> = { sm: 'size-4', md: 'size-4', lg: 'size-5' };

/** Class string for anything that should look like a button (e.g. a router Link). */
export function buttonClass({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; fullWidth?: boolean; className?: string } = {}) {
  return cn(BASE, VARIANTS[variant], SIZES[size], fullWidth && 'w-full', className);
}

/** Icon + label content shared by Button and button-styled links. */
export function ButtonContent({
  icon: Icon,
  iconRight: IconRight,
  size = 'md',
  loading,
  children,
}: {
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  size?: ButtonSize;
  loading?: boolean;
  children?: ReactNode;
}) {
  return (
    <>
      {loading ? <Spinner className={ICON_SIZES[size]} /> : Icon && <Icon className={cn(ICON_SIZES[size], '-ml-0.5')} aria-hidden="true" strokeWidth={2} />}
      {children}
      {IconRight && <IconRight className={cn(ICON_SIZES[size], '-mr-0.5')} aria-hidden="true" strokeWidth={2} />}
    </>
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  /** Shows a spinner and disables the button. */
  loading?: boolean;
  fullWidth?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = 'primary',
  size = 'md',
  icon,
  iconRight,
  loading = false,
  fullWidth = false,
  className,
  children,
  type = 'button',
  disabled,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClass({ variant, size, fullWidth, className })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      <ButtonContent icon={icon} iconRight={iconRight} size={size} loading={loading}>
        {children}
      </ButtonContent>
    </button>
  );
}
