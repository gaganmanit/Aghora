import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { CircleAlert, CircleCheck, FileSearch } from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Card, cn, EmptyState, formatDate, Skeleton, useMediaQuery } from '../../components/ui';
import { bpsLabel } from '../../masterData';
import { CsvButton } from './controls';
import { drCr, marginPct, qs, type Range } from './params';
import type { DaybookReport, GstSide, GstSummary, Head, HeadAmounts, InputReversal, InvoiceReversal, LedgerReport, ProjectCostReport, TrialBalanceReport } from './types';

/** Loads one report as JSON; `enabled` false keeps it idle until its filters are complete. */
export function useReport<T>(name: string, params: Record<string, string | undefined>, enabled = true) {
  const query = qs(params);
  const path = `/api/reports/${name}?${query}`;
  const csvPath = `/api/reports/${name}?${query}&format=csv`;
  const result = useQuery({
    queryKey: ['report', name, query],
    queryFn: () => api<T>(path),
    enabled,
    ...(name === 'gst-summary' ? { refetchOnWindowFocus: 'always' as const } : {}),
  });
  return { result, csvPath };
}

export const period = (r: { from: string; to: string }) => `${formatDate(r.from)} – ${formatDate(r.to)}`;

/** Frame shared by every report: a card with title, period, status and the CSV button; skeleton while loading. */
export function ReportBody<T>({
  state,
  csvPath,
  title,
  subtitle,
  status,
  downloadDisabled = false,
  children,
}: {
  state: ReturnType<typeof useReport<T>>['result'];
  csvPath: string;
  title: (data: T) => ReactNode;
  subtitle?: (data: T) => ReactNode;
  status?: (data: T) => ReactNode;
  downloadDisabled?: boolean;
  children: (data: T) => ReactNode;
}) {
  if (state.error) return <ErrorBanner error={state.error} />;
  if (!state.data)
    return state.fetchStatus === 'idle' ? null : (
      <Card flush aria-busy="true">
        <span className="sr-only">Loading…</span>
        <div className="space-y-2 border-b border-slate-200 px-5 py-4">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3 w-56" />
        </div>
        <div className="space-y-3 p-5">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="flex gap-4">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-24" />
            </div>
          ))}
        </div>
      </Card>
    );
  const d = state.data;
  return (
    <Card
      flush
      title={title(d)}
      description={subtitle?.(d)}
      actions={
        <>
          {status?.(d)}
          <CsvButton path={csvPath} disabled={downloadDisabled} />
        </>
      }
    >
      {children(d)}
    </Card>
  );
}

// --- a financial table --------------------------------------------------------------------------

export interface Col {
  label: string;
  numeric?: boolean;
  /** Hidden below the sm breakpoint (the value is shown elsewhere on phones). */
  hideOnSmall?: boolean;
  /** Shown only below the sm breakpoint (a compact stand-in for hidden columns). */
  smallOnly?: boolean;
  className?: string;
}
type RowKind = 'line' | 'group' | 'subtotal' | 'total' | 'entry';
export interface Row {
  key: string;
  kind?: RowKind;
  cells: ReactNode[];
}

/**
 * Report table: group rows (shaded caption), line rows, subtotals (semibold, ruled) and a
 * grand total (bold, double top rule). Amount columns are right-aligned with tabular figures.
 */
/**
 * Pass 10, 1.10: a report's fixed width applies from the sm breakpoint up. Written out in full so
 * Tailwind generates each class; a width not listed here falls back to no minimum.
 */
const SM_MIN_WIDTH: Record<string, string> = {
  'min-w-[560px]': 'sm:min-w-[560px]',
  'min-w-[640px]': 'sm:min-w-[640px]',
  'min-w-[720px]': 'sm:min-w-[720px]',
  'min-w-[760px]': 'sm:min-w-[760px]',
  'min-w-[820px]': 'sm:min-w-[820px]',
  'min-w-[880px]': 'sm:min-w-[880px]',
  'min-w-[1100px]': 'sm:min-w-[1100px]',
};
const smMinWidth = (minWidth?: string) => (minWidth ? (SM_MIN_WIDTH[minWidth] ?? `sm:${minWidth}`) : undefined);

