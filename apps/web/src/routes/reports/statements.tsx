import { TDS_2025_NOTE, TDS_SECTION_LABEL, type TdsSection } from '@aghora/shared';
import { Link } from '@tanstack/react-router';
import { CircleAlert, CircleCheck, FileSearch } from 'lucide-react';
import { Badge, Callout, EmptyState, formatDate } from '../../components/ui';
import { amt, FinTable, money, period, Pill, ReportBody, signed, useReport, type Row } from './panels';
import { TanLine } from './TanLine';
import type { BalanceSheetReport, MsmeDuesReport, MsmeYearEndReport, ProfitLossReport, StatementGroup, TdsRegisterReport } from './types';
import type { Range } from './params';

/** Group rows, then each account under it, then the group's total; a group with no accounts is one line. */
/** `section` is the heading already shown above: a group with that same name shows only its accounts. */
function groupRows(prefix: string, groups: StatementGroup[], section?: string): Row[] {
  const rows: Row[] = [];
  for (const g of groups) {
    const sameAsSection = !!section && g.name.toLowerCase() === section.toLowerCase();
    if (!g.children?.length) {
      rows.push({ key: `${prefix}-${g.code || g.name}`, cells: [<span className="text-slate-900">{g.name}</span>, signed(g.amountPaise)] });
      continue;
    }
    if (!sameAsSection) rows.push({ key: `${prefix}-g-${g.code}`, kind: 'group', cells: [g.name] });
    for (const c of g.children)
      rows.push({
        key: `${prefix}-${c.code}`,
        cells: [
          <span className="text-slate-900">
            <span className="mr-1.5 text-xs text-slate-500 tabular-nums">{c.code}</span>
            {c.name}
          </span>,
          signed(c.amountPaise),
        ],
      });
    if (!sameAsSection) rows.push({ key: `${prefix}-s-${g.code}`, kind: 'subtotal', cells: [`Total ${g.name.toLowerCase()}`, signed(g.amountPaise)] });
  }
  return rows;
}

const STATEMENT_COLS = [{ label: 'Particulars' }, { label: 'Amount', numeric: true, className: 'w-44' }];

export function ProfitLossPanel({ range }: { range: Range }) {
  const { result, csvPath } = useReport<ProfitLossReport>('profit-loss', { ...range });
  return (
    <ReportBody state={result} csvPath={csvPath} title={() => 'Profit and loss'} subtitle={(d) => `${period(d)} · posted entries only`}>
      {(d) => {
        const rows: Row[] = [
          { key: 'h-income', kind: 'subtotal', cells: ['Income', ''] },
          ...groupRows('i', d.income, 'Income'),
          { key: 't-income', kind: 'subtotal', cells: ['Total income', money(d.totalIncomePaise)] },
          { key: 'h-exp', kind: 'subtotal', cells: ['Expenses', ''] },
          ...groupRows('e', d.expenses, 'Expenses'),
          { key: 't-exp', kind: 'subtotal', cells: ['Total expenses', money(d.totalExpensePaise)] },
          { key: 'profit', kind: 'total', cells: [d.profitPaise < 0 ? 'Loss' : 'Profit', d.profitPaise < 0 ? <span className="text-red-700">{money(-d.profitPaise)}</span> : money(d.profitPaise)] },
        ];
        return <FinTable label="Profit and loss" cols={STATEMENT_COLS} rows={rows} />;
      }}
    </ReportBody>
  );
}

export function BalanceSheetPanel({ asOf }: { asOf: string }) {
  const { result, csvPath } = useReport<BalanceSheetReport>('balance-sheet', { asOf });
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={() => 'Balance sheet'}
      subtitle={(d) => `As on ${formatDate(d.asOf)} · this year's profit counted from ${formatDate(d.fyStart)}`}
      status={(d) => {
        const diff = d.totalAssetsPaise - d.totalLiabilitiesAndFundsPaise;
        return diff === 0 ? (
          <Pill tone="green" icon={CircleCheck} role="status">
            Both sides agree
          </Pill>
        ) : (
          <Pill tone="red" icon={CircleAlert} role="alert">
            Sides differ by {money(Math.abs(diff))}
          </Pill>
        );
      }}
    >
      {(d) => (
        <div className="grid lg:grid-cols-2 lg:divide-x lg:divide-slate-200">
          <FinTable
            label="Assets"
            cols={[{ label: 'Assets' }, STATEMENT_COLS[1]!]}
            rows={[...groupRows('a', d.assets, 'Assets'), { key: 'total', kind: 'total', cells: ['Total assets', money(d.totalAssetsPaise)] }]}
          />
          <FinTable
            label="Liabilities and partners' funds"
            cols={[{ label: "Liabilities and partners' funds" }, STATEMENT_COLS[1]!]}
            rows={[
              { key: 'h-l', kind: 'subtotal', cells: ['Liabilities', ''] },
              ...groupRows('l', d.liabilities, 'Liabilities'),
              { key: 'h-f', kind: 'subtotal', cells: ["Partners' funds", ''] },
              ...groupRows('f', d.funds),
              { key: 'total', kind: 'total', cells: ['Total liabilities and funds', money(d.totalLiabilitiesAndFundsPaise)] },
            ]}
          />
        </div>
      )}
    </ReportBody>
  );
}

