import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Landmark, QrCode, Send, Share2 } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { clipText, shareFile, whatsappHref } from '../../components/share';
import { Button, ButtonContent, buttonClass, Dialog, toast } from '../../components/ui';
import type { InvoiceDetail } from './types';
import { qrPngFile, UpiQr } from './UpiQr';

/** What GET /api/sales-invoices/:id/demand-text returns. Pass 13, 2.3: with the UPI link of the unpaid amount. */
export interface DemandText {
  phone: string | null;
  text: string;
  lang?: ShareLang;
  docNo?: string | null;
  unpaidPaise?: number;
  /** Null for a paid demand, or when Settings has no UPI ID. */
  upiUri?: string | null;
  /** The text that goes with the QR picture ("…Scan to pay ₹43,100 by UPI."). */
  qrText?: string | null;
}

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
  // Pass 13, 1.7: the client's language, or the other one for this message only.
  const [lang, setLang] = useState<ShareLang | undefined>();
  const q = useQuery({
    queryKey: [...demandTextKey(inv.id), lang ?? 'own'],
    queryFn: () => api<DemandText>(`/api/sales-invoices/${inv.id}/demand-text${langParam(lang)}`),
    enabled: inv.status === 'posted',
    retry: false,
    placeholderData: (prev) => prev,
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
    <>
      <a href={whatsappHref(q.data.phone, clipText(q.data.text))} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: 'secondary' })}>
        <ButtonContent icon={Send}>Send demand on WhatsApp</ButtonContent>
      </a>
      <ShareLangSwitch value={lang} shown={q.data.lang} onChange={setLang} />
      {q.data.upiUri && <UpiQrButton data={q.data} />}
    </>
  );
}

/** Pass 13, 2.3: the demand's UPI QR code for the unpaid amount, and Share QR (a PNG with the text). */
function UpiQrButton({ data }: { data: DemandText }) {
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const share = async () => {
    setSharing(true);
    try {
      const file = await qrPngFile(data.upiUri!, `${(data.docNo ?? 'demand').replaceAll('/', '-')}-upi.png`);
      const how = await shareFile(file, clipText(data.qrText ?? data.text), data.phone);
      if (how === 'downloaded') toast.success('QR code saved', 'Attach it in WhatsApp; the text is ready there.');
    } catch {
      toast.error('Could not share the QR code', 'Try again, or show the QR code on this screen.');
    } finally {
      setSharing(false);
    }
  };
  return (
    <>
      <Button variant="secondary" icon={QrCode} onClick={() => setOpen(true)}>
        UPI QR code
      </Button>
      {open && (
        <Dialog
          title="Pay by UPI"
          icon={QrCode}
          description="For the amount still unpaid on this demand. A scan does not prove payment: record the receipt when the money is in the bank."
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Close
              </Button>
              <Button icon={Share2} loading={sharing} onClick={() => void share()}>
                Share QR
              </Button>
            </>
          }
        >
          <UpiQr uri={data.upiUri!} amountPaise={data.unpaidPaise ?? 0} size={200} className="flex flex-col items-center" />
        </Dialog>
      )}
    </>
  );
}

/** The "Pay to" block of the printed invoice, once the owner has entered our bank details. */
export function PayToBlock({ bank, upi }: { bank: ClientBank | null | undefined; upi?: { uri: string; amountPaise: number } | null }) {
  if (!bank) return null;
  return (
    <section aria-label="Pay to" className="flex items-start justify-between gap-3 rounded border border-slate-300 px-3 py-2 print:border-slate-500">
      <div className="min-w-0">
        <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Pay to</h2>
        <p className="mt-0.5 font-medium">{bank.accountName}</p>
        <p className="tabular-nums">
          A/c {bank.accountNo} · IFSC {bank.ifsc}
          {bank.bankName ? ` · ${bank.bankName}` : ''}
        </p>
        {bank.upiId && <p>UPI {bank.upiId}</p>}
      </div>
      {/* Pass 13, 2.3: the unpaid amount as a UPI QR code, beside the bank details. */}
      {upi && <UpiQr uri={upi.uri} amountPaise={upi.amountPaise} size={96} className="shrink-0 text-center" />}
    </section>
  );
}
