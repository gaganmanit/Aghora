import type { LucideIcon } from 'lucide-react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { cn } from './cn';
import { EmptyState } from './EmptyState';
import { IconButton } from './IconButton';
import { Input } from './Input';
import { Skeleton } from './Skeleton';
import { useIsMobile } from './useMediaQuery';

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  /** Right-align with tabular figures (amounts, quantities). */
  numeric?: boolean;
  /** Extra classes for the body cells of this column. */
  className?: string;
  /** Hide the column below the lg breakpoint (secondary detail). */
  hideOnSmall?: boolean;
  /** Visually hide the header text (e.g. an actions column); it stays for screen readers. */
  srOnlyHeader?: boolean;
  /** Fixed width, e.g. "120px", or "1px" to shrink to fit. Avoid percentages: with the table's min-w-max they inflate the table. */
  width?: string;
}

export interface EmptyProps {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}

/** Clicks on links, buttons and form controls inside a row do their own thing. */
const fromControl = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('a,button,input,select,textarea,label,[role="menu"]');

/**
 * The app's table, in a card: optional toolbar on top, sticky header, numeric columns
 * right-aligned, hover rows (clickable with `onRowClick`), skeleton rows while `loading`,
 * an empty state, client-side pages with `pageSize`, and an optional `footer` (totals).
 * With `mobileCard`, phones get a list of cards instead of the wide table.
 */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty = 'Nothing here yet.',
  loading = false,
  toolbar,
  footer,
  foot,
  onRowClick,
  rowLabel,
  pageSize,
  mobileCard,
  label,
  className,
  bare = false,
  horizontalScroll = false,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Plain text, or a full empty state (icon, title, description, action). */
  empty?: string | EmptyProps;
  loading?: boolean;
  toolbar?: ReactNode;
  footer?: ReactNode;
  /** Table footer rows (`<tr>`s, e.g. totals aligned to the columns); use `FootCell`. */
  foot?: ReactNode;
  onRowClick?: (row: T) => void;
  /** Accessible name of a clickable row (defaults to none: the row's link carries the name). */
  rowLabel?: (row: T) => string;
  pageSize?: number;
  mobileCard?: (row: T) => ReactNode;
  /** Accessible table name. */
  label?: string;
  className?: string;
  /** No card chrome (when already inside a Card). */
  bare?: boolean;
  /** Keep every column reachable in a constrained desktop panel. */
  horizontalScroll?: boolean;
}) {
  const isMobile = useIsMobile();
  const [page, setPage] = useState(0);
  const pages = pageSize ? Math.max(1, Math.ceil(rows.length / pageSize)) : 1;
  useEffect(() => {
    if (page > pages - 1) setPage(0);
  }, [page, pages]);
  const shown = pageSize ? rows.slice(page * pageSize, (page + 1) * pageSize) : rows;

  const emptyProps: EmptyProps = typeof empty === 'string' ? { title: empty } : empty;
  const chrome = bare ? '' : 'rounded-xl border border-slate-200 bg-white shadow-card';

  const click = (row: T) =>
    onRowClick
      ? {
          onClick: (e: MouseEvent) => {
            if (!fromControl(e.target)) onRowClick(row);
          },
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' && e.target === e.currentTarget) onRowClick(row);
          },
          tabIndex: 0,
          'aria-label': rowLabel?.(row),
        }
      : {};

  let body: ReactNode;
  if (loading) {
    body = isMobile ? (
      <ul className="divide-y divide-slate-100">
        {Array.from({ length: 5 }, (_, i) => (
          <li key={i} className="space-y-2 px-4 py-3.5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3.5 w-1/3" />
          </li>
        ))}
      </ul>
    ) : (
      <TableShell columns={columns} horizontalScroll={horizontalScroll}>
        {Array.from({ length: 6 }, (_, i) => (
          <tr key={i}>
            {columns.map((c, j) => (
              <td key={c.header} className={cn('border-t border-slate-100 px-4 py-3.5', c.hideOnSmall && 'hidden lg:table-cell')}>
                <Skeleton className={cn('h-4', c.numeric ? 'ml-auto w-20' : j === 0 ? 'w-24' : 'w-[70%] max-w-40')} />
              </td>
            ))}
          </tr>
        ))}
      </TableShell>
    );
  } else if (rows.length === 0) {
    body = <EmptyState compact={!!toolbar} {...emptyProps} />;
  } else if (isMobile && mobileCard) {
    body = (
      <ul className="divide-y divide-slate-100">
        {shown.map((r) => (
          <li
            key={rowKey(r)}
            className={cn('px-4 py-3.5', onRowClick && 'cursor-pointer active:bg-slate-50')}
            {...click(r)}
          >
            {mobileCard(r)}
          </li>
        ))}
      </ul>
    );
  } else {
    body = (
      <TableShell columns={columns} label={label} foot={foot} horizontalScroll={horizontalScroll}>
        {shown.map((r) => (
          <tr
            key={rowKey(r)}
            className={cn(
              'group transition-colors hover:bg-slate-50/80',
              onRowClick && 'cursor-pointer focus-visible:bg-blue-50/50 focus-visible:outline-none',
            )}
            {...click(r)}
          >
            {columns.map((c) => (
              <td
                key={c.header}
                className={cn(
                  'border-t border-slate-100 px-4 py-3 align-middle text-sm text-slate-700 first:pl-4 md:first:pl-5 md:last:pr-5',
                  c.numeric && 'text-right whitespace-nowrap text-slate-900 tabular-nums',
                  c.hideOnSmall && 'hidden lg:table-cell',
                  c.className,
                )}
              >
                {c.cell(r)}
              </td>
            ))}
          </tr>
        ))}
      </TableShell>
    );
  }

  return (
    <div className={cn(chrome, className)}>
      {toolbar && <div className="border-b border-slate-200 px-4 py-3 md:px-5">{toolbar}</div>}
      {body}
      {footer && !loading && rows.length > 0 && <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-3 text-sm md:px-5">{footer}</div>}
      {pageSize && !loading && rows.length > pageSize && (
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-4 py-2.5 text-label text-slate-500 md:px-5">
          <span className="tabular-nums">
            {page * pageSize + 1}–{Math.min(rows.length, (page + 1) * pageSize)} of {rows.length}
          </span>
          <div className="flex items-center gap-1">
            <IconButton icon={ChevronLeft} label="Previous page" size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage((p) => p - 1)} />
            <span className="px-2 tabular-nums">
              Page {page + 1} of {pages}
            </span>
            <IconButton icon={ChevronRight} label="Next page" size="sm" variant="secondary" disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} />
          </div>
        </div>
      )}
    </div>
  );
}

