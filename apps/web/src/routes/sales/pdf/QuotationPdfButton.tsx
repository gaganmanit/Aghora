import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download, RefreshCw } from 'lucide-react';
import { Button } from '../../../components/ui';
import { docSettings, useSettings } from '../../../masterData';
import { todayIst } from '../../../workflow';
import { ErrorBanner } from '../../../components/ErrorBanner';
import { api, ApiError } from '../../../api';
import { quoteKey, type QuoteDetail } from '../types';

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
      // Another session may have withdrawn or superseded this version while it was open.
      const current = await api<QuoteDetail>(`/api/quotations/${quote.id}`).catch(error =>
        failExport(error, 'PDF_QUOTE', 'Could not refresh the quotation. Check your connection and try again.'));
      const [company, renderer] = await Promise.all([
        current.documentContacts ? Promise.resolve(undefined) : settings.refetch({ throwOnError: true }).then(result => {
          if (!result.data) throw new ApiError(0, 'PDF_COMPANY', 'Could not refresh company details. Try again.');
          return result.data;
        }).catch(error => failExport(error, 'PDF_COMPANY', 'Could not refresh company details. Check your connection and try again.')),
        // A tab can outlive the files for the version it opened. Retrying the
        // same failed import may stay cached until the user reloads the page.
        import('./quotationPdf').catch(error =>
          failExport(error, 'PDF_MODULE', 'PDF tools could not load. Reload this quotation, then choose Download PDF again.')),
      ]);
      qc.setQueryData(quoteKey(current.id), current);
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
