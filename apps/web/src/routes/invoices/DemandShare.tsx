import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Landmark, Send } from 'lucide-react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { clipText, whatsappHref } from '../../components/share';
import { ButtonContent, buttonClass } from '../../components/ui';
import type { InvoiceDetail } from './types';

/** Our bank account for clients' payments (setting `company.client_bank`, Pass 9, 2.4). */
export interface ClientBank {
  accountName: string;
  accountNo: string;
  ifsc: string;
  bankName?: string;
  upiId?: string;
}

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const SETTINGS_PATH: string = '/settings';

export const demandTextKey = (invoiceId: string) => ['sales-invoices', invoiceId, 'demand-text'] as const;

/**
 * Pass 9, 2.4: Send demand on WhatsApp on a posted demand invoice (a booking stage or an agreed
 * extra). It opens WhatsApp with the client's number and the text the server writes, with our bank
 * details. Without them it says so, and the owner gets a link to Settings. Any other invoice shows
 * nothing. The tax invoice itself stays on the print page (Print, then Save as PDF).
 */
export function DemandShareButton({ inv }: { inv: InvoiceDetail }) {
  const me = useMe().data;
  const q = useQuery({
    queryKey: demandTextKey(inv.id),
    queryFn: () => api<{ phone: string | null; text: string }>(`/api/sales-invoices/${inv.id}/demand-text`),
    enabled: inv.status === 'posted',
    retry: false,
  });
  if (inv.status !== 'posted') return null;
  const code = q.error instanceof ApiError ? q.error.code : null;
  if (code === 'NOT_A_DEMAND') return null;
  if (code === 'CLIENT_BANK_MISSING') {
    const message = (q.error as ApiError).message;
    return me && can(me.role, 'settings.write') ? (
      <Link to={SETTINGS_PATH} hash="client-bank" className={buttonClass({ variant: 'secondary' })}>
        <ButtonContent icon={Landmark}>{message}</ButtonContent>
      </Link>
    ) : (
      <p role="status" className="basis-full text-sm text-amber-800">
        {message}
      </p>
    );
  }
  if (q.error)
    return (
      <div className="basis-full">
        <ErrorBanner error={q.error} />
      </div>
    );
  if (!q.data) return null;
  return (
    <a href={whatsappHref(q.data.phone, clipText(q.data.text))} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: 'secondary' })}>
      <ButtonContent icon={Send}>Send demand on WhatsApp</ButtonContent>
    </a>
  );
}

/** The "Pay to" block of the printed invoice, once the owner has entered our bank details. */
export function PayToBlock({ bank }: { bank: ClientBank | null | undefined }) {
  if (!bank) return null;
  return (
    <section aria-label="Pay to" className="rounded border border-slate-300 px-3 py-2 print:border-slate-500">
      <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Pay to</h2>
      <p className="mt-0.5 font-medium">{bank.accountName}</p>
      <p className="tabular-nums">
        A/c {bank.accountNo} · IFSC {bank.ifsc}
        {bank.bankName ? ` · ${bank.bankName}` : ''}
      </p>
      {bank.upiId && <p>UPI {bank.upiId}</p>}
    </section>
  );
}
