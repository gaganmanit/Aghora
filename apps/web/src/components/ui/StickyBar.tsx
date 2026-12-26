import type { ReactNode } from 'react';
import { cn } from './cn';

/**
 * Action bar that sticks to the bottom of the viewport while its page scrolls, and settles
 * in place under the content at the end (it is in the flow, so it never covers the last
 * item). On phones it sits above the tab bar. `inDrawer` for a drawer's scrolling body.
 */
export function StickyBar({ children, className, inDrawer = false }: { children: ReactNode; className?: string; inDrawer?: boolean }) {
  return (
    <div
      className={cn(
        'sticky z-10 border-t border-slate-200 bg-white/95 backdrop-blur-md',
        inDrawer
          ? '-mx-4 -mb-5 bottom-0 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:-mx-6 md:px-6'
          : 'bottom-[calc(3.5rem+env(safe-area-inset-bottom))] -mx-4 px-4 py-3 shadow-[0_-4px_12px_-6px_rgb(15_23_42/0.12)] md:bottom-4 md:mx-0 md:rounded-xl md:border md:px-5 md:shadow-pop',
        className,
      )}
    >
      {children}
    </div>
  );
}
