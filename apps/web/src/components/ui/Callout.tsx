import type { LucideIcon } from 'lucide-react';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from './cn';

const TONES = {
  info: { box: 'border-blue-200 bg-blue-50/70 text-blue-900', icon: 'text-blue-600', Icon: Info },
  success: { box: 'border-emerald-200 bg-emerald-50/70 text-emerald-900', icon: 'text-emerald-600', Icon: CircleCheck },
  warning: { box: 'border-amber-200 bg-amber-50/80 text-amber-950', icon: 'text-amber-600', Icon: TriangleAlert },
  danger: { box: 'border-red-200 bg-red-50 text-red-900', icon: 'text-red-600', Icon: CircleAlert },
} as const;

/**
 * Inline notice in a soft tinted box: icon, optional bold title, body, optional action row.
 * Pass `role` ("alert" / "status") when the notice appears in response to something.
 */
export function Callout({
  tone = 'info',
  title,
  icon,
  action,
  role,
  className,
  children,
}: {
  tone?: keyof typeof TONES;
  title?: ReactNode;
  icon?: LucideIcon;
  action?: ReactNode;
  role?: 'alert' | 'status';
  className?: string;
  children?: ReactNode;
}) {
  const t = TONES[tone];
  const Icon = icon ?? t.Icon;
  return (
    <div role={role} className={cn('flex items-start gap-3 rounded-lg border px-3.5 py-3 text-sm', t.box, className)}>
      <Icon className={cn('mt-px size-[18px] shrink-0', t.icon)} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-1">
        {title && <p className="font-semibold">{title}</p>}
        {children && <div className="leading-relaxed [&_p+p]:mt-1">{children}</div>}
        {action && <div className="flex flex-wrap gap-2 pt-1.5">{action}</div>}
      </div>
    </div>
  );
}
