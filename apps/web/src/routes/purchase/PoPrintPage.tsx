import { amountInWords, formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Printer } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Callout, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { amendmentLines } from './PoAmendment';
import { fmtQty, poKey, type PoDetail, type PoLine } from './types';

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';

/** A4 purchase order for the browser's print dialog, in the tax invoice's print style. Only an issued order prints as one. */
export function PoPrintPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: poKey(id), queryFn: () => api<PoDetail>(`/api/purchase-orders/${id}`) });
  const settingsQ = useSettings();
  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <LoadingState />;
  const po = q.data;
  if (po.totalPaise === undefined) return <Callout tone="info">This order cannot be printed from your account.</Callout>;
  const s = docSettings(settingsQ.data);
  // Pass 11, 1.3: the firm's PAN under its GSTIN.
  const companyPan = settingsQ.data.get('company.pan');
  const issued = po.status === 'posted';
  const watermark = issued ? (po.receiptStatus === 'short_closed' ? 'SHORT-CLOSED' : null) : po.status === 'cancelled' ? 'CANCELLED' : 'DRAFT – not issued';
  const lineTax = (l: PoLine) => (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);

  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/purchase-orders/${po.id}`}>Back to the order</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Use Print and choose "Save as PDF" to send it to the vendor.</p>
        </div>
        <Button icon={Printer} onClick={() => window.print()}>
          Print
        </Button>
      </div>

      <article
        aria-label="Purchase order"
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
              {typeof companyPan === 'string' && <p className="font-medium">PAN: {companyPan}</p>}
              <p className="text-slate-700">State: {stateLabel(s.companyState)}</p>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-lg font-bold tracking-[0.12em] uppercase">Purchase Order</p>
            <p className="text-[11px] text-slate-500">Original for vendor</p>
            {watermark && <p className="mt-1 font-bold text-red-700">{watermark}</p>}
          </div>
        </header>

        <section className="mt-4 grid grid-cols-2 border border-slate-300 print:border-slate-500">
          <div className="border-r border-slate-300 p-3 print:border-slate-500">
            <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">To (vendor)</h2>
            <p className="mt-1 text-[13.5px] font-semibold">{po.vendor.name}</p>
            {po.vendor.tradeName && <p className="text-slate-700">{po.vendor.tradeName}</p>}
            {po.vendor.address && <p className="whitespace-pre-wrap text-slate-700">{po.vendor.address}</p>}
            <p className="mt-1">GSTIN: {po.vendor.gstin ?? 'Unregistered'}</p>
            {po.vendor.stateCode && <p>State: {stateLabel(po.vendor.stateCode)}</p>}
            {po.vendor.phone && <p>Phone: {po.vendor.phone}</p>}
          </div>
          <dl className="grid grid-cols-[max-content_1fr] content-start gap-x-4 gap-y-1 p-3">
            <dt className="text-slate-500">PO no.</dt>
            <dd className="font-semibold tabular-nums">{po.docNo ?? '—'}</dd>
            <dt className="text-slate-500">PO date</dt>
            <dd className="tabular-nums">{formatDate(po.poDate)}</dd>
            {po.expectedDate && (
              <>
                <dt className="text-slate-500">Deliver by</dt>
                <dd className="tabular-nums">{formatDate(po.expectedDate)}</dd>
              </>
            )}
            <dt className="text-slate-500">Place of supply</dt>
            <dd>{stateLabel(po.placeOfSupply)}</dd>
            <dt className="text-slate-500">Deliver to</dt>
            <dd>
              {po.site.name}
              {po.site.siteAddress ? `, ${po.site.siteAddress}` : ''}
            </dd>
            {po.vendor.creditDays != null && (
              <>
                <dt className="text-slate-500">Credit</dt>
                <dd>{po.vendor.creditDays} days from bill</dd>
              </>
            )}
          </dl>
        </section>

        <table className="mt-4 w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${head} w-8 text-center`}>#</th>
              <th scope="col" className={`${head} w-[32%] text-left`}>Description</th>
              <th scope="col" className={`${head} text-center`}>HSN</th>
              <th scope="col" className={`${head} text-right`}>Qty</th>
              <th scope="col" className={`${head} text-right`}>Rate</th>
              <th scope="col" className={`${head} text-right`}>Taxable</th>
              <th scope="col" className={`${head} text-right`}>GST</th>
              <th scope="col" className={`${head} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {po.lines.map((l) => (
              <tr key={l.id}>
                <td className={`${cell} text-center text-slate-500`}>{l.lineNo}</td>
                <td className={cell}>{l.description}</td>
                <td className={`${cell} text-center tabular-nums`}>{l.hsnSac ?? ''}</td>
                <td className={num}>
                  {fmtQty(l.qty)} {l.unit}
                </td>
                <td className={num}>{formatINR(l.ratePaise ?? 0)}</td>
                <td className={num}>{formatINR(l.taxablePaise ?? 0)}</td>
                <td className={num}>
                  {formatINR(lineTax(l))}
                  <span className="block text-[11px] text-slate-500">{bpsLabel(l.gstBps)}</span>
                </td>
                <td className={`${num} font-medium`}>{formatINR((l.taxablePaise ?? 0) + lineTax(l))}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-4 flex items-start justify-between gap-6">
          <div className="min-w-0 flex-1 space-y-2 pt-1">
            <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
              <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Amount in words</p>
              <p className="mt-0.5 font-medium">{amountInWords(po.totalPaise)}</p>
            </div>
            {amendmentLines(po).length > 0 && (
              <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
                <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Changes to this order</p>
                {amendmentLines(po).map((line) => (
                  <p key={line} className="mt-0.5">
                    {line}
                  </p>
                ))}
              </div>
            )}
            {po.terms && (
              <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
                <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Terms</p>
                <p className="mt-0.5 whitespace-pre-wrap">{po.terms}</p>
              </div>
            )}
          </div>
          <section aria-label="Totals" className="w-72 shrink-0 rounded border border-slate-300 print:border-slate-500">
            <dl className="tabular-nums">
              <div className="flex justify-between px-3 py-1.5">
                <dt>Taxable value</dt>
                <dd>{formatINR(po.taxablePaise!)}</dd>
              </div>
              {po.interState ? (
                <div className="flex justify-between px-3 py-1.5">
                  <dt>IGST</dt>
                  <dd>{formatINR(po.igstPaise!)}</dd>
                </div>
              ) : (
                <>
                  <div className="flex justify-between px-3 py-1.5">
                    <dt>CGST</dt>
                    <dd>{formatINR(po.cgstPaise!)}</dd>
                  </div>
                  <div className="flex justify-between px-3 py-1.5">
                    <dt>SGST</dt>
                    <dd>{formatINR(po.sgstPaise!)}</dd>
                  </div>
                </>
              )}
              <div className="flex justify-between px-3 py-1.5 text-slate-600">
                <dt>Round off</dt>
                <dd>{formatINR(po.roundOffPaise!)}</dd>
              </div>
              <div className="flex justify-between border-t-2 border-slate-900 bg-slate-100 px-3 py-2 text-[14px] font-bold print:bg-slate-100">
                <dt>Order total</dt>
                <dd>{formatINR(po.totalPaise)}</dd>
              </div>
            </dl>
          </section>
        </div>

        <footer className="mt-12 flex items-end justify-between gap-6 break-inside-avoid">
          <p className="max-w-[55%] text-[11px] text-slate-500">
            Please quote the PO number on your bill and delivery challan. Goods are accepted at site against this order only; short, damaged or off-spec material is returned.
          </p>
          <div className="text-center">
            <p className="font-medium">For {s.companyName}</p>
            <p className="mt-12 border-t border-slate-900 px-6 pt-1 text-slate-700">Authorised signatory</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
