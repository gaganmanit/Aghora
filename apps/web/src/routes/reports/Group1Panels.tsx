import { TDS_SECTION_393_NOTE, TDS_SECTION_LABEL, type CashLimitKind, type TdsSection } from '@aghora/shared';
import { Badge, Callout, formatDate } from '../../components/ui';
import { FinTable, money, ReportBody, useReport } from './panels';
import { TanLine } from './TanLine';

/** Pass 9, 1.4: GET /api/reports/tds-quarter */
export interface TdsQuarterReport {
  fy: string;
  /** Pass 11, 1.3: the firm's TAN, or null until it is entered in Settings. */
  tan?: string | null;
  quarter: 1 | 2 | 3 | 4;
  from: string;
  to: string;
  dueOn: string;
  note: string;
  deductions: Array<{
    section: string;
    partyId: string | null;
    deductee: string;
    pan: string | null;
    note: string | null;
    date: string;
    amountCreditedPaise: number | null;
    tdsPaise: number;
    rateBps: number | null;
    document: string;
    /** A deduction of an earlier quarter cancelled in this one (negative TDS). */
    correction?: string | null;
  }>;
  challans: Array<{ month: string; depositedPaise: number; challan: { date: string; reference: string } | null }>;
}

/** Pass 9, 1.2: GET /api/reports/cash-limits */
export interface CashLimitsReport {
  month: string;
  from: string;
  to: string;
  paymentLimitPaise: number;
  receiptLimitPaise: number;
  note: string;
  rows: Array<{ kind: CashLimitKind; label: string; partyId: string; partyName: string; date: string; totalPaise: number; docNos: string[] }>;
}

export const QUARTERS = [
  { id: '1', label: 'Q1 April to June' },
  { id: '2', label: 'Q2 July to September' },
  { id: '3', label: 'Q3 October to December' },
  { id: '4', label: 'Q4 January to March' },
] as const;

const sectionName = (s: string) => (s === '194H' ? '194H commission' : (TDS_SECTION_LABEL[s as TdsSection] ?? s));
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const pct = (bps: number | null) => (bps === null ? '' : `${bps / 100}%`);

/** The quarter's TDS statement working: deductions with PAN, then each month's challan. */
export function TdsQuarterPanel({ fy, quarter }: { fy: string; quarter: string }) {
  const { result, csvPath } = useReport<TdsQuarterReport>('tds-quarter', { fy, quarter });
  return (
    <ReportBody
      state={result}
      csvPath={csvPath}
      title={(d) => `TDS statement working ${d.fy} Q${d.quarter}`}
      subtitle={(d) => `${formatDate(d.from)} – ${formatDate(d.to)} · due ${formatDate(d.dueOn)}`}
    >
      {(d) => (
        <div className="space-y-4 pb-4">
          <TanLine tan={d.tan} />
          <Callout tone="info" className="mx-4 sm:mx-5">
            <p>{d.note}</p>
            <p className="text-xs text-amber-800">{TDS_SECTION_393_NOTE}</p>
          </Callout>
          <FinTable
            label="TDS deductions in the quarter"
            minWidth="min-w-[880px]"
            empty="No TDS deducted in this quarter."
            cols={[
              { label: 'Section' },
              { label: 'Deductee' },
              { label: 'PAN' },
              { label: 'Date' },
              { label: 'Amount credited', numeric: true },
              { label: 'TDS', numeric: true },
              { label: 'Rate', numeric: true },
              { label: 'Document' },
            ]}
            rows={d.deductions.map((x, i) => ({
              key: `${x.document}-${i}`,
              cells: [
                sectionName(x.section),
                <span className="text-slate-900">{x.deductee}</span>,
                x.pan ? <span className="tabular-nums">{x.pan}</span> : <span className="text-amber-800">{x.note}</span>,
                <span className="whitespace-nowrap tabular-nums">{formatDate(x.date)}</span>,
                x.amountCreditedPaise === null ? '' : money(x.amountCreditedPaise),
                money(x.tdsPaise),
                pct(x.rateBps),
                x.correction ? (
                  <span>
                    <span className="whitespace-nowrap tabular-nums">{x.document}</span>
                    <span className="block text-xs text-amber-800">{x.correction}</span>
                  </span>
                ) : (
                  <span className="whitespace-nowrap tabular-nums">{x.document}</span>
                ),
              ],
            }))}
          />
          <FinTable
            label="Challans of the quarter"
            minWidth="min-w-[560px]"
            cols={[{ label: 'Month' }, { label: 'Deposited', numeric: true }, { label: 'Challan date' }, { label: 'Challan' }]}
            rows={d.challans.map((c) => ({
              key: c.month,
              cells: [
                <span className="whitespace-nowrap">{monthLabel(c.month)}</span>,
                money(c.depositedPaise),
                c.challan ? <span className="tabular-nums">{formatDate(c.challan.date)}</span> : '',
                c.challan ? <span className="tabular-nums">{c.challan.reference}</span> : <Badge tone="amber">Challan not recorded</Badge>,
              ],
            }))}
          />
        </div>
      )}
    </ReportBody>
  );
}

/** Cash payments over ₹10,000 a day to one person and cash receipts of ₹2 lakh, for a month. */
export function CashLimitsPanel({ month }: { month: string }) {
  const { result, csvPath } = useReport<CashLimitsReport>('cash-limits', { month });
  return (
    <ReportBody state={result} csvPath={csvPath} title={() => 'Cash above the limits'} subtitle={(d) => `${formatDate(d.from)} – ${formatDate(d.to)} · posted vouchers`}>
      {(d) => (
        <div className="space-y-4 pb-4">
          <Callout tone="info" className="mx-4 mt-3 sm:mx-5">
            {d.note}
          </Callout>
          <FinTable
            label="Cash above the limits"
            minWidth="min-w-[720px]"
            empty="No cash above the limits in this month."
            cols={[{ label: 'Date' }, { label: 'Party' }, { label: 'What' }, { label: 'Total', numeric: true }, { label: 'Vouchers' }]}
            rows={d.rows.map((r) => ({
              key: `${r.kind}-${r.partyId}-${r.date}`,
              cells: [
                <span className="whitespace-nowrap tabular-nums">{formatDate(r.date)}</span>,
                <span className="text-slate-900">{r.partyName}</span>,
                <Badge tone={r.kind === 'receipt' ? 'red' : 'amber'}>{r.label}</Badge>,
                money(r.totalPaise),
                <span className="tabular-nums">{r.docNos.join(', ')}</span>,
              ],
            }))}
          />
        </div>
      )}
    </ReportBody>
  );
}
