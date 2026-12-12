import type { LucideIcon } from 'lucide-react';
import { TriangleAlert, X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Button } from './Button';
import { cn } from './cn';
import { IconButton } from './IconButton';
import { useOverlay } from './useOverlay';

const SIZES = { sm: 'md:max-w-md', md: 'md:max-w-lg', lg: 'md:max-w-2xl' } as const;

/**
 * Modal dialog (bottom sheet on phones). Render it only while open. `tone="danger"` adds a
 * red warning icon for destructive confirmations. Escape and the backdrop close it.
 */
export function Dialog({
  title,
  description,
  onClose,
  tone = 'default',
  icon,
  footer,
  size = 'sm',
  children,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  tone?: 'default' | 'danger';
  icon?: LucideIcon;
  footer?: ReactNode;
  size?: keyof typeof SIZES;
  children?: ReactNode;
}) {
  const panel = useOverlay(onClose);
  const titleId = useId();
  const descId = useId();
  const Icon = icon ?? (tone === 'danger' ? TriangleAlert : undefined);
  return (
    <div className="fixed inset-0 z-[70] flex animate-fade-in items-end justify-center bg-slate-950/40 backdrop-blur-[2px] md:items-center md:p-4">
      <div className="absolute inset-0" aria-hidden="true" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        className={cn(
          'relative max-h-[calc(100dvh-1rem)] w-full overflow-y-auto overscroll-contain animate-slide-in-up md:max-h-[calc(100dvh-2rem)] rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-pop ring-1 ring-slate-900/5 focus:outline-none md:animate-pop-in md:rounded-xl md:pb-0',
          SIZES[size],
        )}
      >
        <div className="flex items-start gap-4 p-5 md:p-6">
          {Icon && (
            <span
              className={cn(
                'flex size-10 shrink-0 items-center justify-center rounded-full',
                tone === 'danger' ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600',
              )}
            >
              <Icon className="size-5" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="pr-8 text-base font-semibold text-slate-900 md:text-lg">
              {title}
            </h2>
            {description && (
              <div id={descId} className="mt-1 text-sm text-slate-500">
                {description}
              </div>
            )}
            {children && <div className="mt-4">{children}</div>}
          </div>
          <IconButton icon={X} label="Close" size="sm" className="absolute top-3 right-3" onClick={onClose} />
        </div>
        {footer && (
          <div className="flex flex-col-reverse gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3.5 sm:flex-row sm:justify-end md:rounded-b-xl md:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

/** Yes/no confirmation; `danger` for destructive actions. */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger = false,
  pending = false,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={title}
      description={description}
      tone={danger ? 'danger' : 'default'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} loading={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}
