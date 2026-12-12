import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Button } from '../../../components/ui';
import { docSettings, useSettings } from '../../../masterData';
import { todayIst } from '../../../workflow';
import { ErrorBanner } from '../../../components/ErrorBanner';
import { api } from '../../../api';
import { quoteKey, type QuoteDetail } from '../types';

/** Load the PDF renderer and embedded fonts only when a proposal is downloaded. */
export function QuotationPdfButton({ quote }: { quote: QuoteDetail }) {
  const settings = useSettings();
  const qc = useQueryClient();
  const download = useMutation({
    mutationFn: async () => {
      // Another session may have withdrawn or superseded this version while it was open.
      const [current, company, renderer] = await Promise.all([
        api<QuoteDetail>(`/api/quotations/${quote.id}`),
        settings.refetch({ throwOnError: true }),
        import('./quotationPdf'),
      ]);
      if (!company.data) throw new Error('Company settings could not be loaded.');
      qc.setQueryData(quoteKey(current.id), current);
      const pdf = renderer.buildQuotationPdf(current, docSettings(company.data), todayIst());
      await pdf.save(renderer.quotationPdfFilename(current), { returnPromise: true });
    },
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button icon={Download} loading={download.isPending} onClick={() => download.mutate()}>Download PDF</Button>
      <ErrorBanner error={download.error} />
    </div>
  );
}
