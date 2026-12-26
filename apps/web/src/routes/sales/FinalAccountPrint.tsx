import { Printer } from 'lucide-react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { figureRows, useFinalAccount } from './FinalAccount';

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';

/**
 * Pass 10, 2.3: the final account on A4 for both sides to sign: the agreement number, the floor
 * sheet, the figures (as signed, once signed), the GST note and two signature lines.
 */
export function FinalAccountPrintPage({ id }: { id: string }) {
  const q = useFinalAccount(id);
  const settingsQ = useSettings();
  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const fa = q.data;
  const f = fa.snapshot ?? fa.current;
  const s = docSettings(settingsQ.data);
  const signed = fa.saved?.status === 'signed';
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
        aria-label="Final account"
        className="mx-auto max-w-[210mm] rounded-sm bg-white px-4 py-5 text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 sm:px-[12mm] sm:py-[11mm] print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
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
            <p className="text-lg font-bold tracking-[0.08em] uppercase">Final account</p>
            <p className="font-semibold tabular-nums">{fa.booking.bookingNo}</p>
            <p className="text-slate-700">Agreement {f.agreementNo ?? 'not numbered'}</p>
            {signed && fa.saved?.signedOn && <p className="text-slate-700">Signed on {formatDate(fa.saved.signedOn)}</p>}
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
        <table className="mt-5 w-full border-collapse" aria-label="Floor sheet">
          <thead>
            <tr><th className={head}>Floor, as measured jointly</th><th className={`${head} text-right`}>Area (sq ft)</th></tr>
          </thead>
          <tbody>
            {f.floors.map((fl, i) => <tr key={i}><td className={cell}>{fl.name}</td><td className={num}>{Number(fl.areaSqft).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td></tr>)}
            <tr className="font-semibold"><td className={cell}>Total</td><td className={num}>{Number(f.totalAreaSqft).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td></tr>
          </tbody>
        </table>
        {f.rateNote && <p className="mt-2 text-[11px] text-slate-600">Rate: {f.rateNote}</p>}
        <table className="mt-4 w-full border-collapse" aria-label="Figures">
          <tbody>
            {figureRows(f).map((r) => (
              <tr key={r.label} className={r.strong ? 'font-semibold' : undefined}>
                <td className={cell}>{r.label}{r.sub && <span className="block text-[11px] font-normal text-slate-600">{r.sub}</span>}</td>
                <td className={num}>{r.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {fa.balanceDueBy && f.balancePaise > 0 && <p className="mt-3 font-medium">Balance due by {formatDate(fa.balanceDueBy)}.</p>}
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