/**
 * Pass 10, 1.10: the same rows as a list for phones (below 640 px). Each row shows its name (the
 * first column) and its amount (the last amount column) on one line, the other columns in small
 * text below; group rows are captions, totals are bold.
 */
function FinList({ cols, rows, label }: { cols: Col[]; rows: Row[]; label: string }) {
  const amountAt = cols.map((c) => !!c.numeric).lastIndexOf(true);
  const blank = (cell: ReactNode) => cell === null || cell === undefined || cell === '' || cell === false;
  return (
    <ul aria-label={label} className="divide-y divide-slate-100 text-[13px]">
      {rows.map((r) => {
        const kind = r.kind ?? 'line';
        if (kind === 'group')
          return (
            <li key={r.key} className="bg-slate-50/70 px-4 pt-4 pb-1.5 text-xs font-semibold tracking-wide text-slate-600 uppercase">
              {r.cells[0]}
            </li>
          );
        const rest = r.cells.map((cell, i) => ({ cell, col: cols[i] })).filter((x, i) => i !== 0 && i !== amountAt && !blank(x.cell) && !x.col?.smallOnly);
        return (
          <li key={r.key} className={cn('px-4 py-2.5', (kind === 'total' || kind === 'subtotal' || kind === 'entry') && 'font-semibold text-slate-900', kind === 'total' && 'border-t-2 border-slate-300 bg-slate-50')}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-slate-900">{r.cells[0]}</span>
              {amountAt > 0 && <span className="shrink-0 text-right whitespace-nowrap tabular-nums">{r.cells[amountAt]}</span>}
            </div>
            {rest.length > 0 && (
              <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs font-normal text-slate-500">
                {rest.map(({ cell, col }, i) => (
                  <span key={i}>{col?.label && (typeof cell === 'string' || typeof cell === 'number') ? `${col.label}: ${cell}` : cell}</span>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function FinTable({ cols, rows, label, empty, minWidth }: { cols: Col[]; rows: Row[]; label: string; empty?: string; minWidth?: string }) {
  const phone = useMediaQuery('(max-width: 639.98px)');
  if (rows.length === 0) return <EmptyState compact icon={FileSearch} title={empty ?? 'Nothing in this period.'} />;
  if (phone) return <FinList cols={cols} rows={rows} label={label} />;
  return (
    <div className="hidden sm:block relative overflow-x-auto">
      <table className={cn('w-full border-separate border-spacing-0 text-left text-[13px] sm:text-sm', smMinWidth(minWidth))} aria-label={label}>
        <thead>
          <tr>
            {cols.map((c) => (
              <th
                key={c.label}
                scope="col"
                className={cn(
                  'border-b border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-medium tracking-wide whitespace-nowrap text-slate-500 uppercase first:pl-4 last:pr-4 sm:px-4 sm:first:pl-5 sm:last:pr-5',
                  c.numeric && 'text-right',
                  c.hideOnSmall && 'hidden sm:table-cell',
                  c.smallOnly && 'sm:hidden',
                  c.className,
                )}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const kind = r.kind ?? 'line';
            if (kind === 'group')
              return (
                <tr key={r.key}>
                  <td colSpan={cols.length} className="border-b border-slate-200 bg-slate-50/70 px-4 pt-4 pb-1.5 sm:px-5 text-xs font-semibold tracking-wide text-slate-600 uppercase">
                    {r.cells[0]}
                  </td>
                </tr>
              );
            return (
              <tr key={r.key} className={cn(kind === 'line' && 'hover:bg-slate-50/60')}>
                {r.cells.map((cell, i) => (
                  <td
                    key={i}
                    className={cn(
                      'px-3 py-2.5 align-top first:pl-4 last:pr-4 sm:px-4 sm:first:pl-5 sm:last:pr-5',
                      cols[i]?.numeric && 'text-right whitespace-nowrap tabular-nums',
                      cols[i]?.hideOnSmall && 'hidden sm:table-cell',
                      cols[i]?.smallOnly && 'sm:hidden',
                      kind === 'line' && 'border-b border-slate-100 text-slate-700',
                      kind === 'entry' && 'border-b border-slate-100 bg-white pt-3.5 font-medium text-slate-900',
                      kind === 'subtotal' && 'border-t border-b border-slate-200 bg-white font-semibold text-slate-900',
                      kind === 'total' && 'border-t-2 border-slate-300 bg-slate-50 py-3 text-sm font-semibold sm:text-[15px] text-slate-900',
                    )}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export const money = (paise: number) => formatINR(paise);
export const amt = (paise: number) => (paise ? money(paise) : '');
/** A signed amount: negative in red parentheses. */
export const signed = (paise: number) =>
  paise < 0 ? <span className="text-red-700">({money(-paise)})</span> : money(paise);
const upper = (h: string) => h.toUpperCase();

export function Pill({ tone, icon: Icon, children, role }: { tone: 'green' | 'red'; icon: LucideIcon; children: ReactNode; role?: 'status' | 'alert' }) {
  return (
    <span
      role={role}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset',
        tone === 'green' ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20' : 'bg-red-50 text-red-700 ring-red-600/20',
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {children}
    </span>
  );
}

// --- day book -----------------------------------------------------------------------------------

export function DaybookPanel({ range }: { range: Range }) {
  const { result, csvPath } = useReport<DaybookReport>('daybook', { ...range });
  return (
    <ReportBody state={result} csvPath={csvPath} title={() => 'Day book'} subtitle={(d) => `${period(d)} · ${d.entries.length} entries`}>
      {(d) => {
        const rows: Row[] = [];
        let dr = 0;
        let cr = 0;
        for (const e of d.entries) {
          rows.push({
            key: e.id,
            kind: 'entry',
            cells: [
              <span className="whitespace-nowrap tabular-nums">{formatDate(e.date)}</span>,
              <span className="whitespace-nowrap tabular-nums">{e.entryNo}</span>,
              <span>{e.narration}</span>,
              '',
              '',
            ],
          });
          e.lines.forEach((l, i) => {
            dr += l.debitPaise;
            cr += l.creditPaise;
            rows.push({
              key: `${e.id}-${i}`,
              cells: [
                '',
                '',
                <div className={l.creditPaise ? 'pl-5' : undefined}>
                  <span className="text-slate-900">
                    {l.accountCode} {l.accountName}
                  </span>
                  {(l.partyName || l.projectCode) && (
                    <span className="text-label text-slate-500"> · {[l.partyName, l.projectCode].filter(Boolean).join(' · ')}</span>
                  )}
                </div>,
                amt(l.debitPaise),
                amt(l.creditPaise),
              ],
            });
          });
        }
        if (rows.length) rows.push({ key: 'total', kind: 'total', cells: ['Total', '', '', money(dr), money(cr)] });
        return (
          <FinTable
            label="Day book"
            minWidth="min-w-[760px]"
            empty="No entries in this period."
            cols={[{ label: 'Date', className: 'w-32' }, { label: 'Entry no', className: 'w-36' }, { label: 'Particulars' }, { label: 'Debit', numeric: true }, { label: 'Credit', numeric: true }]}
            rows={rows}
          />
        );
      }}
    </ReportBody>
  );
}

// --- ledger -------------------------------------------------------------------------------------

export function LedgerPanel({ range, accountId, partyId, projectId }: { range: Range; accountId: string; partyId: string; projectId: string }) {
  const { result, csvPath } = useReport<LedgerReport>('ledger', { accountId, partyId, projectId, ...range }, !!accountId);
  if (!accountId)
    return <EmptyState bordered icon={FileSearch} title="Choose an account to see its ledger." description="Pick a ledger above; party and project narrow it further." />;
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={(l) => `${l.accountCode} ${l.accountName}`}
      subtitle={(l) => `${period(l)} · ${l.rows.length} ${l.rows.length === 1 ? 'entry' : 'entries'}`}
    >
      {(l) => {
        const dr = l.rows.reduce((s, r) => s + r.debitPaise, 0);
        const cr = l.rows.reduce((s, r) => s + r.creditPaise, 0);
        const rows: Row[] = [
          { key: 'open', kind: 'subtotal', cells: [formatDate(l.from), '', 'Opening balance', '', '', drCr(l.openingPaise)] },
          ...l.rows.map((r, i) => ({
            key: `r${i}`,
            cells: [
              <span className="whitespace-nowrap tabular-nums">{formatDate(r.date)}</span>,
              <span className="whitespace-nowrap tabular-nums">{r.entryNo}</span>,
              r.narration,
              amt(r.debitPaise),
              amt(r.creditPaise),
              <span className="text-slate-900">{drCr(r.balancePaise)}</span>,
            ],
          })),
          { key: 'close', kind: 'total', cells: [formatDate(l.to), '', 'Closing balance', money(dr), money(cr), drCr(l.closingPaise)] },
        ];
        return (
          <FinTable
            label="Ledger"
            minWidth="min-w-[760px]"
            cols={[
              { label: 'Date', className: 'w-32' },
              { label: 'Entry no', className: 'w-36' },
              { label: 'Narration' },
              { label: 'Debit', numeric: true },
              { label: 'Credit', numeric: true },
              { label: 'Balance', numeric: true },
            ]}
            rows={rows}
          />
        );
      }}
    </ReportBody>
  );
}

// --- trial balance ------------------------------------------------------------------------------

const TB_GROUPS: Record<string, string> = { '1': 'Assets', '2': 'Liabilities', '3': 'Capital and equity', '4': 'Income', '5': 'Expenses' };

export function TrialBalancePanel({ range }: { range: Range }) {
  const { result, csvPath } = useReport<TrialBalanceReport>('trial-balance', {
    ...range,
  });
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={() => 'Trial balance'}
      subtitle={(t) => `${period(t)} · ${t.rows.length} ledgers with a balance`}
      status={(t) => {
        const diff = t.totals.debitPaise - t.totals.creditPaise;
        return diff === 0 ? (
          <Pill tone="green" icon={CircleCheck} role="status">
            Balanced
          </Pill>
        ) : (
          <Pill tone="red" icon={CircleAlert} role="alert">
            NOT balanced — difference {money(Math.abs(diff))}
          </Pill>
        );
      }}
    >
      {(t) => {
        const groups = new Map<string, TrialBalanceReport['rows']>();
        for (const r of t.rows) {
          const g = TB_GROUPS[r.code[0] ?? ''] ?? 'Other';
          groups.set(g, [...(groups.get(g) ?? []), r]);
        }
        const rows: Row[] = [];
        for (const [g, list] of groups) {
          rows.push({ key: `g-${g}`, kind: 'group', cells: [g] });
          for (const r of list) rows.push({ key: r.code, cells: [
                <span className="tabular-nums text-slate-500">{r.code}</span>,
                <span className="text-slate-900">
                  <span className="mr-1.5 text-xs text-slate-500 tabular-nums sm:hidden">{r.code}</span>
                  {r.name}
                </span>,
                amt(r.debitPaise),
                amt(r.creditPaise),
                drCr(r.debitPaise - r.creditPaise),
              ] });
          const dr = list.reduce((s, r) => s + r.debitPaise, 0);
          const cr = list.reduce((s, r) => s + r.creditPaise, 0);
          rows.push({ key: `s-${g}`, kind: 'subtotal', cells: ['', `Total ${g.toLowerCase()}`, amt(dr), amt(cr), drCr(dr - cr)] });
        }
        if (rows.length) rows.push({ key: 'total', kind: 'total', cells: ['', 'Total', money(t.totals.debitPaise), money(t.totals.creditPaise), drCr(t.totals.debitPaise - t.totals.creditPaise)] });
        return (
          <FinTable
            label="Trial balance"
            empty="No balances in this period."
            cols={[{ label: 'Code', className: 'w-24', hideOnSmall: true }, { label: 'Account' }, { label: 'Debit', numeric: true, hideOnSmall: true, className: 'w-44' }, { label: 'Credit', numeric: true, hideOnSmall: true, className: 'w-44' }, { label: 'Balance', numeric: true, smallOnly: true }]}
            rows={rows}
          />
        );
      }}
    </ReportBody>
  );
}

// --- project cost -------------------------------------------------------------------------------

export function ProjectCostPanel({ range, projectId }: { range: Range; projectId: string }) {
  const { result, csvPath } = useReport<ProjectCostReport>('project-cost', {
    projectId,
    ...range,
  });
  return (
    <ReportBody state={result} csvPath={csvPath} title={() => 'Project cost'} subtitle={(r) => `${period(r)} · ${r.projects.length} ${r.projects.length === 1 ? 'project' : 'projects'}`}>
      {(r) =>
        r.projects.length === 0 ? (
          <EmptyState compact icon={FileSearch} title="No project costs in this period." />
        ) : (
          <div className="divide-y divide-slate-200">
            {r.projects.map((p) => {
              const share = p.revenuePaise > 0 ? Math.min(100, (p.totalCostPaise / p.revenuePaise) * 100) : 100;
              return (
                <section key={p.projectId} aria-label={`${p.projectCode} ${p.projectName}`}>
                  <div className="flex flex-wrap items-end justify-between gap-3 px-5 pt-5 pb-3">
                    <div>
                      <h3 className="text-[15px] font-semibold text-slate-900">
                        {p.projectCode} {p.projectName}
                      </h3>
                      <p className="mt-0.5 text-label text-slate-500 tabular-nums">
                        Cost {money(p.totalCostPaise)} of revenue {money(p.revenuePaise)}
                      </p>
                    </div>
                    <Badge tone={p.marginPaise < 0 ? 'red' : p.marginBps === null ? 'slate' : 'green'}>Margin %: {marginPct(p.marginBps)}</Badge>
                  </div>
                  <div className="mx-5 mb-4 h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                    <div className={cn('h-full rounded-full', p.marginPaise < 0 ? 'bg-red-500' : 'bg-blue-500')} style={{ width: `${share}%` }} />
                  </div>
                  <FinTable
                    label={`${p.projectCode} cost`}
                    cols={[{ label: 'Item' }, { label: 'Amount', numeric: true, className: 'w-48' }]}
                    rows={[
                      ...p.costs.map((c) => ({ key: c.code, cells: [`${c.code} ${c.name}`, money(c.paise)] })),
                      { key: 'total', kind: 'subtotal' as const, cells: ['Total cost', money(p.totalCostPaise)] },
                      { key: 'revenue', kind: 'subtotal' as const, cells: ['Revenue', money(p.revenuePaise)] },
                      {
                        key: 'margin',
                        kind: 'total' as const,
                        cells: ['Margin', <span className={p.marginPaise < 0 ? 'text-red-700' : 'text-emerald-700'}>{signed(p.marginPaise)}</span>],
                      },
                    ]}
                  />
                </section>
              );
            })}
          </div>
        )
      }
    </ReportBody>
  );
}

// --- GST summary --------------------------------------------------------------------------------

const HEADS: Head[] = ['cgst', 'sgst', 'igst'];

function GstSection({ title, side }: { title: string; side: GstSide }) {
  return (
    <section aria-label={title}>
      <h3 className="px-5 pt-5 pb-2 text-sm font-semibold text-slate-900">{title}</h3>
      <FinTable
        label={title}
        empty="Nothing in this month."
        cols={[{ label: 'Rate', className: 'w-28' }, { label: 'Head' }, { label: 'Taxable value', numeric: true }, { label: 'Tax', numeric: true }]}
        rows={[
          ...side.rows.map((r) => ({ key: `${r.gstBps}-${r.head}`, cells: [bpsLabel(r.gstBps), upper(r.head), money(r.taxablePaise), money(r.taxPaise)] })),
          ...(side.rows.length
            ? [{ key: 'tot', kind: 'subtotal' as const, cells: ['Total', HEADS.map((h) => `${upper(h)} ${money(side.totals[h])}`).join('  ·  '), '', money(HEADS.reduce((s, h) => s + side.totals[h], 0))] }]
            : []),
        ]}
      />
    </section>
  );
}

function HeadCard({ title, region, amounts, tone }: { title: string; region: string; amounts: HeadAmounts; tone: 'blue' | 'slate' }) {
  return (
    <section aria-label={region} className={cn('rounded-xl border p-4', tone === 'blue' ? 'border-blue-200 bg-blue-50/50' : 'border-slate-200 bg-slate-50/60')}>
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      <dl className="mt-3 space-y-1.5 text-sm tabular-nums">
        {HEADS.map((h) => (
          <div key={h} className="flex justify-between">
            <dt className="text-slate-600">{upper(h)}</dt>
            <dd className="text-slate-900">{money(amounts[h])}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function InputBill({ row }: { row: InputReversal }) {
  const supplier = row.sourceType === 'purchase_bill';
  return <>
    <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge tone="slate" size="sm">{supplier ? 'Supplier bill' : 'Contractor RA bill'}</Badge>
      {row.projectName && <span className="text-xs text-slate-600 wrap-anywhere">{row.projectName}</span>}
    </div>
    <h4 className="text-sm font-semibold wrap-anywhere">
      <Link className="text-blue-700 underline underline-offset-2" to={supplier ? '/bills/$id' : '/ra-bills/$id'} params={{ id: row.billId }}>{row.docNo}</Link>
    </h4>
  </>;
}

type ReversalRows = { kind: 'invoice'; rows?: InvoiceReversal[] } | { kind: 'input'; rows?: InputReversal[] };

function ReversalDifferences({ month, monthLabel, rows, kind, refreshing }: ReversalRows & { month: string; monthLabel: string; refreshing: boolean }) {
  if (!rows?.length) return null;
  const title = kind === 'input' ? 'Input tax reversal period differences' : 'Invoice reversal period differences';
  const movement = (paise: number) => `${paise < 0 ? '−' : paise > 0 ? '+' : ''}${money(Math.abs(paise))}`;
  return <section aria-label={title} className="space-y-4 p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="mt-1 text-sm text-slate-600">Tax movements for {monthLabel}</p>
      </div>
      <CsvButton path={`/api/reports/${kind}-reversals?${qs({ month })}&format=csv`} disabled={refreshing} />
    </div>
    <p className="max-w-3xl text-sm text-slate-600">
      {kind === 'input'
        ? 'These bills were reversed in a different month. Positive amounts show input tax posted to the ledger. Negative amounts show reversals.'
        : 'These invoices were cancelled in a different month. Their entries remain in the ledger.'}
      {' '}These figures are separate from the posted GST summary.
    </p>
    <div className="space-y-3">
      {rows.map(row => <article key={'billId' in row ? row.postingEntryId : row.invoiceId} aria-label={row.docNo} className="min-w-0 rounded-lg border border-slate-200 p-3 sm:p-4">
        <div className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="min-w-0">
            {'billId' in row ? <InputBill row={row} /> : <h4 className="text-sm font-semibold text-slate-900 wrap-anywhere">{row.docNo}</h4>}
            <dl className="mt-2 grid grid-cols-2 gap-3 text-sm">
              <div className="min-w-0"><dt className="text-label text-slate-500">{'postingDate' in row ? 'Posting date' : 'Invoice date'}</dt><dd className="mt-0.5 text-slate-700">{formatDate('postingDate' in row ? row.postingDate : row.invoiceDate)}</dd></div>
              <div className="min-w-0"><dt className="text-label text-slate-500">Reversal date</dt><dd className="mt-0.5 text-slate-700">{formatDate(row.reversalDate)}</dd></div>
            </dl>
          </div>
          <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-3">
            {HEADS.map(head => {
              const value = row[`${head}Paise`];
              return <div key={head} className="flex min-w-0 flex-wrap justify-between gap-x-3 sm:block">
                <dt className="text-label text-slate-500">{upper(head)}</dt>
                <dd className={cn('ml-auto max-w-full text-right font-medium tabular-nums wrap-anywhere sm:mt-0.5 sm:text-left', value < 0 ? 'text-red-700' : 'text-slate-900')}>{movement(value)}</dd>
              </div>;
            })}
          </dl>
        </div>
        {'postingEntryId' in row && <details className="mt-3 text-xs text-slate-600">
          <summary className="w-fit cursor-pointer py-1 font-medium">Journal references</summary>
          <dl className="mt-1 grid gap-2 wrap-anywhere sm:grid-cols-2">
            <div><dt>Posting</dt><dd className="mt-1 font-mono">{row.postingEntryId}</dd></div>
            <div><dt>Reversal</dt><dd className="mt-1 font-mono">{row.reversalEntryId}</dd></div>
          </dl>
        </details>}
      </article>)}
    </div>
  </section>;
}

/**
 * Pass 8, 1.5: credit to reverse on bills unpaid after 180 days (Rule 37), credit that may be
 * taken back once they are paid, and credit given back by debit notes above the month's input
 * (re-review N-3). Shown only when one of them has an amount; each is "CA to confirm the month".
 */
function ItcLines({ summary: g }: { summary: GstSummary }) {
  const lines = g.itcLines ?? [];
  if (!lines.some((l) => l.paise !== 0)) return null;
  const reverse = g.rule37?.reverse ?? [];
  const takeBack = g.rule37?.takeBack ?? [];
  return (
    <section aria-label="Credit to reverse or take back">
      <h3 className="px-5 pt-5 pb-2 text-sm font-semibold text-slate-900">Credit to reverse or take back</h3>
      <FinTable
        label="Credit to reverse or take back"
        cols={[{ label: 'Line' }, { label: 'Month' }, { label: 'Amount', numeric: true }]}
        rows={lines.map((l) => ({
          key: l.key,
          cells: [
            <span className="text-slate-900">{l.label}</span>,
            <Badge tone="amber" size="sm">
              {l.note}
            </Badge>,
            money(l.paise),
          ],
        }))}
      />
      {(reverse.length > 0 || takeBack.length > 0) && (
        <FinTable
          label="Bills unpaid after 180 days"
          minWidth="min-w-[720px]"
          cols={[{ label: 'Bill' }, { label: 'Supplier' }, { label: 'Day 180' }, { label: 'Unpaid', numeric: true }, { label: 'Input credit', numeric: true }, { label: 'To reverse', numeric: true }, { label: 'Take back', numeric: true }]}
          rows={[
            ...reverse.map((r) => ({
              key: `r-${r.billId}`,
              cells: [
                <Link to="/bills/$id" params={{ id: r.billId }} className="font-medium text-blue-700 hover:underline">
                  {r.billNo}
                </Link>,
                r.partyName,
                <span className="whitespace-nowrap tabular-nums">{formatDate(r.day180)}</span>,
                money(r.openPaise),
                money(r.itcPaise),
                money(r.reversePaise),
                '',
              ],
            })),
            ...takeBack.map((r) => ({
              key: `t-${r.billId}`,
              cells: [
                <Link to="/bills/$id" params={{ id: r.billId }} className="font-medium text-blue-700 hover:underline">
                  {r.billNo}
                </Link>,
                '',
                '',
                '',
                '',
                '',
                money(r.takeBackPaise),
              ],
            })),
          ]}
        />
      )}
    </section>
  );
}

export function GstPanel({ month }: { month: string }) {
  const { result, csvPath } = useReport<GstSummary>('gst-summary', { month });
  const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <ReportBody state={result} csvPath={csvPath} downloadDisabled={result.isFetching} status={() => result.isFetching ? <span role="status" className="text-xs text-slate-600">Refreshing…</span> : null} title={() => 'GST summary'} subtitle={(g) => `${monthName(g.month)} · output tax, input credit and what is payable`}>
      {(g) => (
        <div className="divide-y divide-slate-200">
          <GstSection title="Output tax (sales)" side={g.output} />
          <GstSection title={g.debitNotes?.rows.length ? 'Input tax credit (purchases, less debit notes)' : 'Input tax credit (purchases)'} side={g.input} />
          {!!g.debitNotes?.rows.length && <GstSection title="Less: debit notes" side={g.debitNotes} />}
          <section aria-label="Utilisation">
            <h3 className="px-5 pt-5 pb-2 text-sm font-semibold text-slate-900">Credit utilisation</h3>
            <FinTable
              label="Credit utilisation"
              empty="No credit was set off."
              cols={[{ label: 'Credit of' }, { label: 'Set off against' }, { label: 'Amount', numeric: true }]}
              rows={g.utilisation.map((u) => ({ key: `${u.from}-${u.to}`, cells: [upper(u.from), upper(u.to), money(u.paise)] }))}
            />
          </section>
          <div className="grid gap-4 p-5 md:grid-cols-2">
            <HeadCard title="Net payable" region="Net payable" amounts={g.netPayable} tone="blue" />
            <HeadCard title="Credit carried forward" region="Carry forward" amounts={g.carryForward} tone="slate" />
          </div>
          <ItcLines summary={g} />
          <ReversalDifferences kind="invoice" month={g.month} monthLabel={monthName(g.month)} rows={g.invoiceReversals} refreshing={result.isFetching} />
          <ReversalDifferences kind="input" month={g.month} monthLabel={monthName(g.month)} rows={g.inputReversals} refreshing={result.isFetching} />
        </div>
      )}
    </ReportBody>
  );
}
