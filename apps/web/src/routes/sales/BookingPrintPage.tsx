import { amountInWords, bpsPct, formatINR, TIER_LABEL } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { bookingKey, sqft, type BookingDetail } from './types';

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';

/** Booking form (pre-booking), allotment letter (unit booked) or contract summary (turnkey), A4. */
export function BookingPrintPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: bookingKey(id), queryFn: () => api<BookingDetail>(`/api/bookings/${id}`) });
  const settingsQ = useSettings();
  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const b = q.data;
  const s = docSettings(settingsQ.data);
  const title = b.kind === 'turnkey' ? (b.stage === 'booked' ? 'Construction contract summary' : 'Booking form') : b.stage === 'booked' ? 'Allotment letter' : 'Booking form';
  const watermark = b.stage === 'cancelled' ? 'CANCELLED' : null;
  const received = b.receipts.filter((r) => r.voucherStatus === 'posted' && r.kind !== 'advance_adjustment');

  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/bookings/${b.id}`}>Back to the booking</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Use Print and choose "Save as PDF" to share it.</p>
        </div>
        <Button icon={Printer} onClick={() => window.print()}>
          Print
        </Button>
      </div>

      <article
        aria-label={title}
        className="relative mx-auto max-w-[210mm] overflow-hidden rounded-sm bg-white px-[12mm] py-[11mm] text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
      >
        {watermark && (
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
            <span className="-rotate-30 text-5xl font-bold whitespace-nowrap text-red-600/15">{watermark}</span>
          </div>
        )}
        <header className="flex items-start justify-between gap-6 border-b-2 border-slate-900 pb-4">
          <div className="flex items-start gap-3">
            <LogoMark className="size-11 rounded-lg print:shadow-none" />
            <div>
              <h1 className="text-xl leading-tight font-bold tracking-tight">{s.companyName}</h1>
              {s.companyAddress && <p className="mt-0.5 whitespace-pre-line text-slate-700">{s.companyAddress}</p>}
              <p className="mt-1 font-medium">GSTIN: {s.companyGstin ?? 'Not registered'}</p>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-lg font-bold tracking-[0.08em] uppercase">{title}</p>
            <p className="mt-1 tabular-nums">
              <span className="text-slate-500">No.</span> <span className="font-semibold">{b.bookingNo}</span>
            </p>
            <p className="tabular-nums">
              <span className="text-slate-500">Date</span> {formatDate(b.agreementDate ?? b.bookingDate)}
            </p>
          </div>
        </header>

        <section className="mt-4 grid grid-cols-2 border border-slate-300 print:border-slate-500">
          <div className="border-r border-slate-300 p-3 print:border-slate-500">
            <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{b.kind === 'unit' ? 'Allottee' : 'Client'}</h2>
            <p className="mt-1 text-[13.5px] font-semibold">{b.client.name}</p>
            {b.client.address && <p className="whitespace-pre-wrap text-slate-700">{b.client.address}</p>}
            {b.client.phone && <p>Phone: {b.client.phone}</p>}
            {b.client.pan && <p>PAN: {b.client.pan}</p>}
            {b.client.gstin && <p>GSTIN: {b.client.gstin}</p>}
          </div>
          <dl className="grid grid-cols-[max-content_1fr] content-start gap-x-4 gap-y-1 p-3">
            <dt className="text-slate-500">Project</dt>
            <dd className="font-semibold">
              {b.project.name} ({b.project.code})
            </dd>
            <dt className="text-slate-500">Site</dt>
            <dd>
              {b.project.siteAddress}, {stateLabel(b.project.stateCode)}
            </dd>
            {b.unit ? (
              <>
                <dt className="text-slate-500">Unit</dt>
                <dd className="font-semibold">
                  {b.unit.unitNo} · {b.unit.unitType}
                </dd>
                <dt className="text-slate-500">Area</dt>
                <dd>
                  {sqft(b.unit.areaSqft)} saleable{b.unit.carpetAreaSqft ? `, ${sqft(b.unit.carpetAreaSqft)} carpet` : ''}
                </dd>
                {(b.unit.floor || b.unit.facing) && (
                  <>
                    <dt className="text-slate-500">Floor / facing</dt>
                    <dd>{[b.unit.floor && `Floor ${b.unit.floor}`, b.unit.facing].filter(Boolean).join(', ')}</dd>
                  </>
                )}
              </>
            ) : (
              <>
                <dt className="text-slate-500">Scope</dt>
                <dd>
                  {b.quotation?.kind === 'works' ? 'Trade works as priced' : 'Turnkey construction'}{b.tier ? `, ${TIER_LABEL[b.tier]} specification` : ''}
                  {b.quotation ? ` per quotation ${b.quotation.docNo}${b.quotation.version > 1 ? ` v${b.quotation.version}` : ''}` : ''}
                </dd>
                {b.quotation && (
                  <>
                    <dt className="text-slate-500">Built-up area</dt>
                    <dd>{sqft(b.quotation.builtUpSqft)}</dd>
                  </>
                )}
              </>
            )}
            {b.stage === 'pre_booking' && b.holdUntil && (
              <>
                <dt className="text-slate-500">Held until</dt>
                <dd>{formatDate(b.holdUntil)}</dd>
              </>
            )}
          </dl>
        </section>

        <table className="mt-4 w-full border-collapse">
          <tbody>
            <tr>
              <th scope="row" className={`${cell} text-left font-normal`}>
                {b.kind === 'unit' ? 'Agreement value' : 'Contract value'} (before GST)
              </th>
              <td className={num}>{formatINR(b.money.agreementValuePaise)}</td>
            </tr>
            <tr>
              <th scope="row" className={`${cell} text-left font-normal`}>
                GST at {bpsPct(b.gstBps)}
              </th>
              <td className={num}>{formatINR(b.money.gstPaise)}</td>
            </tr>
            <tr className="bg-slate-100 print:bg-slate-100">
              <th scope="row" className={`${cell} text-left text-[13.5px] font-bold`}>
                Total consideration
              </th>
              <td className={`${num} text-[13.5px] font-bold`}>{formatINR(b.money.contractTotalPaise)}</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-1.5 text-[11.5px]">
          <span className="text-slate-500">In words:</span> <span className="font-medium">{amountInWords(b.money.contractTotalPaise)}</span>
        </p>

        <h2 className="mt-5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Payment plan</h2>
        <table className="mt-1.5 w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${head} w-8 text-center`}>#</th>
              <th scope="col" className={`${head} text-left`}>Stage</th>
              <th scope="col" className={`${head} text-right`}>Share</th>
              <th scope="col" className={`${head} text-right`}>Amount</th>
              <th scope="col" className={`${head} text-right`}>GST</th>
              <th scope="col" className={`${head} text-right`}>Total</th>
            </tr>
          </thead>
          <tbody>
            {b.stages.map((st) => (
              <tr key={st.id} className="break-inside-avoid">
                <td className={`${cell} text-center text-slate-500`}>{st.lineNo}</td>
                <td className={cell}>{st.name}</td>
                <td className={num}>{bpsPct(st.bps)}</td>
                <td className={num}>{formatINR(st.amountPaise)}</td>
                <td className={num}>{formatINR(st.gstPaise)}</td>
                <td className={`${num} font-medium`}>{formatINR(st.amountPaise + st.gstPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {received.length > 0 && (
          <>
            <h2 className="mt-5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Received with thanks</h2>
            <table className="mt-1.5 w-full border-collapse">
              <tbody>
                {received.map((r) => (
                  <tr key={r.id}>
                    <td className={cell}>
                      {formatDate(r.date)} · {r.voucherNo}
                    </td>
                    <td className={cell}>{r.kind === 'token' ? 'Token / booking amount' : 'Stage payment'}</td>
                    <td className={num}>{formatINR(r.amountPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

        <ol className="mt-5 list-decimal space-y-1 pl-5 text-[11.5px] text-slate-700">
          <li>Each stage is demanded by a tax invoice when reached on site and is payable within 15 days of the demand.</li>
          {b.stage === 'pre_booking' && <li>This booking is provisional until the agreement is executed{b.holdUntil ? ` on or before ${formatDate(b.holdUntil)}` : ''}.</li>}
          <li>Stamp duty, registration charges and statutory levies are payable by the {b.kind === 'unit' ? 'allottee' : 'client'} at actuals.</li>
          <li>Please quote the booking number on every payment.</li>
        </ol>

        <footer className="mt-14 grid grid-cols-2 gap-10 break-inside-avoid">
          <div>
            <p className="font-medium">For {s.companyName}</p>
            <p className="mt-12 border-t border-slate-900 pt-1 text-slate-700">Authorised signatory</p>
          </div>
          <div>
            <p className="font-medium">Accepted</p>
            <p className="mt-12 border-t border-slate-900 pt-1 text-slate-700">{b.client.name}</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
