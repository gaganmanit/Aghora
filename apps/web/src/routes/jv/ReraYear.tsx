import { formatINR, fyOf } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { csvRupees, downloadCsv } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { todayIst } from '../../workflow';
import { FyPicker } from '../reports/controls';

/** GET /api/projects/:id/rera-year?fy= (Pass 10, 2.6). */
export interface ReraYear {
  fy: string;
  from: string;
  to: string;
  projectCode: string;
  projectName: string;
  reraNo: string | null;
  accountName: string | null;
  accountCode: string | null;
  accountFrom: string | null;
  countedFrom: string;
  openingPaise: number;
  collectedPaise: number;
  requiredPaise: number;
  depositedPaise: number;
  withdrawals: Array<{ date: string; voucherNo: string; narration: string; paise: number }>;
  withdrawnPaise: number;
  closingPaise: number;
  beforeDesignationPaise: number;
  ledgerPaise: number;
  note: string;
  beforeNote: string;
}

export const reraYearKey = (projectId: string, fy: string) => ['projects', projectId, 'rera-year', fy] as const;
const fyText = (fy: string) => `FY 20${fy}`;

/** The figures in order, as the page, the print and the CSV show them. */
export function reraYearRows(r: ReraYear): Array<{ label: string; paise: number; strong?: boolean; muted?: boolean }> {
  return [
    { label: `Opening balance on ${formatDate(r.countedFrom)}`, paise: r.openingPaise },
    { label: 'Deposited in the year', paise: r.depositedPaise },
    { label: 'Withdrawn in the year', paise: r.withdrawnPaise },
    { label: `Closing balance on ${formatDate(r.to)} (counted)`, paise: r.closingPaise, strong: true },
    { label: `Before designation on ${r.accountFrom ? formatDate(r.accountFrom) : '—'} (${r.beforeNote})`, paise: r.beforeDesignationPaise, muted: true },
    { label: `Bank ledger on ${formatDate(r.to)}`, paise: r.ledgerPaise },
  ];
}

/**
 * Pass 10, 2.6 (research J1, owner ruling 11): the RERA account for a financial year, a working
 * statement for the CA to certify: opening, collected and the 70% required, deposits, each
 * withdrawal with its voucher, and closing, counted from the designation date. What the account
 * held before designation is on its own line. As a page to print, and a CSV.
 */
