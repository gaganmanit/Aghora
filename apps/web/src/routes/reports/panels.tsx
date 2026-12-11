import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '../../api';
import { DataTable, type Column } from '../../components/DataTable';
import { ErrorBanner } from '../../components/ErrorBanner';
import { bpsLabel } from '../../masterData';
import { CsvButton } from './controls';
import { drCr, marginPct, qs, showDate, type Range } from './params';
import type { DaybookEntry, DaybookReport, GstSide, GstSummary, Head, HeadAmounts, LedgerReport, ProjectCostReport, TrialBalanceReport } from './types';

/** Loads one report as JSON; `enabled` false keeps it idle until its filters are complete. */
function useReport<T>(name: string, params: Record<string, string | undefined>, enabled = true) {
  const query = qs(params);
  const path = `/api/reports/${name}?${query}`;
  const csvPath = `/api/reports/${name}?${query}&format=csv`;
  const result = useQuery({
    queryKey: ['report', name, query],
    queryFn: () => api<T>(path),
    enabled,
  });
  return { result, csvPath };
}

/** Frame shared by every report: error, loading, CSV button, then the body. */
function ReportBody<T>({ state, csvPath, children }: { state: ReturnType<typeof useReport<T>>['result']; csvPath: string; children: (data: T) => ReactNode }) {
  return (
    <div className="space-y-4">
      <ErrorBanner error={state.error} />
      {state.isPending && state.fetchStatus !== 'idle' && <p>Loading…</p>}
      {state.data && (
        <>
          <CsvButton path={csvPath} />
          {children(state.data)}
        </>
      )}
    </div>
  );
}

const money = (paise: number) => formatINR(paise);
const upper = (h: string) => h.toUpperCase();

// --- day book -----------------------------------------------------------------------------------

type DaybookRow = {
  key: string;
  entry: DaybookEntry;
  line: DaybookEntry['lines'][number];
};

const DAYBOOK_COLUMNS: Column<DaybookRow>[] = [
  { header: 'Date', cell: (r) => showDate(r.entry.date) },
  { header: 'Entry no', cell: (r) => r.entry.entryNo },
  { header: 'Narration', cell: (r) => r.entry.narration },
  {
    header: 'Account',
    cell: (r) => `${r.line.accountCode} ${r.line.accountName}`,
  },
  { header: 'Party', cell: (r) => r.line.partyName ?? '' },
  { header: 'Project', cell: (r) => r.line.projectCode ?? '' },
  {
    header: 'Debit',
    numeric: true,
    cell: (r) => (r.line.debitPaise ? money(r.line.debitPaise) : ''),
  },
  {
    header: 'Credit',
    numeric: true,
    cell: (r) => (r.line.creditPaise ? money(r.line.creditPaise) : ''),
  },
];

export function DaybookPanel({ range }: { range: Range }) {
  const { result, csvPath } = useReport<DaybookReport>('daybook', { ...range });
  return (
    <ReportBody state={result} csvPath={csvPath}>
      {(d) => (
        <DataTable
          columns={DAYBOOK_COLUMNS}
          rows={d.entries.flatMap((entry) =>
            entry.lines.map((line, i) => ({
              key: `${entry.id}-${i}`,
              entry,
              line,
            })),
          )}
          rowKey={(r) => r.key}
          empty="No entries in this period."
        />
      )}
    </ReportBody>
  );
}

// --- ledger -------------------------------------------------------------------------------------

type LedgerLine = {
  key: string;
  date: string;
  entryNo: string;
  narration: string;
  debit: number;
  credit: number;
  balance: number | null;
  bold?: boolean;
};

const LEDGER_COLUMNS: Column<LedgerLine>[] = [
  {
    header: 'Date',
    cell: (r) => (r.bold ? <strong>{showDate(r.date)}</strong> : showDate(r.date)),
  },
  { header: 'Entry no', cell: (r) => r.entryNo },
  {
    header: 'Narration',
    cell: (r) => (r.bold ? <strong>{r.narration}</strong> : r.narration),
  },
  {
    header: 'Debit',
    numeric: true,
    cell: (r) => (r.debit ? money(r.debit) : ''),
  },
  {
    header: 'Credit',
    numeric: true,
    cell: (r) => (r.credit ? money(r.credit) : ''),
  },
  {
    header: 'Balance',
    numeric: true,
    cell: (r) => (r.balance === null ? '' : r.bold ? <strong>{drCr(r.balance)}</strong> : drCr(r.balance)),
  },
];

