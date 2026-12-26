import type { Role } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Search as SearchIcon, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import { visibleNav, type NavItem } from '../nav';
import { cn } from './ui/cn';
import { useOverlay } from './ui/useOverlay';

/**
 * Pass 11, 4.11 (research AN2): one search box. Records come from `GET /api/search` (five of each
 * kind the role may open, no amounts); **Screens** are the role's menu items whose name matches.
 */
type Kind = 'lead' | 'quotation' | 'booking' | 'party' | 'purchase_bill' | 'sales_invoice' | 'voucher' | 'project';
interface Result {
  kind: Kind;
  id: string;
  title: string;
  subtitle: string | null;
  link: string;
}
const KIND_LABEL: Record<Kind, string> = {
  lead: 'Leads',
  quotation: 'Quotations',
  booking: 'Bookings',
  party: 'Parties',
  purchase_bill: 'Bills',
  sales_invoice: 'Invoices',
  voucher: 'Vouchers',
  project: 'Projects',
};
const KIND_ORDER: Kind[] = ['project', 'lead', 'quotation', 'booking', 'party', 'purchase_bill', 'sales_invoice', 'voucher'];
const MIN = 2;

/** The role's screens whose name holds the typed words ("bank" → Bank reconciliation). */
export function screensFor(role: Role, q: string): NavItem[] {
  const t = q.trim().toLowerCase();
  if (t.length < MIN) return [];
  return visibleNav(role).filter((i) => i.label.toLowerCase().includes(t));
}

function useDebounced(value: string, ms = 250): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

interface Option {
  key: string;
  to: string;
  title: string;
  subtitle: string | null;
}

/** The box and its list; `onDone` runs after a result is opened (the phone closes its sheet). */
function SearchPanel({ role, autoFocus, onDone, inline }: { role: Role; autoFocus?: boolean; onDone?: () => void; inline?: boolean }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const debounced = useDebounced(q.trim());
  const navigate = useNavigate();
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const records = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api<{ results: Result[] }>(`/api/search?q=${encodeURIComponent(debounced)}`),
    enabled: debounced.length >= MIN,
    staleTime: 30_000,
  });
  const screens = screensFor(role, q);
  const groups: Array<{ label: string; options: Option[] }> = [];
  if (screens.length) groups.push({ label: 'Screens', options: screens.map((s) => ({ key: `screen:${s.path}`, to: s.path, title: s.label, subtitle: s.group })) });
  const results = debounced === q.trim() ? (records.data?.results ?? []) : [];
  for (const kind of KIND_ORDER) {
    const of = results.filter((r) => r.kind === kind);
    if (of.length) groups.push({ label: KIND_LABEL[kind], options: of.map((r) => ({ key: `${r.kind}:${r.id}`, to: r.link, title: r.title, subtitle: r.subtitle })) });
  }
  const flat = groups.flatMap((g) => g.options);
  const shown = open && q.trim().length >= MIN;

  // Close when focus or a click goes elsewhere.
  useEffect(() => {
    if (!shown || inline) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [shown, inline]);

  const go = (o: Option) => {
    setOpen(false);
    setQ('');
    onDone?.();
    void navigate({ to: o.to as never });
  };
  let index = -1;
  return (
    <div ref={root} className="relative w-full">
      <label className="relative block">
        <span className="sr-only">Search</span>
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <input
          type="search"
          role="combobox"
          aria-label="Search"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && flat[active] ? `${listId}-${active}` : undefined}
          autoFocus={autoFocus}
          data-autofocus={autoFocus ? '' : undefined}
          value={q}
          placeholder="Search names, phones, numbers, screens"
          className="h-11 w-full rounded-lg border border-slate-200 bg-slate-50 pr-3 pl-9 text-base text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/20 focus:outline-none md:h-9 md:text-sm"
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              if (q) {
                e.stopPropagation();
                setQ('');
              }
              setOpen(false);
            } else if (e.key === 'ArrowDown' && flat.length) {
              e.preventDefault();
              setActive((a) => (a + 1) % flat.length);
            } else if (e.key === 'ArrowUp' && flat.length) {
              e.preventDefault();
              setActive((a) => (a - 1 + flat.length) % flat.length);
            } else if (e.key === 'Enter' && flat[active]) {
              e.preventDefault();
              go(flat[active]!);
            }
          }}
        />
      </label>
      {shown && (
        <div
          id={listId}
          role="listbox"
          aria-label="Search results"
          className={cn(
            'overflow-y-auto overscroll-contain bg-white',
            inline ? 'mt-3' : 'absolute inset-x-0 top-full z-40 mt-1 max-h-[70vh] rounded-xl border border-slate-200 p-1.5 shadow-pop',
          )}
        >
          {groups.map((g) => (
            <div key={g.label} role="group" aria-label={g.label} className="py-1">
              <p className="px-2.5 pb-1 text-micro font-semibold tracking-wider text-slate-500 uppercase" aria-hidden="true">
                {g.label}
              </p>
              {g.options.map((o) => {
                index += 1;
                const i = index;
                return (
                  <Link
                    key={o.key}
                    id={`${listId}-${i}`}
                    to={o.to as never}
                    role="option"
                    aria-selected={i === active}
                    onClick={() => {
                      setOpen(false);
                      setQ('');
                      onDone?.();
                    }}
                    onMouseEnter={() => setActive(i)}
                    className={cn('block min-w-0 rounded-lg px-2.5 py-2 text-sm', i === active ? 'bg-blue-50 text-blue-900' : 'text-slate-800 hover:bg-slate-50')}
                  >
                    <span className="block truncate font-medium">{o.title}</span>
                    {o.subtitle && <span className="block truncate text-label text-slate-500">{o.subtitle}</span>}
                  </Link>
                );
              })}
            </div>
          ))}
          {flat.length === 0 && (
            <p className="px-2.5 py-3 text-sm text-slate-500">{records.isFetching || debounced !== q.trim() ? 'Searching…' : records.isError ? 'Search is not answering just now. Try again.' : 'Nothing found.'}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** The top bar's search box (computer). */
export function SearchBox({ role }: { role: Role }) {
  return (
    <div className="w-full max-w-sm">
      <SearchPanel role={role} />
    </div>
  );
}

/** The phone header's search button: a sheet with the box and its results. */
export function SearchButton({ role }: { role: Role }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label="Search" aria-haspopup="dialog" onClick={() => setOpen(true)} className="flex size-11 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100">
        <SearchIcon className="size-5" aria-hidden="true" />
      </button>
      {open && <SearchSheet role={role} onClose={() => setOpen(false)} />}
    </>
  );
}

function SearchSheet({ role, onClose }: { role: Role; onClose: () => void }) {
  const panel = useOverlay(onClose);
  return (
    <div className="fixed inset-0 z-50 animate-fade-in bg-slate-950/40 md:hidden">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        className="absolute inset-x-0 top-0 flex max-h-dvh flex-col bg-white px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-4 shadow-pop focus:outline-none"
      >
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <SearchPanel role={role} autoFocus inline onDone={onClose} />
          </div>
          <button type="button" aria-label="Close search" onClick={onClose} className="flex size-11 shrink-0 items-center justify-center self-start rounded-full text-slate-500 hover:bg-slate-100">
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