function TableShell<T>({ columns, label, foot, children, horizontalScroll }: { columns: Column<T>[]; label?: string; foot?: ReactNode; children: ReactNode; horizontalScroll?: boolean }) {
  return (
    // Full-width desktop reports keep page-sticky headings. Embedded tables need a
    // scroll container so their final columns and action buttons remain reachable.
    <div className={cn('relative overflow-x-auto rounded-[inherit]', !horizontalScroll && 'lg:overflow-x-clip')}>
      <table className="w-full min-w-max border-separate border-spacing-0 text-left lg:min-w-full" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th
                key={c.header}
                scope="col"
                style={c.width ? { width: c.width } : undefined}
                className={cn(
                  'border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-medium tracking-wide whitespace-nowrap text-slate-500 uppercase first:pl-4 md:first:pl-5 md:last:pr-5',
                  !horizontalScroll && 'lg:sticky lg:top-[calc(3.5rem+var(--erp-update-height,0px))] lg:z-[1]',
                  c.numeric && 'text-right',
                  c.hideOnSmall && 'hidden lg:table-cell',
                )}
              >
                {c.srOnlyHeader ? <span className="sr-only">{c.header}</span> : c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr:first-child>td]:border-t-0">{children}</tbody>
        {foot && <tfoot>{foot}</tfoot>}
      </table>
    </div>
  );
}

/** Row of filters above a table: wraps on phones, search grows. */
export function TableToolbar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex flex-wrap items-end gap-2 sm:gap-3', className)}>{children}</div>;
}

/** Search box for a table toolbar. */
export function SearchInput({
  value,
  onChange,
  placeholder = 'Search',
  label = 'Search',
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 basis-full sm:flex-1 sm:basis-56', className)}>
      <Input icon={Search} type="search" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

/** A cell of a `foot` row: ruled above, semibold; `numeric` right-aligns with tabular figures. */
export function FootCell({
  children,
  numeric = false,
  colSpan,
  className,
  hideOnSmall = false,
}: {
  children?: ReactNode;
  numeric?: boolean;
  colSpan?: number;
  className?: string;
  hideOnSmall?: boolean;
}) {
  return (
    <td
      colSpan={colSpan}
      className={cn(
        'border-t border-slate-300 bg-slate-50/70 px-4 py-3 text-sm font-semibold text-slate-900 first:pl-4 md:first:pl-5 md:last:pr-5',
        numeric && 'text-right whitespace-nowrap tabular-nums',
        hideOnSmall && 'hidden lg:table-cell',
        className,
      )}
    >
      {children}
    </td>
  );
}
