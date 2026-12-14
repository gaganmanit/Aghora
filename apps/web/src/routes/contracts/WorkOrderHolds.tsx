import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { api } from '../../api';
import { Button, Callout, formatDate } from '../../components/ui';

interface Failure {
  inspectionId: string;
  docNo: string | null;
  milestone: string;
  location: string;
  inspectionDate: string;
  /** The stage is marked done, so the failure holds RA bills; otherwise it holds marking it done. */
  stageDone?: boolean;
}

/** Inform the office before approval. The server makes the decision in the posting transaction. */
export function WorkOrderHolds({ id }: { id: string }) {
  const check = useQuery({
    queryKey: ['quality', 'work-order-holds', id],
    queryFn: () => api<{ failures: Failure[] }>(`/api/work-orders/${id}/quality-holds`),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });
  if (!check.isError && !check.data?.failures.length) return null;
  const retry = (
    <Button type="button" variant="secondary" size="sm" icon={RefreshCw} loading={check.isFetching} onClick={() => void check.refetch()}>
      Check again
    </Button>
  );
  if (check.isError) {
    return (
      <Callout className="mb-5" role="status" tone="warning" title="Quality check unavailable" action={retry}>
        The inspection list could not be loaded. The server checks it again before approval.
      </Callout>
    );
  }
  return (
    <Callout className="mb-5" role="status" tone="warning" title="Quality hold on this work order" action={retry}>
      <p>These failed checks are on this contractor’s work. Repair the work and get a passing re-inspection signed off.</p>
      <ul className="mt-2 space-y-1 break-words">
        {check.data?.failures.map((item) => (
          <li key={item.inspectionId}>
            <Link to="/quality/$id" params={{ id: item.inspectionId }} className="font-medium underline underline-offset-2">
              {item.docNo ?? 'Inspection'} · {item.milestone}
            </Link>
            {' · '}{item.location} · {formatDate(item.inspectionDate)}
            {item.stageDone !== undefined && (
              <span className="block text-sm">{item.stageDone ? 'Holds RA bills: this stage is marked done.' : 'Holds marking this stage done. RA bills for finished stages can still be posted.'}</span>
            )}
          </li>
        ))}
      </ul>
    </Callout>
  );
}
