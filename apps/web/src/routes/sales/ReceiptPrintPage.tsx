import { formatINR, PASS_THROUGH_HEADING, receiptShareText, rupeesText, TDS_2025_NOTE, tdsSectionLabel } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { MessageCircle, Printer } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, buttonClass, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { whatsappHref } from '../../components/share';

/** GET /api/bookings/:id/receipts/:receiptId (Pass 8, 2.3). */
export interface ClientReceipt {
  rvNo: string;
  date: string;
  client: { name: string; address: string | null; phone: string | null };
  bookingNo: string;
  projectName: string;
  unitOrSite: string;
  amountPaise: number;
  amountInWords: string;
  instrumentRef: string | null;
  cashOrBank: 'cash' | 'bank';
  tdsPaise: number;
  tdsSection: '194-IA' | '194C' | null;
  stageName: string | null;
  /** Pass 13, 2.5: the day the cheque came back; its receipt is reversed. */
  chequeReturnedOn?: string | null;
  /** Pass 13, 2.8: received to pay stamp duty or registry for the buyer. */
  passThrough?: boolean;
}

/** The receipt on WhatsApp: the client's chat, or WhatsApp asks who to send it to. */
export function receiptWhatsAppHref(r: ClientReceipt): string {
  return whatsappHref(r.client.phone, receiptShareText(r));
}

const label = 'text-[11px] font-semibold tracking-wide text-slate-500 uppercase';

/** Pass 8, 2.3: the client's receipt on A4, from a posted receipt voucher, with Send on WhatsApp. */
export function ReceiptPrintPage({ bookingId, receiptId }: { bookingId: string; receiptId: string }) {
  const q = useQuery({ queryKey: ['sales', 'receipt', bookingId, receiptId], queryFn: () => api<ClientReceipt>(`/api/bookings/${bookingId}/receipts/${receiptId}`), retry: false });
  const settings = useSettings();
  const r = q.data;
  const company = settings.data ? docSettings(settings.data) : null;
  const mode = r ? (r.instrumentRef ? `${r.cashOrBank === 'cash' ? 'Cash' : 'Bank'}, ref. ${r.instrumentRef}` : r.cashOrBank === 'cash' ? 'Cash' : 'Bank transfer') : '';
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/bookings/${bookingId}`}>Back to the booking</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Print it, or send it to the client on WhatsApp.</p>
        </div>
        {r && (
          <div className="flex flex-wrap gap-2">
            {!r.chequeReturnedOn && (
              <a className={buttonClass({ variant: 'secondary' })} href={receiptWhatsAppHref(r)} target="_blank" rel="noopener noreferrer">
                <MessageCircle className="size-4" aria-hidden="true" />
                Send on WhatsApp
              </a>
            )}
            <Button icon={Printer} onClick={() => window.print()}>Print</Button>
          </div>
        )}
      </div>
      <ErrorBanner error={q.error ?? settings.error} />
      {!r ? (
        !q.error && <LoadingState />
      ) : (
        <article
          aria-label="Receipt"
          className="mx-auto max-w-[210mm] rounded-sm bg-white px-4 py-5 text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 sm:px-[12mm] sm:py-[11mm] print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
        >
          <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b-2 border-slate-900 pb-4">
            <div className="flex items-start gap-3">
              <LogoMark className="size-11 rounded-lg print:shadow-none" />
              <div>
                <h1 className="text-xl leading-tight font-bold tracking-tight">{company?.companyName}</h1>
                {company?.companyAddress && <p className="mt-0.5 whitespace-pre-line text-slate-700">{company.companyAddress}</p>}
                {company?.companyGstin && <p className="mt-1 font-medium">GSTIN: {company.companyGstin}</p>}
              </div>
            </div>
            <div className="shrink-0 sm:text-right print:text-right">
              <p className="text-lg font-bold tracking-[0.12em] uppercase">Receipt</p>
              <p className="font-semibold tabular-nums">{r.rvNo}</p>
              <p className="text-slate-700">{formatDate(r.date)}</p>
            </div>
          </header>
          <section className="mt-4 grid gap-4 sm:grid-cols-2 print:grid-cols-2">
            <div>
              <h2 className={label}>Received from</h2>
              <p className="mt-1 text-[13.5px] font-semibold">{r.client.name}</p>
              {r.client.address && <p className="whitespace-pre-line text-slate-700">{r.client.address}</p>}
              {r.client.phone && <p className="text-slate-700">Phone: {r.client.phone}</p>}
            </div>
            <div className="sm:text-right print:text-right">
              <h2 className={label}>Towards</h2>
              <p className="mt-1 font-semibold">{r.bookingNo}</p>
              <p className="text-slate-700">{r.projectName}</p>
              <p className="text-slate-700">{r.unitOrSite}</p>
            </div>
          </section>
          <dl className="mt-5 divide-y divide-slate-200 border-y border-slate-300">
            <Row term="Amount received">
              <span className="text-base font-bold tabular-nums">{formatINR(r.amountPaise)}</span>
            </Row>
            <Row term="In words">{r.amountInWords}</Row>
            <Row term="Mode">{r.instrumentRef ? <>{r.cashOrBank === 'cash' ? 'Cash' : 'Bank'}, ref. <span className="font-mono">{r.instrumentRef}</span></> : mode}</Row>
            {r.stageName && <Row term="Stage">{r.stageName}</Row>}
            {r.passThrough && <Row term="For">{PASS_THROUGH_HEADING}: stamp duty, registry and similar charges we pay for you</Row>}
          </dl>
          {r.chequeReturnedOn && (
            <p role="note" className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 font-semibold text-red-900 print:bg-transparent">
              Cheque returned on {formatDate(r.chequeReturnedOn)}. This amount is not received; the receipt is reversed.
            </p>
          )}
          {r.tdsPaise > 0 && (
            <section className="mt-4 rounded-md bg-slate-50 p-3 print:bg-transparent print:p-0">
              <p className="font-medium">TDS deducted by you: {rupeesText(r.tdsPaise)} under {r.tdsSection ? tdsSectionLabel(r.tdsSection) : 'a section not recorded'}</p>
              <p className="mt-0.5 text-[11px] text-slate-600">{TDS_2025_NOTE}</p>
              <p className="mt-0.5 text-[11px] text-slate-600">The bank received {formatINR(r.amountPaise - r.tdsPaise)}; your account is credited with the full {formatINR(r.amountPaise)}.</p>
            </section>
          )}
          <footer className="mt-10 flex items-end justify-between gap-6">
            <p className="text-[11px] text-slate-500">Received with thanks. Subject to realisation of the cheque, where paid by cheque.</p>
            <div className="text-right">
              <div className="h-10" />
              <p className="border-t border-slate-400 pt-1 text-[11px] text-slate-600">For {company?.companyName ?? 'the company'}, authorised signatory</p>
            </div>
          </footer>
        </article>
      )}
    </div>
  );
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5 py-2">
      <dt className="text-slate-600">{term}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}