export function LedgerPanel({ range, accountId, partyId, projectId }: { range: Range; accountId: string; partyId: string; projectId: string }) {
  const { result, csvPath } = useReport<LedgerReport>('ledger', { accountId, partyId, projectId, ...range }, !!accountId);
  if (!accountId)
    return <p className="rounded-lg border border-dashed border-slate-400 p-6 text-center text-slate-700">Choose an account to see its ledger.</p>;
  return (
    <ReportBody state={result} csvPath={csvPath}>
      {(l) => {
        const lines: LedgerLine[] = [
          {
            key: 'open',
            date: l.from,
            entryNo: '',
            narration: 'Opening balance',
            debit: 0,
            credit: 0,
            balance: l.openingPaise,
            bold: true,
          },
          ...l.rows.map((r, i) => ({
            key: `r${i}`,
            date: r.date,
            entryNo: r.entryNo,
            narration: r.narration,
            debit: r.debitPaise,
            credit: r.creditPaise,
            balance: r.balancePaise,
          })),
          {
            key: 'close',
            date: l.to,
            entryNo: '',
            narration: 'Closing balance',
            debit: 0,
            credit: 0,
            balance: l.closingPaise,
            bold: true,
          },
        ];
        return (
          <>
            <h2 className="text-lg font-semibold">
              {l.accountCode} {l.accountName}
            </h2>
            <DataTable columns={LEDGER_COLUMNS} rows={lines} rowKey={(r) => r.key} />
          </>
        );
      }}
    </ReportBody>
  );
}

// --- trial balance ------------------------------------------------------------------------------

type TbRow = TrialBalanceReport['rows'][number];

const TB_COLUMNS: Column<TbRow>[] = [
  { header: 'Code', cell: (r) => r.code },
  { header: 'Account', cell: (r) => r.name },
  {
    header: 'Debit',
    numeric: true,
    cell: (r) => (r.debitPaise ? money(r.debitPaise) : ''),
  },
  {
    header: 'Credit',
    numeric: true,
    cell: (r) => (r.creditPaise ? money(r.creditPaise) : ''),
  },
];

export function TrialBalancePanel({ range }: { range: Range }) {
  const { result, csvPath } = useReport<TrialBalanceReport>('trial-balance', {
    ...range,
  });
  return (
    <ReportBody state={result} csvPath={csvPath}>
      {(t) => {
        const diff = t.totals.debitPaise - t.totals.creditPaise;
        return (
          <>
            {diff === 0 ? (
              <div role="status" className="rounded-lg border border-green-400 bg-green-50 p-3 font-medium text-green-950">
                Balanced
              </div>
            ) : (
              <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 font-medium text-red-900">
                NOT balanced — difference {money(Math.abs(diff))}
              </div>
            )}
            <DataTable columns={TB_COLUMNS} rows={t.rows} rowKey={(r) => r.code} empty="No balances in this period." />
            <dl className="flex justify-end gap-8 text-base font-semibold tabular-nums">
              <div className="text-right">
                <dt className="text-sm font-medium text-slate-700">Total debit</dt>
                <dd>{money(t.totals.debitPaise)}</dd>
              </div>
              <div className="text-right">
                <dt className="text-sm font-medium text-slate-700">Total credit</dt>
                <dd>{money(t.totals.creditPaise)}</dd>
              </div>
            </dl>
          </>
        );
      }}
    </ReportBody>
  );
}

// --- project cost -------------------------------------------------------------------------------

type CostLine = { key: string; label: string; paise: number; bold?: boolean };

const COST_COLUMNS: Column<CostLine>[] = [
  {
    header: 'Item',
    cell: (r) => (r.bold ? <strong>{r.label}</strong> : r.label),
  },
  {
    header: 'Amount',
    numeric: true,
    cell: (r) => (r.bold ? <strong>{money(r.paise)}</strong> : money(r.paise)),
  },
];

