import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn';

export type MenuItem =
  | {
      type?: 'item';
      label: string;
      description?: string;
      icon?: LucideIcon;
      /** Router path; the item renders as a link. */
      to?: string;
      /** Search params for `to`. */
      search?: Record<string, string>;
      /** Full page load (e.g. an API redirect), not a router link. */
      href?: string;
      onSelect?: () => void;
      danger?: boolean;
      disabled?: boolean;
    }
  | { type: 'separator' }
  | { type: 'label'; label: string };

export interface TriggerProps {
  ref: Ref<HTMLButtonElement>;
  id: string;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
  'aria-controls': string;
}

const ITEM =
  'flex w-full min-h-11 items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-slate-700 outline-none select-none hover:bg-slate-100 hover:text-slate-900 focus-visible:bg-slate-100 focus-visible:text-slate-900 focus-visible:outline-none md:min-h-9';

/**
 * Accessible menu button: `trigger` renders the button with the props it needs; items are
 * actions, router links or separators. Arrow keys move, Escape closes and refocuses the
 * trigger, a click outside closes.
 */
export function DropdownMenu({
  trigger,
  items,
  label,
  align = 'end',
  side = 'bottom',
  header,
  className,
  width = 'w-56',
}: {
  trigger: (props: TriggerProps) => ReactNode;
  items: MenuItem[];
  label: string;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top';
  /** Content above the items (e.g. who is signed in). */
  header?: ReactNode;
  className?: string;
  width?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const triggerId = useId();

  const focusItem = (i: number) => {
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    if (els.length === 0) return;
    els[(i + els.length) % els.length]!.focus();
  };

  const [pos, setPos] = useState<CSSProperties>({});

  // The menu is portalled to <body> with fixed coordinates, so tables and cards never clip it.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const t = button.current?.getBoundingClientRect();
      const m = menu.current;
      if (!t || !m) return;
      const h = m.offsetHeight;
      const w = m.offsetWidth;
      const gap = 6;
      const below = window.innerHeight - t.bottom;
      const up = side === 'top' ? t.top > h + gap || t.top > below : below < h + gap && t.top > below;
      const top = up ? Math.max(8, t.top - h - gap) : Math.min(window.innerHeight - h - 8, t.bottom + gap);
      let left = align === 'end' ? t.right - w : t.left;
      left = Math.min(Math.max(8, left), window.innerWidth - w - 8);
      setPos({ top, left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, align, side]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!root.current?.contains(t) && !menu.current?.contains(t)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    requestAnimationFrame(() => focusItem(0));
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent) => {
    const els = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusItem(i + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusItem(i - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusItem(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusItem(els.length - 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  const triggerProps: TriggerProps = {
    ref: button,
    id: triggerId,
    onClick: () => setOpen((o) => !o),
    onKeyDown: (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setOpen(true);
      }
    },
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': menuId,
  };

  return (
    <div ref={root} className={cn('relative', className)}>
      {trigger(triggerProps)}
      {open &&
        createPortal(
        <div
          ref={menu}
          style={{ position: 'fixed', ...pos, visibility: 'top' in pos ? 'visible' : 'hidden' }}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className={cn('z-[70] animate-pop-in rounded-xl bg-white p-1.5 shadow-pop ring-1 ring-slate-900/10', width)}
        >
          {header && <div className="mb-1 border-b border-slate-100 px-2.5 pt-1.5 pb-2.5">{header}</div>}
          {items.map((item, i) => {
            if (item.type === 'separator') return <div key={i} role="separator" className="-mx-1.5 my-1.5 h-px bg-slate-100" />;
            if (item.type === 'label')
              return (
                <div key={i} className="px-2.5 pt-2 pb-1 text-micro font-semibold tracking-wider text-slate-400 uppercase">
                  {item.label}
                </div>
              );
            const content = (
              <>
                {item.icon && (
                  <item.icon className={cn('size-4 shrink-0', item.danger ? 'text-red-500' : 'text-slate-400')} aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.label}</span>
                  {item.description && <span className="block truncate text-label text-slate-500">{item.description}</span>}
                </span>
              </>
            );
            const cls = cn(ITEM, item.danger && 'text-red-700 hover:bg-red-50 hover:text-red-800 focus-visible:bg-red-50', item.description && 'py-1.5');
            const select = () => {
              close(false);
              item.onSelect?.();
            };
            if (item.to)
              return (
                <Link key={i} to={item.to} search={item.search as never} role="menuitem" tabIndex={-1} className={cls} onClick={select}>
                  {content}
                </Link>
              );
            if (item.href)
              return (
                <a key={i} href={item.href} role="menuitem" tabIndex={-1} className={cls} onClick={select}>
                  {content}
                </a>
              );
            return (
              <button
                key={i}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-disabled={item.disabled || undefined}
                disabled={item.disabled}
                className={cn(cls, 'disabled:opacity-50')}
                onClick={select}
              >
                {content}
              </button>
            );
          })}
        </div>,
          document.body,
        )}
    </div>
  );
}