export function ReraYearPage({ id, fy: initialFy }: { id: string; fy?: string }) {
  const [fy, setFy] = useState(initialFy ?? fyOf(todayIst()));
  const q = useQuery({ queryKey: reraYearKey(id, fy), queryFn: () => api<ReraYear>(`/api/projects/${id}/rera-year?${new URLSearchParams({ fy })}`) });
  const r = q.data;
  const csv = () => {
    if (!r) return;
    downloadCsv(`rera-year-${r.projectCode}-${r.fy}.csv`, ['Item', 'Date', 'Voucher', 'Narration', 'Amount'], [
      [`Opening balance (counted from ${r.countedFrom})`, r.countedFrom, '', '', csvRupees(r.openingPaise)],
      ['Collected in the year', '', '', '', csvRupees(r.collectedPaise)],
      ['70% required', '', '', '', csvRupees(r.requiredPaise)],
      ['Deposited', '', '', '', csvRupees(r.depositedPaise)],
      ...r.withdrawals.map((x) => ['Withdrawal', x.date, x.voucherNo, x.narration, csvRupees(x.paise)]),
      ['Withdrawn', '', '', '', csvRupees(r.withdrawnPaise)],
      ['Closing balance (counted)', '', '', '', csvRupees(r.closingPaise)],
      [`Before designation (${r.beforeNote})`, '', '', '', csvRupees(r.beforeDesignationPaise)],
      [`Ledger balance on ${r.to}`, '', '', '', csvRupees(r.ledgerPaise)],
      [r.note, '', '', '', ''],
    ]);
  };
  const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
  const num = `${cell} text-right tabular-nums whitespace-nowrap`;
  const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500';
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <BackLink to="/jv">JV land</BackLink>
        <div className="flex flex-wrap items-end gap-2">
          <FyPicker value={fy} onChange={setFy} />
          <Button variant="secondary" icon={Download} disabled={!r} onClick={csv}>Download CSV</Button>
          <Button icon={Printer} disabled={!r} onClick={() => window.print()}>Print</Button>
        </div>
      </div>
      {q.error && <ErrorBanner error={q.error} />}
      {!r && !q.error && <LoadingState />}
      {r && (
        <article
          aria-label="RERA account for the year"
          className="mx-auto max-w-[210mm] rounded-sm bg-white px-4 py-5 text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 sm:px-[12mm] sm:py-[11mm] print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
        >
          <header className="flex items-start gap-3 border-b-2 border-slate-900 pb-4">
            <LogoMark className="size-11 rounded-lg print:shadow-none" />
            <div>
              <h1 className="text-xl leading-tight font-bold tracking-tight">RERA account: {fyText(r.fy)}</h1>
              <p className="mt-0.5 text-slate-700">{formatDate(r.from)} to {formatDate(r.to)}</p>
              <p className="text-slate-700">
                {r.projectCode} {r.projectName}
                {r.reraNo ? ` · RERA ${r.reraNo}` : ''}
              </p>
              <p className="text-slate-700">
                {r.accountCode} {r.accountName}
                {r.accountFrom ? `, designated on ${formatDate(r.accountFrom)}` : ''}
              </p>
            </div>
          </header>

          <table aria-label="Collections" className="mt-4 w-full border-collapse">
            <tbody>
              <tr><td className={cell}>Collected from buyers in the year</td><td className={num}>{formatINR(r.collectedPaise)}</td></tr>
              <tr><td className={cell}>70% to hold</td><td className={num}>{formatINR(r.requiredPaise)}</td></tr>
            </tbody>
          </table>

          <table aria-label="Account" className="mt-4 w-full border-collapse">
            <tbody>
              {reraYearRows(r).map((x) => (
                <tr key={x.label} className={x.strong ? 'font-semibold' : x.muted ? 'text-slate-600' : undefined}>
                  <td className={cell}>{x.label}</td>
                  <td className={num}>{formatINR(x.paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <h2 className="mt-5 text-[13px] font-semibold">Withdrawals</h2>
          {r.withdrawals.length === 0 ? (
            <p className="mt-1 text-slate-600">No withdrawal in the year.</p>
          ) : (
            <>
            <ul aria-label="Withdrawals on a phone" className="mt-2 divide-y divide-slate-200 border-y border-slate-200 sm:hidden print:hidden">
              {r.withdrawals.map((x, i) => (
                <li key={i} className="py-2">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium tabular-nums">{x.voucherNo}</span>
                    <span className="font-medium tabular-nums">{formatINR(x.paise)}</span>
                  </div>
                  <p className="text-slate-600">{formatDate(x.date)} · {x.narration}</p>
                </li>
              ))}
            </ul>
            <div className="-mx-1 hidden overflow-x-auto sm:block print:block">
              <table aria-label="Withdrawals" className="mt-2 w-full border-collapse">
                <thead>
                  <tr><th className={`${head} text-left`}>Date</th><th className={`${head} text-left`}>Voucher</th><th className={`${head} text-left`}>Narration</th><th className={`${head} text-right`}>Amount</th></tr>
                </thead>
                <tbody>
                  {r.withdrawals.map((x, i) => (
                    <tr key={i}>
                      <td className={`${cell} whitespace-nowrap`}>{formatDate(x.date)}</td>
                      <td className={`${cell} whitespace-nowrap tabular-nums`}>{x.voucherNo}</td>
                      <td className={cell}>{x.narration}</td>
                      <td className={num}>{formatINR(x.paise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
          <Callout tone="warning" className="mt-4">
            <p>{r.note}</p>
          </Callout>
        </article>
      )}
    </div>
  );
}
