import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, apiBlob } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, LoadingState } from '../../components/ui';
import { ProposalPdfButtons } from './QuotationDetailPage';
import { quoteKey, type QuoteDetail } from './types';

/**
 * /quotations/:id/print: the client proposal exactly as the client gets it, the server's PDF
 * shown inline, with Download and Share. (One renderer: what is previewed is what is sent.)
 */
export function QuotationPrintPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: quoteKey(id), queryFn: () => api<QuoteDetail>(`/api/quotations/${id}`) });
  const pdf = useQuery({ queryKey: [...quoteKey(id), 'pdf', q.data?.updatedAt ?? ''], queryFn: () => apiBlob(`/api/quotations/${id}/pdf`), enabled: !!q.data, staleTime: 0, gcTime: 0 });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!pdf.data) return;
    const u = URL.createObjectURL(pdf.data);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [pdf.data]);
  const error = q.error ?? pdf.error;
  if (error) return <ErrorBanner error={error} />;
  if (!q.data) return <LoadingState />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <BackLink to={`/quotations/${id}`}>Back to the quotation</BackLink>
          <p className="mt-1 text-sm text-slate-500">The proposal PDF as the client receives it.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ProposalPdfButtons quote={q.data} />
        </div>
      </div>
      {url ? (
        <iframe title="Construction proposal" src={url} className="h-[80vh] w-full rounded-lg border border-slate-200 bg-white shadow-card" />
      ) : (
        <LoadingState />
      )}
    </div>
  );
}
