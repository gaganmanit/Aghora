import { formatINR, TRADE_LABEL, TRADE_UNIT_LABEL, worksByTrade } from '@aghora/shared';
import { Printer } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { qtyText } from './parts';
import { useWorksFinalAccount, worksFinalRows } from './WorksFinalAccount';

const cell = 'border border-slate-300 px-2 py-1 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2 py-1 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';

/**
 * Pass 12, 2.4: the final account by trade on A4 for both sides to sign: the lines grouped by trade
 * (agreed, measured, final, rate, amount), extras, credits, GST, billed, received and the balance
 * (as signed, once signed), the GST note and two signature lines, as the turnkey print has.
 */
export function WorksFinalAccountPrintPage({ id }: { id: string }) {
  const q = useWorksFinalAccount(id);
  const settingsQ = useSettings();
  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const fa = q.data;
  const f = fa.snapshot ?? fa.current;
  const s = docSettings(settingsQ.data);
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/bookings/${id}`}>Back to the booking</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Print it for both sides to sign.</p>
        </div>
        <Button icon={Printer} onClick={() => window.print()}>Print</Button>
      </div>
      <article
        aria-label="Final account by trade"
        className="mx-auto max-w-[210mm] rounded-sm bg-white px-4 py-5 text-[12px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 sm:px-[12mm] sm:py-[11mm] print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
      >
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b-2 border-slate-900 pb-4">
          <div className="flex items-start gap-3">
            <LogoMark className="size-11 rounded-lg print:shadow-none" />
            <div>
              <h1 className="text-xl leading-tight font-bold tracking-tight">{s.companyName}</h1>
              {s.companyAddress && <p className="mt-0.5 whitespace-pre-line text-slate-700">{s.companyAddress}</p>}
              {s.companyGstin && <p className="mt-1 font-medium">GSTIN: {s.companyGstin}</p>}
            </div>
          </div>
          <div className="shrink-0 sm:text-right print:text-right">
            <p className="text-lg font-bold tracking-[0.08em] uppercase">Final account by trade</p>
            <p className="font-semibold tabular-nums">{fa.booking.bookingNo}</p>
            {fa.status === 'signed' && fa.signedOn && <p className="text-slate-700">Signed on {formatDate(fa.signedOn)}</p>}
          </div>
        </header>
        <section className="mt-4 grid gap-4 sm:grid-cols-2 print:grid-cols-2">
          <div>
            <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Client</p>
            <p className="mt-1 text-[13.5px] font-semibold">{fa.booking.clientName}</p>
          </div>
          <div className="sm:text-right print:text-right">
            <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Site</p>
            <p className="mt-1 font-semibold">{fa.booking.projectName}</p>
            {fa.booking.siteAddress && <p className="text-slate-700">{fa.booking.siteAddress}</p>}
          </div>
        </section>
        {worksByTrade(f.lines).map((g) => (
          <div key={g.trade} className="mt-4 overflow-x-auto print:overflow-visible">
            <table className="w-full border-collapse" aria-label={TRADE_LABEL[g.trade]}>
              <caption className="pb-1 text-left text-[12.5px] font-semibold">{TRADE_LABEL[g.trade]}</caption>
              <thead>
                <tr>
                  <th className={`${head} w-8 text-center`}>#</th>
                  <th className={`${head} text-left`}>Work</th>
                  <th className={`${head} text-right`}>Agreed</th>
                  <th className={`${head} text-right`}>Measured</th>
                  <th className={`${head} text-right`}>Final</th>
                  <th className={`${head} text-right`}>Rate</th>
                  <th className={`${head} text-right`}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {g.lines.map((l) => (
                  <tr key={l.jobLineId}>
                    <td className={`${cell} text-center text-slate-500`}>{l.lineNo}</td>
                    <td className={cell}>{l.description}{l.note && <span className="block text-[11px] text-slate-600">{l.note}</span>}</td>
                    <td className={num}>{qtyText(l.agreedQty)} {TRADE_UNIT_LABEL[l.unit]}</td>
                    <td className={num}>{qtyText(l.measuredQty)}</td>
                    <td className={`${num} font-semibold`}>{qtyText(l.finalQty)}</td>
                    <td className={num}>{formatINR(l.ratePaise)}</td>
                    <td className={num}>{formatINR(l.amountPaise)}</td>
                  </tr>
                ))}
                <tr className="font-semibold"><td className={cell} colSpan={6}>{TRADE_LABEL[g.trade]} total</td><td className={num}>{formatINR(g.subtotalPaise)}</td></tr>
              </tbody>
            </table>
          </div>
        ))}
        <table className="mt-4 w-full border-collapse" aria-label="Figures">
          <tbody>
            {worksFinalRows(f).map((r) => (
              <tr key={r.label} className={r.strong ? 'font-semibold' : undefined}>
                <td className={cell}>{r.label}{r.sub && <span className="block text-[11px] font-normal text-slate-600">{r.sub}</span>}</td>
                <td className={num}>{r.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[11px] text-slate-600">{f.gstNote}</p>
        <footer className="mt-14 grid grid-cols-2 gap-10">
          <div>
            <div className="h-10" />
            <p data-testid="signature-line" className="border-t border-slate-400 pt-1 text-[11px] text-slate-600">Client: {fa.booking.clientName}</p>
          </div>
          <div className="text-right">
            <div className="h-10" />
            <p data-testid="signature-line" className="border-t border-slate-400 pt-1 text-[11px] text-slate-600">For {s.companyName ?? 'the company'}, authorised signatory</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
