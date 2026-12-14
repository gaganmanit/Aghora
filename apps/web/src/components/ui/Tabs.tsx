import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { useRef, type KeyboardEvent } from 'react';
import { cn } from './cn';

const LIST = 'flex gap-5 overflow-x-auto border-b border-slate-200 [scrollbar-width:none] md:gap-6';
const TAB =
  'relative -mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-0.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-offset-[-2px] md:min-h-10';
const IDLE = 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800';
const ACTIVE = 'border-blue-600 text-blue-700';

function Count({ n, active }: { n: number; active: boolean }) {
  return (
    <span
      className={cn(
        'rounded-full px-1.5 py-px text-micro font-semibold tabular-nums',
        active ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600',
      )}
    >
      {n}
    </span>
  );
}

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: LucideIcon;
  count?: number;
}

/** Underline tab strip (role=tablist); the caller renders the selected panel. Arrow keys move between tabs. */
export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  className,
}: {
  tabs: readonly TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = tabs.findIndex((t) => t.id === value);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
    onChange(next.id);
    ref.current?.querySelector<HTMLButtonElement>(`[data-tab="${next.id}"]`)?.focus();
  };
  return (
    <div ref={ref} role="tablist" aria-label={label} className={cn(LIST, 'mb-5', className)} onKeyDown={onKey}>
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            data-tab={t.id}
            role="tab"
            type="button"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cn(TAB, active ? ACTIVE : IDLE)}
          >
            {t.icon && <t.icon className="size-4" aria-hidden="true" />}
            {t.label}
            {t.count !== undefined && <Count n={t.count} active={active} />}
          </button>
        );
      })}
    </div>
  );
}

/** The same look for tabs that are routes (a nav of links). */
export function TabLinks({
  label,
  links,
  className,
}: {
  label: string;
  links: readonly { to: string; label: string; icon?: LucideIcon; exact?: boolean }[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn(LIST, 'mb-5', className)}>
      {links.map((l) => (
        <Link
          key={l.to}
          to={l.to}
          activeOptions={{ exact: l.exact ?? false }}
          className={TAB}
          inactiveProps={{ className: IDLE }}
          activeProps={{ className: ACTIVE }}
        >
          {l.icon && <l.icon className="size-4" aria-hidden="true" />}
          {l.label}
        </Link>
      ))}
    </nav>
  );
}

/** Pill-shaped segmented switch (e.g. party types inside a tab). */
export function SegmentedTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  className,
}: {
  tabs: readonly TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('inline-flex max-w-full gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1', className)}>
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(t.id)}
            className={cn(
              'inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors md:min-h-8',
              active ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900',
            )}
          >
            {t.icon && <t.icon className="size-4" aria-hidden="true" />}
            {t.label}
            {t.count !== undefined && <Count n={t.count} active={active} />}
          </button>
        );
      })}
    </div>
  );
}
