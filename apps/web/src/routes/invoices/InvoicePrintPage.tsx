import { amountInWords, BILL_OF_SUPPLY_NOTE, formatINR, PASS_THROUGH_HEADING } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Printer } from 'lucide-react';
import { BackLink, Button, Callout, LoadingState, LogoMark } from '../../components/ui';
import { bpsLabel, byId, docSettings, useParties, useProjects, useSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { formatDate } from '../../components/ui';
import { PayToBlock, type ClientBank } from './DemandShare';
import { TaxSummaryTable } from './InvoiceTotals';
import { invoiceKey, type InvoiceDetail } from './types';

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500 print:bg-slate-100';

/**
 * A4 invoice for the browser's print dialog (the app's navigation is hidden in print).
 * A posted zero-rate invoice from an unregistered company is a Bill of Supply.
 */
export function InvoicePrintPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: invoiceKey(id), queryFn: () => api<InvoiceDetail>(`/api/sales-invoices/${id}`) });
  const settingsQ = useSettings();
  // Pass 13, 2.3: a posted demand or running bill prints the UPI QR code of what is unpaid.
  const upiQ = useQuery({
    queryKey: [...invoiceKey(id), 'upi'],
    queryFn: () => api<{ unpaidPaise: number; upiUri: string | null }>(`/api/sales-invoices/${id}/upi`),
    enabled: q.data?.status === 'posted',
    retry: false,
  });
  // Pass 13, 2.8: money the buyer still owes for charges we pay on their behalf, outside this invoice.
  const passQ = useQuery({
    queryKey: [...invoiceKey(id), 'pass-through'],
    queryFn: () => api<{ items: Array<{ what: string; paidTo: string; amountPaise: number }>; owedPaise: number }>(`/api/sales-invoices/${id}/pass-through`),
    retry: false,
  });
  const partiesQ = useParties();
  const projectsQ = useProjects();

  // Nothing prints until everything it reads has loaded: a missing party would print
  // "Unregistered" and no address on a tax invoice.
  const error = q.error ?? settingsQ.error ?? partiesQ.error ?? projectsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data || !partiesQ.data || !projectsQ.data) return <LoadingState />;
  const parties = byId(partiesQ.data);
  const projects = byId(projectsQ.data);
  const inv = q.data;
  if (inv.totalPaise === undefined) return <Callout tone="info">This invoice cannot be printed from your account.</Callout>;
  const s = docSettings(settingsQ.data);
  const isPosted = inv.status === 'posted';
  // Pass 13, 2.7: the sale of land on a land-sale project is a bill of supply with no GST columns.
  const land = inv.documentKind === 'bill_of_supply';
  const isBillOfSupply = land ? isPosted : isPosted && !s.companyGstin && inv.lines.length > 0 && inv.lines.every((l) => l.gstBps === 0);
  // A posted invoice prints the recipient as billed; drafts show the party as it is now.
  const live = parties.get(inv.partyId);
  const snap = isPosted && inv.recipientName != null;
  const recipient = snap
    ? { name: inv.recipientName!, gstin: inv.recipientGstin ?? null, stateCode: inv.recipientStateCode ?? null, address: inv.recipientAddress ?? null }
    : { name: inv.partyName, gstin: live?.gstin ?? null, stateCode: live?.stateCode ?? null, address: live?.address ?? null };
  const project = projects.get(inv.projectId);
  const watermark = isPosted ? null : inv.status === 'cancelled' ? 'CANCELLED – not a valid tax invoice' : 'DRAFT – not a tax invoice';
  const lineTotal = (l: InvoiceDetail['lines'][number]) => (l.taxablePaise ?? 0) + (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);

  const words = amountInWords(inv.totalPaise);

  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/invoices/${inv.id}`}>Back to the invoice</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Use Print and choose "Save as PDF" to e-mail it.</p>
        </div>
        <Button icon={Printer} onClick={() => window.print()}>
          Print
        </Button>
      </div>

      <article
        aria-label="Invoice"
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
              <p className="text-slate-700">State: {stateLabel(s.companyState)}</p>
            </div>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-lg font-bold tracking-[0.12em] uppercase">{isBillOfSupply ? 'Bill of Supply' : isPosted ? 'Tax Invoice' : land ? 'Draft bill of supply' : 'Draft invoice'}</p>
            <p className="text-[11px] text-slate-500">Original for recipient</p>
            {watermark && <p className="mt-1 font-bold text-red-700">{watermark}</p>}
          </div>
        </header>

        <section className="mt-4 grid grid-cols-2 border border-slate-300 print:border-slate-500">
          <div className="border-r border-slate-300 p-3 print:border-slate-500">
            <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Bill to</h2>
            <p className="mt-1 text-[13.5px] font-semibold">{recipient.name}</p>
            {recipient.address && <p className="whitespace-pre-wrap text-slate-700">{recipient.address}</p>}
            <p className="mt-1">GSTIN: {recipient.gstin ?? 'Unregistered'}</p>
            {recipient.stateCode && <p>State: {stateLabel(recipient.stateCode)}</p>}
          </div>
          <dl className="grid grid-cols-[max-content_1fr] content-start gap-x-4 gap-y-1 p-3">
            <dt className="text-slate-500">{land ? 'Bill no.' : 'Invoice no.'}</dt>
            <dd className="font-semibold tabular-nums">{inv.docNo ?? '—'}</dd>
            <dt className="text-slate-500">{land ? 'Bill date' : 'Invoice date'}</dt>
            <dd className="tabular-nums">{formatDate(inv.invoiceDate)}</dd>
            <dt className="text-slate-500">Place of supply</dt>
            <dd>{stateLabel(inv.placeOfSupply)}</dd>
            {project && (
              <>
                <dt className="text-slate-500">Project / site</dt>
                <dd>
                  {project.name}
                  {project.siteAddress ? `, ${project.siteAddress}` : ''}
                </dd>
              </>
            )}
          </dl>
        </section>

        <table className="mt-4 w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${head} w-8 text-center`}>#</th>
              <th scope="col" className={`${head} w-[36%] text-left`}>Description</th>
              <th scope="col" className={`${head} text-center`}>SAC</th>
              <th scope="col" className={`${head} text-right`}>{land ? 'Value' : 'Taxable'}</th>
              {land ? null : <th scope="col" className={`${head} text-right`}>Rate</th>}
              {land ? null : inv.interState ? (
                <th scope="col" className={`${head} text-right`}>IGST</th>
              ) : (
                <>
                  <th scope="col" className={`${head} text-right`}>CGST</th>
                  <th scope="col" className={`${head} text-right`}>SGST</th>
                </>
              )}
              <th scope="col" className={`${head} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {inv.lines.map((l) => (
              <tr key={l.lineNo}>
                <td className={`${cell} text-center text-slate-500`}>{l.lineNo}</td>
                <td className={cell}>{l.description}</td>
                <td className={`${cell} text-center tabular-nums`}>{l.sac}</td>
                <td className={num}>{formatINR(l.taxablePaise ?? 0)}</td>
                {land ? null : <td className={num}>{bpsLabel(l.gstBps)}</td>}
                {land ? null : inv.interState ? (
                  <td className={num}>{formatINR(l.igstPaise ?? 0)}</td>
                ) : (
                  <>
                    <td className={num}>{formatINR(l.cgstPaise ?? 0)}</td>
                    <td className={num}>{formatINR(l.sgstPaise ?? 0)}</td>
                  </>
                )}
                <td className={`${num} font-medium`}>{formatINR(lineTotal(l))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {land ? (
          <p role="note" className="mt-3 rounded border border-slate-300 px-3 py-2 font-medium print:border-slate-500">
            {BILL_OF_SUPPLY_NOTE}.
          </p>
        ) : (
          <TaxSummaryTable lines={inv.lines} interState={inv.interState} cellClass={cell} numClass={num} headClass={head} />
        )}

        <div className="mt-4 flex items-start justify-between gap-6">
          <div className="min-w-0 flex-1 space-y-2 pt-1">
            <div className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
              <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Amount in words</p>
              <p className="mt-0.5 font-medium">{words}</p>
            </div>
            <PayToBlock
              bank={settingsQ.data.get('company.client_bank') as ClientBank | null | undefined}
              upi={upiQ.data?.upiUri ? { uri: upiQ.data.upiUri, amountPaise: upiQ.data.unpaidPaise } : null}
            />
            {!land && <p>Tax payable on reverse charge: No</p>}
            {inv.notes && <p className="whitespace-pre-wrap text-slate-700">{inv.notes}</p>}
          </div>
          <section aria-label="Totals" className="w-72 shrink-0 rounded border border-slate-300 print:border-slate-500">
            <dl className="tabular-nums">
              <div className="flex justify-between px-3 py-1.5">
                <dt>{land ? 'Value' : 'Taxable value'}</dt>
                <dd>{formatINR(inv.taxablePaise!)}</dd>
              </div>
              {land ? null : inv.interState ? (
                <div className="flex justify-between px-3 py-1.5">
                  <dt>IGST</dt>
                  <dd>{formatINR(inv.igstPaise!)}</dd>
                </div>
              ) : (
                <>
                  <div className="flex justify-between px-3 py-1.5">
                    <dt>CGST</dt>
                    <dd>{formatINR(inv.cgstPaise!)}</dd>
                  </div>
                  <div className="flex justify-between px-3 py-1.5">
                    <dt>SGST</dt>
                    <dd>{formatINR(inv.sgstPaise!)}</dd>
                  </div>
                </>
              )}
              <div className="flex justify-between px-3 py-1.5 text-slate-600">
                <dt>Round off</dt>
                <dd>{formatINR(inv.roundOffPaise!)}</dd>
              </div>
              <div className="flex justify-between border-t-2 border-slate-900 bg-slate-100 px-3 py-2 text-[14px] font-bold print:bg-slate-100">
                <dt>Grand total</dt>
                <dd>{formatINR(inv.totalPaise)}</dd>
              </div>
            </dl>
          </section>
        </div>

        {!!passQ.data?.items.length && (
          <section aria-label={PASS_THROUGH_HEADING} className="mt-4 rounded border border-slate-300 px-3 py-2 break-inside-avoid print:border-slate-500">
            <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{PASS_THROUGH_HEADING}</h2>
            <ul className="mt-1 space-y-0.5">
              {passQ.data.items.map((i, n) => (
                <li key={n} className="flex justify-between gap-4">
                  <span>
                    {i.what}, paid to {i.paidTo}
                  </span>
                  <span className="tabular-nums">{formatINR(i.amountPaise)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-1 font-medium">Still to pay us for these: {formatINR(passQ.data.owedPaise)}. Not in the grand total above, and no GST.</p>
          </section>
        )}

        <footer className="mt-12 flex items-end justify-between gap-6 break-inside-avoid">
          <p className="max-w-[60%] text-[11px] text-slate-500">
            Certified that the particulars given above are true and correct. This is a computer-generated invoice.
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
