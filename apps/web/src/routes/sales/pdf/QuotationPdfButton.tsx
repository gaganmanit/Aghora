import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/ui';
import { docSettings, useSettings } from '../../../masterData';
import { todayIst } from '../../../workflow';
import { ErrorBanner } from '../../../components/ErrorBanner';
import { api, ApiError } from '../../../api';
import { checkQuotationId } from '../quotationDocument';
import { quotePrintKey, quotePrintPath, type QuoteDetail } from '../types';

// Preserve specific server errors and the PDF font warning. Never display raw
// browser exceptions, which can include private request details.
function failExport(error: unknown, code: string, message: string): never {
  if (error instanceof ApiError) throw error;
  throw new ApiError(0, code, message);
}

/** Load the PDF renderer and embedded fonts only when a proposal is downloaded. */
export function QuotationPdfButton({ quote }: { quote: QuoteDetail }) {
  const settings = useSettings(!quote.documentContacts);
  const qc = useQueryClient();
  const download = useMutation({
    mutationFn: async () => {
      // A tab can outlive the assets it opened. Resolve the renderer before the final read.
      const renderer = await import('./quotationPdf').catch(error =>
        failExport(error, 'PDF_MODULE', 'PDF tools could not load. Reload this quotation, then choose Download PDF again.'));
      const read = async () => checkQuotationId(quote.id, await api<QuoteDetail>(quotePrintPath(quote.id)).catch(error =>
        failExport(error, 'PDF_QUOTE', 'Could not refresh the quotation. Check your connection and try again.')));
      const first = await read();
      const company = first.documentContacts ? undefined : await settings.refetch({ throwOnError: true }).then(result => {
        if (!result.data) throw new ApiError(0, 'PDF_COMPANY', 'Could not refresh company details. Try again.');
        return result.data;
      }).catch(error => failExport(error, 'PDF_COMPANY', 'Could not refresh company details. Check your connection and try again.'));
      // Drafts depend on a separate settings read. A quotation can change or become
      // inaccessible during that request. Never publish an earlier response over it.
      const current = first.documentContacts ? first : await read();
      qc.setQueryData(quotePrintKey(current.id), current);
      try {
        const pdf = renderer.buildQuotationPdf(current, docSettings(company), todayIst());
        await pdf.save(renderer.quotationPdfFilename(current), { returnPromise: true });
      } catch (error) {
        failExport(error, 'PDF_EXPORT', 'Could not create or save the PDF. Check the quotation preview and try again.');
      }
    },
  });
  const needsReload = download.error instanceof ApiError && download.error.code === 'PDF_MODULE';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button icon={Download} loading={download.isPending} onClick={() => download.mutate()}>Download PDF</Button>
      <ErrorBanner error={download.error} />
      {needsReload && (
        <Button variant="secondary" icon={RefreshCw} onClick={() => window.location.reload()}>Reload quotation</Button>
      )}
    </div>
  );
}
