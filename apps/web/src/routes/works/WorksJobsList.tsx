import { formatINR, JOB_STATUS_LABEL, TRADE_LABEL, type JobStatus, type Trade } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Hammer } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, EmptyState, LoadingState, type BadgeTone } from '../../components/ui';

/** GET /api/works-jobs (Pass 12, 4.8): office roles. */
export interface WorksJobRow {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  clientName: string;
  trades: Trade[];
  supervisors: Array<{ id: string; name: string }>;
  status: JobStatus;
  statusLabel: string;
  daysRunning: number | null;
  firstWorkedOn: string | null;
  quotedPaise: number;
  measuredPaise: number;
  billedPaise: number;
  receivedPaise: number;
  toCollectPaise: number;
}

/** '' asks for every status but Closed (the server's default). */
export type JobStatusFilter = JobStatus | 'all' | '';

export const worksJobsKey = (status: JobStatusFilter) => ['works', 'jobs-list', status] as const;

export const JOB_STATUS_TONE: Record<JobStatus, BadgeTone> = {
  running: 'blue',
  finished_not_billed: 'amber',
  awaiting_payment: 'violet',
  settled: 'green',
  closed: 'slate',
};

export function JobStatusBadge({ status, size }: { status: JobStatus; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={JOB_STATUS_TONE[status]} size={size}>
      {JOB_STATUS_LABEL[status]}
    </Badge>
  );
}

export const daysRunningText = (d: number | null) => (d === null ? 'Not started on site' : `${d} ${d === 1 ? 'day' : 'days'} running`);

/**
 * Pass 12, 4.8: the trade works jobs by status, one card each (client, booking, site, trades,
 * supervisor, days running, and quoted, billed, received and to collect). Each opens its booking.
 */
export function WorksJobsList({ status, q = '' }: { status: JobStatusFilter; q?: string }) {
  const list = useQuery({
    queryKey: worksJobsKey(status),
    queryFn: () => api<WorksJobRow[]>(`/api/works-jobs${status ? `?status=${status}` : ''}`),
  });
  const needle = q.trim().toLowerCase();
  const rows = (list.data ?? []).filter((r) => !needle || [r.clientName, r.bookingNo, r.projectCode].some((s) => s.toLowerCase().includes(needle)));
  if (list.error) return <ErrorBanner error={list.error} />;
  if (list.isPending) return <LoadingState />;
  if (rows.length === 0) return <EmptyState icon={Hammer} title="No trade works jobs here" description={status ? 'Try another status.' : 'Closed jobs are under Closed.'} />;
  return (
    <ul aria-label="Trade works jobs" className="grid gap-3 md:grid-cols-2">
      {rows.map((r) => (
        <li key={r.bookingId} className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <Link to="/bookings/$id" params={{ id: r.bookingId }} className="block truncate text-[15px] font-medium text-slate-900 hover:text-blue-700 hover:underline">
                {r.clientName}
              </Link>
              <p className="mt-0.5 text-label text-slate-500 tabular-nums">{`${r.bookingNo} · ${r.projectCode}`}</p>
            </div>
            <JobStatusBadge status={r.status} size="sm" />
          </div>
          <p className="mt-2 text-sm text-slate-700">{r.trades.map((t) => TRADE_LABEL[t]).join(', ')}</p>
          <p className="mt-0.5 text-label text-slate-500">
            {`${daysRunningText(r.daysRunning)} · ${r.supervisors.length ? r.supervisors.map((s) => s.name).join(', ') : 'No supervisor'}`}
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-label sm:grid-cols-4">
            <div>
              <dt className="text-slate-500">Quoted</dt>
              <dd className="font-medium text-slate-900 tabular-nums">{formatINR(r.quotedPaise)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Billed</dt>
              <dd className="font-medium text-slate-900 tabular-nums">{formatINR(r.billedPaise)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Received</dt>
              <dd className="font-medium text-slate-900 tabular-nums">{formatINR(r.receivedPaise)}</dd>
            </div>
            <div>
              <dt className="text-slate-500">To collect</dt>
              <dd className="font-medium text-slate-900 tabular-nums">{formatINR(r.toCollectPaise)}</dd>
            </div>
          </dl>
        </li>
      ))}
    </ul>
  );
}