const TDS_STATUS = {
  paid: { tone: 'green', label: 'Paid' },
  due: { tone: 'amber', label: 'Due' },
  overdue: { tone: 'red', label: 'Overdue' },
} as const;

const sectionLabel = (s: string) => (s === '194H' ? '194H commission' : (TDS_SECTION_LABEL[s as TdsSection] ?? s));
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function TdsRegisterPanel({ fy }: { fy: string }) {
  const { result, csvPath } = useReport<TdsRegisterReport>('tds-register', { fy });
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={(d) => `TDS register ${d.fy}`}
      subtitle={() => 'Deducted on bills, RA bills and commission, against deposits. Due on the 7th of the next month; March is due 30 April.'}
    >
      {(d) => {
        if (d.months.length === 0)
          return (
            <>
              <TanLine tan={d.tan} />
              <EmptyState compact icon={FileSearch} title="No TDS in this year." />
            </>
          );
        const short = d.months.reduce((s, m) => s + m.shortPaise, 0);
        return (
          <div className="space-y-4 pb-4">
            <TanLine tan={d.tan} />
            <p className="px-4 text-sm text-slate-600 sm:px-5">Deposits are applied to the oldest month first.</p>
            <p className="px-4 text-xs text-amber-800 sm:px-5">{TDS_2025_NOTE}</p>
            <FinTable
              label="TDS by month"
              minWidth="min-w-[720px]"
              cols={[{ label: 'Month' }, { label: 'Section' }, { label: 'Deducted', numeric: true }, { label: 'Deposited', numeric: true }, { label: 'Short', numeric: true }, { label: 'Due on' }, { label: 'Status' }]}
              rows={[
                ...d.months.map((m) => ({
                  key: `${m.month}-${m.section}`,
                  cells: [
                    <span className="whitespace-nowrap">{monthLabel(m.month)}</span>,
                    sectionLabel(m.section),
                    money(m.deductedPaise),
                    amt(m.depositedPaise),
                    amt(m.shortPaise),
                    <span className="whitespace-nowrap tabular-nums">{formatDate(m.dueOn)}</span>,
                    <Badge tone={TDS_STATUS[m.status].tone}>{TDS_STATUS[m.status].label}</Badge>,
                  ],
                })),
                { key: 'total', kind: 'total' as const, cells: ['Total', '', money(d.months.reduce((s, m) => s + m.deductedPaise, 0)), money(d.months.reduce((s, m) => s + m.depositedPaise, 0)), money(short), '', ''] },
              ]}
            />
            {d.parties.length > 0 && (
              <FinTable
                label="TDS by party"
                minWidth="min-w-[640px]"
                cols={[{ label: 'Party' }, { label: 'PAN' }, { label: 'Section' }, { label: 'Deducted', numeric: true }]}
                rows={d.parties.map((p) => ({
                  key: `${p.partyId}-${p.section}`,
                  cells: [
                    <span className="text-slate-900">{p.name}</span>,
                    p.pan ? <span className="tabular-nums">{p.pan}</span> : <span className="text-amber-800">{p.note}</span>,
                    sectionLabel(p.section),
                    money(p.deductedPaise),
                  ],
                }))}
              />
            )}
          </div>
        );
      }}
    </ReportBody>
  );
}

const MSME_LABEL = { micro: 'Micro', small: 'Small', medium: 'Medium' } as const;
const daysText = (n: number) => (n < 0 ? `${-n} ${n === -1 ? 'day' : 'days'} late` : n === 0 ? 'Due today' : `${n} ${n === 1 ? 'day' : 'days'} left`);