export function ProjectCostPanel({ range, projectId }: { range: Range; projectId: string }) {
  const { result, csvPath } = useReport<ProjectCostReport>('project-cost', {
    projectId,
    ...range,
  });
  return (
    <ReportBody state={result} csvPath={csvPath}>
      {(r) =>
        r.projects.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-400 p-6 text-center text-slate-700">No project costs in this period.</p>
        ) : (
          <div className="space-y-6">
            {r.projects.map((p) => (
              <section key={p.projectId} aria-label={`${p.projectCode} ${p.projectName}`} className="space-y-2">
                <h2 className="text-lg font-semibold">
                  {p.projectCode} {p.projectName}
                </h2>
                <DataTable
                  columns={COST_COLUMNS}
                  rows={[
                    ...p.costs.map((c) => ({
                      key: c.code,
                      label: `${c.code} ${c.name}`,
                      paise: c.paise,
                    })),
                    {
                      key: 'total',
                      label: 'Total cost',
                      paise: p.totalCostPaise,
                      bold: true,
                    },
                    {
                      key: 'revenue',
                      label: 'Revenue',
                      paise: p.revenuePaise,
                      bold: true,
                    },
                    {
                      key: 'margin',
                      label: 'Margin',
                      paise: p.marginPaise,
                      bold: true,
                    },
                  ]}
                  rowKey={(c) => c.key}
                />
                <p className="text-right font-medium tabular-nums">Margin %: {marginPct(p.marginBps)}</p>
              </section>
            ))}
          </div>
        )
      }
    </ReportBody>
  );
}

// --- GST summary --------------------------------------------------------------------------------

type GstRow = GstSide['rows'][number];

const GST_COLUMNS: Column<GstRow>[] = [
  { header: 'Rate', cell: (r) => bpsLabel(r.gstBps) },
  { header: 'Head', cell: (r) => upper(r.head) },
  {
    header: 'Taxable value',
    numeric: true,
    cell: (r) => money(r.taxablePaise),
  },
  { header: 'Tax', numeric: true, cell: (r) => money(r.taxPaise) },
];

const HEADS: Head[] = ['cgst', 'sgst', 'igst'];

function HeadTotals({ totals }: { totals: HeadAmounts }) {
  return <p className="text-right text-sm tabular-nums text-slate-800">{HEADS.map((h) => `${upper(h)} ${money(totals[h])}`).join('  ·  ')}</p>;
}

function GstSection({ title, side }: { title: string; side: GstSide }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <DataTable columns={GST_COLUMNS} rows={side.rows} rowKey={(r) => `${r.gstBps}-${r.head}`} empty="Nothing in this month." />
      <HeadTotals totals={side.totals} />
    </section>
  );
}

type HeadRow = { head: Head };
const HEAD_COLUMNS = (title: string, amounts: HeadAmounts): Column<HeadRow>[] => [
  { header: title, cell: (r) => upper(r.head) },
  { header: 'Amount', numeric: true, cell: (r) => money(amounts[r.head]) },
];

export function GstPanel({ month }: { month: string }) {
  const { result, csvPath } = useReport<GstSummary>('gst-summary', { month });
  return (
    <ReportBody state={result} csvPath={csvPath}>
      {(g) => (
        <div className="space-y-6">
          <GstSection title="Output tax (sales)" side={g.output} />
          <GstSection title="Input tax credit (purchases)" side={g.input} />
          <section aria-label="Utilisation" className="space-y-2">
            <h2 className="text-lg font-semibold">Credit utilisation</h2>
            <DataTable
              columns={[
                { header: 'Credit of', cell: (u) => upper(u.from) },
                { header: 'Set off against', cell: (u) => upper(u.to) },
                {
                  header: 'Amount',
                  numeric: true,
                  cell: (u) => money(u.paise),
                },
              ]}
              rows={g.utilisation}
              rowKey={(u) => `${u.from}-${u.to}`}
              empty="No credit was set off."
            />
          </section>
          <div className="grid gap-6 md:grid-cols-2">
            <section aria-label="Net payable" className="space-y-2">
              <h2 className="text-lg font-semibold">Net payable</h2>
              <DataTable columns={HEAD_COLUMNS('Head', g.netPayable)} rows={HEADS.map((head) => ({ head }))} rowKey={(r) => r.head} />
            </section>
            <section aria-label="Carry forward" className="space-y-2">
              <h2 className="text-lg font-semibold">Credit carried forward</h2>
              <DataTable columns={HEAD_COLUMNS('Head', g.carryForward)} rows={HEADS.map((head) => ({ head }))} rowKey={(r) => r.head} />
            </section>
          </div>
        </div>
      )}
    </ReportBody>
  );
}
