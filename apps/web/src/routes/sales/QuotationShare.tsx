import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { shareFile } from '../../components/share';
import { Button, toast } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { checkQuotationId } from './quotationDocument';
import { quoteKey, quotePrintKey, quotePrintPath, QUOTES_KEY, SALES_ROOT, type QuoteDetail } from './types';

/** An approved version still with the client: not superseded, not declined and not past its validity. */
export function canShareQuote(quote: QuoteDetail, today: string): boolean {
  return quote.status === 'posted' && !!quote.docNo && !quote.superseded && quote.outcome !== 'declined' && quote.validUntil >= today;
}

/**
 * Pass 9, 2.1: Send on WhatsApp builds the PDF the export builds, shares it with a short text
 * (the phone's share sheet, or a download and a wa.me message on a computer), then marks the
 * quotation sent, which books the follow-up call. A quotation already sent is only shared again.
 */
export function QuotationShareButton({ quote }: { quote: QuoteDetail }) {
  const qc = useQueryClient();
  const settings = useSettings();
  // Pass 13, 1.7: a lead has no language yet, so English unless Hindi is chosen for this message.
  const [lang, setLang] = useState<ShareLang | undefined>();
  const send = useMutation({
    mutationFn: async () => {
      const [{ buildQuotationPdf }, share, current] = await Promise.all([
        import('./pdf/quotationPdf'),
        api<{ phone: string | null; text: string; filename: string }>(`/api/quotations/${quote.id}/share-text${langParam(lang)}`),
        api<QuoteDetail>(quotePrintPath(quote.id)).then((q) => checkQuotationId(quote.id, q)),
      ]);
      const company = current.documentContacts
        ? undefined
        : settings.data ?? (await settings.refetch({ throwOnError: true })).data;
      const blob = buildQuotationPdf(current, docSettings(company), todayIst()).output('blob');
      await shareFile(new File([blob], share.filename, { type: 'application/pdf' }), share.text, share.phone);
      if (current.sentAt) return null;
      return api<QuoteDetail>(`/api/quotations/${quote.id}/send`, { method: 'POST', body: {} });
    },
    onSuccess: async (sent) => {
      setLang(undefined);
      if (sent) {
        qc.setQueryData(quoteKey(sent.id), sent);
        toast.success('Sent on WhatsApp and marked sent');
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: quotePrintKey(quote.id) }),
        qc.invalidateQueries({ queryKey: QUOTES_KEY }),
        qc.invalidateQueries({ queryKey: SALES_ROOT }),
      ]);
    },
  });
  return (
    <>
      <Button variant="secondary" icon={Send} loading={send.isPending} onClick={() => send.mutate()}>
        Send on WhatsApp
      </Button>
      <ShareLangSwitch value={lang} shown="en" onChange={setLang} />
      {send.error && (
        <div className="basis-full">
          <ErrorBanner error={send.error} />
        </div>
      )}
    </>
  );
}
