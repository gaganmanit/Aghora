import { cn } from './cn';

/** The brand mark: amber tile with a building glyph. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-500 shadow-[inset_0_-2px_0_rgb(0_0_0/0.12)]', className)} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="size-[58%] text-slate-950" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 21h18" />
        <path d="M5 21V8l7-5 7 5v13" />
        <path d="M9.5 21v-5h5v5" />
        <path d="M9 11h.01M15 11h.01" />
      </svg>
    </span>
  );
}
