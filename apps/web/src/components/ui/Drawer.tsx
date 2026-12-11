import { X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from './cn';
import { IconButton } from './IconButton';
import { useOverlay } from './useOverlay';

const WIDTHS = { md: 'md:max-w-xl', lg: 'md:max-w-2xl', xl: 'md:max-w-4xl', '2xl': 'md:max-w-6xl' } as const;

/** Side panel (full screen on phones) for create/edit forms. Render it only while open. */
export function Drawer({
  title,
  description,
  onClose,
  footer,
  width = 'md',
  children,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  width?: keyof typeof WIDTHS;
  children: ReactNode;
}) {
  const panel = useOverlay(onClose);
  const titleId = useId();
  return (
    <div className="fixed inset-0 z-40 flex animate-fade-in justify-end bg-slate-950/40 backdrop-blur-[2px]">
      <div className="absolute inset-0" aria-hidden="true" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn('relative flex h-full w-full animate-slide-in-right flex-col bg-white shadow-pop focus:outline-none', WIDTHS[width])}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-4 md:px-6">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-slate-900">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
          </div>
          <IconButton icon={X} label="Close" className="-mt-1 -mr-2" onClick={onClose} />
        </div>
        <div className="flex flex-1 flex-col overflow-y-auto px-4 py-5 md:px-6 [&>form]:flex-1">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50/70 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
