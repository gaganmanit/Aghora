import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CalendarRange, Clock, FolderKanban, Hash, IndianRupee, UserRound, Users } from 'lucide-react';
import { useMe } from '../../auth';
import { api } from '../../api';
import { DocHistory } from '../../components/DocHistory';
import { DocLoadError } from '../../components/DocLoadError';
import { BackLink, Card, DataTable, DetailList, DocPageSkeleton, FootCell, formatDate, PageHeader, StatusBadge, type Column } from '../../components/ui';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { wageSheetKey, type WageSheetDetail, type WageSheetLine } from './types';

const columns: Column<WageSheetLine>[] = [
  { header: 'Labourer', cell: (l) => <span className="font-medium text-slate-900">{l.partyName}</span> },
  {
    header: 'Days',
    numeric: true,
    cell: (l) => (
      <div className="flex flex-col items-end">
        {l.days}
        <span className="text-label text-slate-500">
          {l.presentDays} P · {l.halfDays} H
        </span>
      </div>
    ),
  },
  { header: 'OT hours', numeric: true, cell: (l) => l.otHours },
  { header: 'Rate / day', numeric: true, cell: (l) => formatINR(l.dailyRatePaise) },
  { header: 'OT amount', numeric: true, cell: (l) => formatINR(l.otPaise) },
  { header: 'Amount', numeric: true, cell: (l) => formatINR(l.amountPaise) },
];

/** One wage sheet: period and facts, lines with a totals row, workflow buttons and history. */
export function WageSheetDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: wageSheetKey(id), queryFn: () => api<WageSheetDetail>(`/api/wage-sheets/${id}`) });
  const me = useMe().data;
  if (q.error) return <DocLoadError error={q.error} backTo="/labour/wage-sheets" backLabel="All wage sheets" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  return <SheetView s={q.data} />;
}

function SheetView({ s }: { s: WageSheetDetail }) {
  const navigate = useNavigate();
  const workflow = useWorkflowActions({ docType: 'wage_sheet', doc: s, onDone: (a) => a === 'discard' && void navigate({ to: '/labour/wage-sheets' }) });
  const sum = (pick: (l: WageSheetLine) => number) => s.lines.reduce((t, l) => t + pick(l), 0);
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to="/labour/wage-sheets">All wage sheets</BackLink>}
        title={`Wage sheet ${formatDate(s.fromDate)} to ${formatDate(s.toDate)}`}
        badge={<StatusBadge status={s.status} />}
        meta={
          <>
            <span className="font-medium text-slate-700">
              {s.projectCode} {s.projectName}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-slate-700 tabular-nums">{formatINR(s.totalPaise)}</span>
          </>
        }
        actions={workflow.buttons ?? undefined}
      />
      {workflow.feedback && <div className="-mt-2 mb-5">{workflow.feedback}</div>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
        <div className="min-w-0 space-y-5">
          <Card flush>
            <DetailList
              items={[
                { label: 'Project', icon: FolderKanban, value: `${s.projectCode} ${s.projectName}` },
                { label: 'Period', icon: CalendarRange, value: `${formatDate(s.fromDate)} – ${formatDate(s.toDate)}` },
                { label: 'Total wages', icon: IndianRupee, value: formatINR(s.totalPaise) },
                { label: 'Labourers', icon: Users, value: String(s.lines.length) },
                { label: 'Overtime', icon: Clock, value: `${s.hoursPerDay} h day, ${s.otMultiplier}× rate` },
                s.docNo ? { label: 'Entry', icon: Hash, value: s.docNo } : s.createdByName && {
                  label: 'Created by',
                  icon: UserRound,
                  value: (
                    <>
                      {s.createdByName}
                      {s.createdByRole ? ` (${s.createdByRole})` : ''}
                    </>
                  ),
                },
              ]}
            />
          </Card>
          <Card flush title={<span id="lines-h">Lines</span>} description="Days worked from attendance, at each labourer's daily rate." aria-labelledby="lines-h">
            <DataTable
              bare
              label="Wage sheet lines"
              columns={columns}
              rows={s.lines}
              rowKey={(l) => String(l.lineNo)}
              foot={
                <tr>
                  <FootCell colSpan={4}>Total</FootCell>
                  <FootCell numeric>{formatINR(sum((l) => l.otPaise))}</FootCell>
                  <FootCell numeric className="text-base">
                    {formatINR(s.totalPaise)}
                  </FootCell>
                </tr>
              }
            />
          </Card>
        </div>
        <DocHistory history={s.history} />
      </div>
    </div>
  );
}
