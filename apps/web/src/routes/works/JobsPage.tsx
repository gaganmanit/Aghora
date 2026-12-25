import { TRADE_LABEL } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { HardHat, MapPin } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Card, EmptyState, LoadingState, PageHeader } from '../../components/ui';
import { jobsKey, type JobRow } from './types';

/**
 * Pass 12, 1.6: the trade works jobs. Every role reads the same list with no money; a supervisor
 * sees only the jobs on their sites (the server filters). One card per job, one column on a phone.
 */
export function JobsPage() {
  const q = useQuery({ queryKey: jobsKey, queryFn: () => api<JobRow[]>('/api/jobs') });
  return (
    <div>
      <PageHeader title="Jobs" description="Trade works jobs: what each includes and how much is measured." />
      {q.error && <ErrorBanner error={q.error} />}
      {!q.data && !q.error && <LoadingState />}
      {q.data && q.data.length === 0 && (
        <Card>
          <EmptyState icon={HardHat} title="No jobs yet" description="A trade works quotation becomes a job when it is booked." />
        </Card>
      )}
      {q.data && q.data.length > 0 && (
        <ul aria-label="Jobs" className="grid gap-3 lg:grid-cols-2">
          {q.data.map((j) => (
            <li key={j.bookingId}>
              <Card className="h-full">
                <Link to="/jobs/$id" params={{ id: j.bookingId }} className="block text-[15px] font-semibold text-slate-900 hover:text-blue-700 hover:underline">
                  {j.clientName} · {j.bookingNo}
                </Link>
                <p className="mt-1 text-sm text-slate-600">
                  {j.projectCode} {j.projectName}
                </p>
                {j.siteAddress && (
                  <p className="mt-0.5 flex items-start gap-1.5 text-label text-slate-500">
                    <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    {j.siteAddress}
                  </p>
                )}
                <p className="mt-2 text-sm text-slate-700">{j.trades.map((t) => TRADE_LABEL[t]).join(', ') || 'No lines'}</p>
                <p className="mt-1 text-label font-medium text-slate-600">
                  {j.measuredLines} of {j.lines} lines measured
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
