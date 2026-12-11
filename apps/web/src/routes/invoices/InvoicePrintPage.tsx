import { amountInWords, formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { btnPrimary } from '../../components/ui';
import { bpsLabel, byId, docSettings, useParties, useProjects, useSettings } from '../../masterData';
import { stateLabel } from '../../states';
import { invoiceKey, type InvoiceDetail } from './types';

const cell = 'border border-slate-400 px-2 py-1';
const num = `${cell} text-right tabular-nums`;

/**
 * A4 tax invoice for the browser's print dialog (the app's navigation is hidden in print).
 * Only a posted invoice is a tax invoice; any other is marked as not one.
 */
export function InvoicePrintPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: invoiceKey(id), queryFn: () => api<InvoiceDetail>(`/api/sales-invoices/${id}`) });
  const settingsQ = useSettings();
  const parties = byId(useParties().data);
  const projects = byId(useProjects().data);

  const error = q.error ?? settingsQ.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data || !settingsQ.data) return <p>Loading…</p>;
  const inv = q.data;
  if (inv.totalPaise === undefined) return <p>This invoice cannot be printed from your account.</p>;
  const s = docSettings(settingsQ.data);
  const client = parties.get(inv.partyId);
  const project = projects.get(inv.projectId);
  const isTaxInvoice = inv.status === 'posted';
  const watermark = isTaxInvoice ? null : inv.status === 'cancelled' ? 'CANCELLED – not a valid tax invoice' : 'DRAFT – not a tax invoice';
  const lineTotal = (l: InvoiceDetail['lines'][number]) => (l.taxablePaise ?? 0) + (l.cgstPaise ?? 0) + (l.sgstPaise ?? 0) + (l.igstPaise ?? 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link to="/invoices/$id" params={{ id: inv.id }} className="text-sm underline">
          ← Back to the invoice
        </Link>
        <button type="button" className={btnPrimary} onClick={() => window.print()}>
          Print
        </button>
      </div>

      <article aria-label="Invoice" className="relative mx-auto max-w-[210mm] bg-white p-6 text-sm text-black shadow print:max-w-none print:p-0 print:shadow-none">
        {watermark && (
          <div aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
            <span className="-rotate-30 whitespace-nowrap text-5xl font-bold text-red-600/20">{watermark}</span>
          </div>
        )}

        <header className="border-b-2 border-black pb-3 text-center">
          <h1 className="text-2xl font-bold">{s.companyName}</h1>
          <p>GSTIN: {s.companyGstin ?? 'Not registered'}</p>
          <p>State: {stateLabel(s.companyState)}</p>
          <p className="mt-2 text-lg font-bold uppercase tracking-wide">{isTaxInvoice ? 'Tax Invoice' : 'Draft invoice'}</p>
          {watermark && <p className="font-bold text-red-700">{watermark}</p>}
        </header>

        <section className="grid grid-cols-2 gap-4 border-b border-black py-3">
          <div>
            <h2 className="font-bold">Bill to</h2>
            <p className="font-medium">{inv.partyName}</p>
            {client?.address && <p className="whitespace-pre-wrap">{client.address}</p>}
            <p>GSTIN: {client?.gstin ?? 'Unregistered'}</p>
            {client?.stateCode && <p>State: {stateLabel(client.stateCode)}</p>}
          </div>
          <dl className="grid grid-cols-[max-content_1fr] content-start gap-x-3">
            <dt className="font-bold">Invoice no.</dt>
            <dd>{inv.docNo ?? '—'}</dd>
            <dt className="font-bold">Invoice date</dt>
            <dd>{inv.invoiceDate}</dd>
            <dt className="font-bold">Place of supply</dt>
            <dd>{stateLabel(inv.placeOfSupply)}</dd>
            {project && (
              <>
                <dt className="font-bold">Project</dt>
                <dd>
                  {project.name}
                  {project.siteAddress ? `, ${project.siteAddress}` : ''}
                </dd>
              </>
            )}
          </dl>
        </section>

        <table className="mt-3 w-full border-collapse">
          <thead>
            <tr className="bg-slate-100">
              <th scope="col" className={cell}>#</th>
              <th scope="col" className={`${cell} text-left`}>Description</th>
              <th scope="col" className={cell}>SAC</th>
              <th scope="col" className={num}>Taxable</th>
              <th scope="col" className={num}>Rate</th>
              {inv.interState ? (
                <th scope="col" className={num}>IGST</th>
              ) : (
                <>
                  <th scope="col" className={num}>CGST</th>
                  <th scope="col" className={num}>SGST</th>
                </>
              )}
              <th scope="col" className={num}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {inv.lines.map((l) => (
              <tr key={l.lineNo}>
                <td className={`${cell} text-center`}>{l.lineNo}</td>
                <td className={cell}>{l.description}</td>
                <td className={`${cell} text-center`}>{l.sac}</td>
                <td className={num}>{formatINR(l.taxablePaise ?? 0)}</td>
                <td className={num}>{bpsLabel(l.gstBps)}</td>
                {inv.interState ? (
                  <td className={num}>{formatINR(l.igstPaise ?? 0)}</td>
                ) : (
                  <>
                    <td className={num}>{formatINR(l.cgstPaise ?? 0)}</td>
                    <td className={num}>{formatINR(l.sgstPaise ?? 0)}</td>
                  </>
                )}
                <td className={num}>{formatINR(lineTotal(l))}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section aria-label="Totals" className="mt-3 ml-auto w-72">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 tabular-nums">
            <dt>Taxable value</dt>
            <dd className="text-right">{formatINR(inv.taxablePaise!)}</dd>
            {inv.interState ? (
              <>
                <dt>IGST</dt>
                <dd className="text-right">{formatINR(inv.igstPaise!)}</dd>
              </>
            ) : (
              <>
                <dt>CGST</dt>
                <dd className="text-right">{formatINR(inv.cgstPaise!)}</dd>
                <dt>SGST</dt>
                <dd className="text-right">{formatINR(inv.sgstPaise!)}</dd>
              </>
            )}
            <dt>Round off</dt>
            <dd className="text-right">{formatINR(inv.roundOffPaise!)}</dd>
            <dt className="border-t border-black font-bold">Grand total</dt>
            <dd className="border-t border-black text-right font-bold">{formatINR(inv.totalPaise)}</dd>
          </dl>
        </section>

        <p className="mt-3 border-y border-black py-2">
          <span className="font-bold">Amount in words: </span>
          {amountInWords(inv.totalPaise)}
        </p>

        <footer className="mt-12 flex justify-end">
          <div className="text-center">
            <p>For {s.companyName}</p>
            <p className="mt-10 border-t border-black pt-1">Authorised signatory</p>
          </div>
        </footer>
      </article>
    </div>
  );
}
