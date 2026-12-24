import { formatINR } from '@aghora/shared';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Callout, Card, cn, formatDate } from '../../components/ui';

/** GET /api/projects/:id/rera-account (Pass 8, 2.5). */
export interface ReraAccount {
  reraNo: string | null;
  accountName: string | null;
  /** Pass 9, 2.6: the day the account was designated; paid in and taken out count from it. */
  accountFrom: string | null;
  /** Pass 9, 2.6: what the account held before that day (not counted). */
  beforePaise: number;
  collectionsPaise: number;
  requiredPaise: number;
  paidInPaise: number;
  takenOutPaise: number;
  balancePaise: number;
  shortPaise: number;
  note: string;
}

export const reraAccountKey = (projectId: string) => ['projects', projectId, 'rera-account'] as const;

/**
 * Pass 8, 2.5: the RERA 70% account of a development project: collections, the 70% to hold, what was
 * paid in and taken out (from the day the account was designated, Pass 9, 2.6), and the shortfall.
 * Shows nothing for a project that is not a development.
 */
export function ReraAccountCard({ projectId, footer }: { projectId: string; /** Pass 10, 2.6: the link to the year's statement. */ footer?: ReactNode }) {
  const q = useQuery({
    queryKey: reraAccountKey(projectId),
    queryFn: () => api<ReraAccount>(`/api/projects/${projectId}/rera-account`),
  });
  if (q.error instanceof ApiError && q.error.code === 'NOT_A_DEVELOPMENT_PROJECT') return null;
  const r = q.data;
  const row = (label: string, value: number, strong = false) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className={cn('text-sm', strong ? 'font-semibold text-slate-900' : 'text-slate-600')}>{label}</dt>
      <dd className={cn('text-sm tabular-nums', strong ? 'font-semibold text-slate-900' : 'text-slate-800')}>{formatINR(value)}</dd>
    </div>
  );
  return (
    <Card title="RERA account" titleId="rera-account" aria-labelledby="rera-account" description="70% of the money from buyers is held in this bank account">
      {q.error ? (
        <ErrorBanner error={q.error} />
      ) : !r ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : (
        <>
          <p className="mb-2 text-sm text-slate-700">
            {r.reraNo ? <>RERA number <span className="font-medium text-slate-900">{r.reraNo}</span></> : 'No RERA number entered yet.'}
            {' · '}
            {r.accountName ?? 'No RERA bank account chosen yet. The owner chooses it on the project.'}
          </p>
          {r.accountFrom && <p className="mb-2 text-label text-slate-500">Counted from {formatDate(r.accountFrom)}</p>}
          <dl className="divide-y divide-slate-100">
            {row('Collected from buyers', r.collectionsPaise)}
            {row('70% to hold', r.requiredPaise)}
            {row('Paid into the RERA account', r.paidInPaise)}
            {row('Taken out', r.takenOutPaise)}
            {row('Balance', r.balancePaise, true)}
          </dl>
          {r.accountFrom && r.beforePaise !== 0 && (
            <p className="mt-2 text-sm text-slate-600 tabular-nums">
              {`In the account before ${formatDate(r.accountFrom)}: ${formatINR(r.beforePaise).replace(/\.00$/, '')} (not counted; CA to confirm)`}
            </p>
          )}
          <p className={cn('mt-2 text-sm font-semibold', r.shortPaise > 0 ? 'text-red-700' : 'text-emerald-700')}>
            {r.shortPaise > 0 ? `Short ${formatINR(r.shortPaise).replace(/\.00$/, '')}` : 'The 70% is held.'}
          </p>
          <Callout tone="warning" className="mt-3">
            <p>{r.note}</p>
          </Callout>
          {r.accountName && footer}
        </>
      )}
    </Card>
  );
}
