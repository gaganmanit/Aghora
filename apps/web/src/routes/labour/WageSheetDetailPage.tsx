import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { api } from '../../api';
import { DataTable, type Column } from '../../components/DataTable';
import { DocHistory } from '../../components/DocHistory';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { WorkflowActions } from '../../components/WorkflowActions';
import { useMe } from '../../auth';
import { wageSheetKey, type WageSheetDetail, type WageSheetLine } from './types';

const columns: Column<WageSheetLine>[] = [
  { header: 'Labourer', cell: (l) => l.partyName },
  { header: 'Days', numeric: true, cell: (l) => `${l.days} (${l.presentDays}P ${l.halfDays}H)` },
  { header: 'OT hours', numeric: true, cell: (l) => l.otHours },
  { header: 'Rate / day', numeric: true, cell: (l) => formatINR(l.dailyRatePaise) },
  { header: 'OT amount', numeric: true, cell: (l) => formatINR(l.otPaise) },
  { header: 'Amount', numeric: true, cell: (l) => formatINR(l.amountPaise) },
];

/** One wage sheet: period, lines, total, workflow buttons and history. */
export function WageSheetDetailPage({ id }: { id: string }) {
  const me = useMe().data;
  const navigate = useNavigate();
  const q = useQuery({ queryKey: wageSheetKey(id), queryFn: () => api<WageSheetDetail>(`/api/wage-sheets/${id}`) });
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data || !me) return <p>Loading…</p>;
  const s = q.data;

  return (
    <div className="space-y-6">
      <div>
        <Link to="/labour/wage-sheets" className="text-sm underline">
          ← All wage sheets
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">
            Wage sheet {s.fromDate} to {s.toDate}
          </h1>
          <StatusBadge status={s.status} />
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium">Project</dt>
          <dd>
            {s.projectCode} {s.projectName}
          </dd>
          {s.docNo && (
            <>
              <dt className="font-medium">Entry</dt>
              <dd>{s.docNo}</dd>
            </>
          )}
          <dt className="font-medium">Overtime</dt>
          <dd>
            {s.hoursPerDay} h day, {s.otMultiplier}× rate
          </dd>
          {s.createdByName && (
            <>
              <dt className="font-medium">Created by</dt>
              <dd>
                {s.createdByName}
                {s.createdByRole ? ` (${s.createdByRole})` : ''}
              </dd>
            </>
          )}
        </dl>
      </div>

      <section aria-labelledby="lines-h" className="space-y-3">
        <h2 id="lines-h" className="text-lg font-bold">Lines</h2>
        <DataTable columns={columns} rows={s.lines} rowKey={(l) => String(l.lineNo)} />
        <p className="text-right text-lg font-bold">
          Total <span className="tabular-nums">{formatINR(s.totalPaise)}</span>
        </p>
      </section>

      <section aria-labelledby="actions-h" className="space-y-2">
        <h2 id="actions-h" className="sr-only">Actions</h2>
        <WorkflowActions docType="wage_sheet" doc={s} onDone={(a) => a === 'discard' && void navigate({ to: '/labour/wage-sheets' })} />
      </section>

      <DocHistory history={s.history} />
    </div>
  );
}
