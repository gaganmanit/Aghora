import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Copy } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, formatDate, toast } from '../../components/ui';
import { woKey, type WoItem } from './types';

/** Pass 12, 4.2: the job line an item does ("Line 1: Interior paint"), and why his rate is above our cost. */
export function JobLineNote({ item }: { item: WoItem }) {
  if (!item.jobLineId) return null;
  return (
    <>
      <p className="mt-0.5 text-label text-slate-500">{`Line ${item.jobLineNo}: ${item.jobLineDescription}`}</p>
      {item.overCostReason && <p className="mt-0.5 text-label text-amber-800">{`Above our cost: ${item.overCostReason}`}</p>}
    </>
  );
}

interface Copyable { id: string; docNo: string | null; measuredOn: string }
interface CopyResult { measurement: { id: string }; leftOut: Array<{ lineNo: number; description: string; rows: number }> }

/**
 * Pass 12, 4.2: **Copy client measurement**. The verified client measurements of the job not yet
 * copied to this order; one tap makes a draft of the contractor's book from the rows of lines this
 * order does, in the same kind of unit. The office checks it; it follows his book's own workflow.
 */
export function CopyClientMeasurement({ woId }: { woId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ['work-orders', woId, 'job-measurements'];
  const list = useQuery({ queryKey: key, queryFn: () => api<Copyable[]>(`/api/work-orders/${woId}/job-measurements`) });
  const copy = useMutation({
    mutationFn: (jobMeasurementId: string) => api<CopyResult>(`/api/work-orders/${woId}/copy-job-measurement`, { method: 'POST', body: { jobMeasurementId } }),
    onSuccess: async (r) => {
      await Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: woKey(woId) })]);
      const left = r.leftOut.map((l) => `line ${l.lineNo} (${l.description})`).join(', ');
      toast.success(left ? `Copied as a draft. Left out: ${left}, not on this order in the same unit.` : 'Copied as a draft of his book');
      void navigate({ to: '/measurements/$id', params: { id: r.measurement.id } });
    },
  });
  const rows = list.data ?? [];
  return (
    <Card title="Copy client measurement" description={rows.length ? "A draft of his book from the client's verified sheet. Check it before it goes for verification." : 'No verified client measurement is waiting to be copied.'}>
      <ErrorBanner error={list.error ?? copy.error} />
      {rows.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {rows.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm text-slate-800">{`${m.docNo ?? 'Client sheet'} · ${formatDate(m.measuredOn)}`}</span>
              <Button size="sm" variant="secondary" icon={Copy} loading={copy.isPending && copy.variables === m.id} onClick={() => copy.mutate(m.id)}>
                Copy into his book
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