/** Pass 10, 1.9: "As on 31 March" switch for the small supplier dues. */
function YearEndSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="inline-flex items-center gap-2 rounded-lg px-1 py-1 text-sm font-medium text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
    >
      <span className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${on ? 'bg-blue-600' : 'bg-slate-300'}`} aria-hidden="true">
        <span className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-4' : 'translate-x-0.5'}`} />
      </span>
      As on 31 March
    </button>
  );
}

export function MsmeDuesPanel({ yearEnd = false, onYearEnd }: { yearEnd?: boolean; onYearEnd?: (on: boolean) => void }) {
  const { result, csvPath } = useReport<MsmeDuesReport>('msme-dues', {}, !yearEnd);
  const end = useReport<MsmeYearEndReport>('msme-dues', { asOf: 'year-end' }, yearEnd);
  const toggle = onYearEnd && (
    <div className="flex justify-end px-4 pt-3 sm:px-5">
      <YearEndSwitch on={yearEnd} onChange={onYearEnd} />
    </div>
  );
  if (yearEnd)
    return (
      <ReportBody
        state={end.result}
        csvPath={end.csvPath}
        title={() => 'Small supplier dues as on 31 March'}
        subtitle={(d) => `Bills of micro and small suppliers whose limit falls by ${formatDate(d.yearEnd)}: ${d.bills.length} ${d.bills.length === 1 ? 'bill' : 'bills'}, ${money(d.totalPaise)}.`}
      >
        {(d) => (
          <div className="space-y-4 pb-4">
            {toggle}
            <Callout tone="warning" className="mx-4 sm:mx-5">
              {d.note}
            </Callout>
            <FinTable
              label="Small supplier dues as on 31 March"
              minWidth="min-w-[760px]"
              empty="Nothing falls due by 31 March."
              cols={[{ label: 'Supplier' }, { label: 'Bill' }, { label: 'Pay by' }, { label: 'Outstanding', numeric: true }, { label: 'Status' }]}
              rows={d.bills.map((b) => ({
                key: b.billId,
                cells: [
                  <span className="text-slate-900">
                    {b.partyName} <span className="text-xs text-slate-500">({MSME_LABEL[b.msmeType]})</span>
                  </span>,
                  <Link to="/bills/$id" params={{ id: b.billId }} className="text-blue-700 hover:underline">
                    {b.billNo ?? 'Bill'}
                  </Link>,
                  <span className="whitespace-nowrap tabular-nums">{formatDate(b.dueDate)}</span>,
                  money(b.outstandingPaise),
                  <Badge tone={b.label === 'Past its limit' ? 'red' : 'amber'}>{b.label}</Badge>,
                ],
              }))}
            />
          </div>
        )}
      </ReportBody>
    );
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={() => 'Small supplier dues'}
      subtitle={(d) => `Unpaid bills of micro and small suppliers as on ${formatDate(d.today)}. Pay within the agreed credit, at most 45 days (15 days if none was agreed).`}
    >
      {(d) => (
        <div className="space-y-4 pb-4">
          {toggle}
          <Callout tone="info" className="mx-4 mt-3 sm:mx-5">
            {d.note}
          </Callout>
          <FinTable
            label="Small supplier dues"
            minWidth="min-w-[760px]"
            empty="No unpaid bills of micro or small suppliers."
            cols={[{ label: 'Supplier' }, { label: 'Bill' }, { label: 'Bill date' }, { label: 'Pay by' }, { label: 'Outstanding', numeric: true }, { label: 'Days' }, { label: 'Status' }]}
            rows={d.bills.map((b) => ({
              key: b.billId,
              cells: [
                <span className="text-slate-900">
                  {b.partyName} <span className="text-xs text-slate-500">({MSME_LABEL[b.msmeType]})</span>
                </span>,
                <Link to="/bills/$id" params={{ id: b.billId }} className="text-blue-700 hover:underline">
                  {b.billNo ?? 'Bill'}
                </Link>,
                <span className="whitespace-nowrap tabular-nums">{formatDate(b.billDate)}</span>,
                <span className="whitespace-nowrap tabular-nums">{formatDate(b.dueDate)}</span>,
                money(b.outstandingPaise),
                <span className="whitespace-nowrap">{daysText(b.daysLeft)}</span>,
                <Badge tone={b.status === 'Late' ? 'red' : 'amber'}>{b.status}</Badge>,
              ],
            }))}
          />
          {d.mediumSuppliers.length > 0 && (
            <p className="px-4 text-sm text-slate-600 sm:px-5">
              Medium suppliers are not listed: {d.mediumSuppliers.map((s) => s.name).join(', ')}.
            </p>
          )}
        </div>
      )}
    </ReportBody>
  );
}
