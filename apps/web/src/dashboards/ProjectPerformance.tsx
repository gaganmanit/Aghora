import { BUDGET_HEAD_LABEL, can, dateSchema, formatINR, fyOf, fyRange } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Building2, ChartNoAxesCombined, CircleAlert, FileSignature, ReceiptIndianRupee, Wallet } from 'lucide-react';
import { api } from '../api';
import { useMe } from '../auth';
import { Meter, useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, Card, EmptyState, Field, formatDate, Input, PageHeader, Select, Skeleton, StatCard } from '../components/ui';
import { useProjects } from '../masterData';
import { CashPosition, CostOutlook } from '../routes/analytics/parts';
import type { Analytics, BudgetRow } from '../routes/analytics/types';
import { SupervisorDashboard } from '../routes/dashboard';
import type { BookingRow } from '../routes/sales/types';
import { todayIst } from '../workflow';

/** Current cost heads use the Analytics calculation, including project asset purchases. */
function BudgetState({ row }: { row: BudgetRow }) {
  if (!row.hasBudget) return <Badge tone="slate">Budget not set</Badge>;
  const over = row.actualPaise - row.budgetPaise;
  return <Badge tone={over > 0 ? 'red' : 'green'}>{over > 0 ? formatINR(over) + ' over budget' : formatINR(-over) + ' budget left'}</Badge>;
}
const linkStyle = 'inline-flex items-center gap-1 text-sm font-medium text-blue-700 hover:underline';
const validDate = (value: string | undefined) => (value && value <= todayIst() && dateSchema.safeParse(value).success ? value : todayIst());

export function ProjectPerformance() {
  const me = useMe().data;
  if (!me) return <Skeleton className="h-64 rounded-xl" />;
  return can(me.role, 'reports.view') ? <OfficePerformance /> : <SupervisorDashboard me={me} />;
}
function OfficePerformance() {
  const projects = useProjects();
  const navigate = useNavigate();
  const selected = useSearchParam('projectId') ?? '';
  const to = validDate(useSearchParam('asOf'));
  const from = fyRange(fyOf(to)).from;
  const change = (patch: Record<string, string | undefined>) =>
    void navigate({ to: '/', replace: true, search: ((old: Record<string, unknown>) => ({ ...old, ...patch })) as never });
  const qs = new URLSearchParams({ from, to, ...(selected ? { projectId: selected } : {}) });
  const analysis = useQuery({ queryKey: ['analytics', qs.toString()], queryFn: () => api<Analytics>('/api/analytics?' + qs), retry: false });
  const bookings = useQuery({
    queryKey: ['project-performance', 'bookings', selected],
    queryFn: () =>
      api<BookingRow[]>('/api/bookings?kind=turnkey&stage=pre_booking' + (selected ? '&projectId=' + encodeURIComponent(selected) : '')),
    retry: false,
  });
  const rows = analysis.error ? [] : (analysis.data?.budgets ?? []);
  const actual = rows.reduce((s, p) => s + p.actualPaise, 0);
  const billed = rows.reduce((s, p) => s + p.revenuePaise, 0);
  const budgeted = rows.filter((p) => p.hasBudget);
  const missing = rows.length - budgeted.length;
  const over = budgeted.filter((p) => p.actualPaise > p.budgetPaise);
  const remaining = budgeted.reduce((s, p) => s + p.budgetPaise - p.actualPaise, 0);
  const pending = bookings.error
    ? []
    : (bookings.data ?? []).filter((b) => b.kind === 'turnkey' && b.stage === 'pre_booking' && (!selected || b.projectId === selected));
  const path = (projectId?: string) =>
    '/analytics?' + new URLSearchParams({ from, to, ...(projectId ? { projectId } : selected ? { projectId: selected } : {}) });
  const loaded = analysis.isSuccess;
  const number = (v: number) => (loaded ? formatINR(v) : '—');
  const projectName = projects.data?.find((p) => p.id === selected)?.name;
  const collectionsPath: string = '/receivables';
  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        eyebrow={<span className="text-sm font-medium text-blue-700">PROJECT CONTROL</span>}
        title="Project performance"
        description={'Recorded spend and billing through ' + formatDate(to) + (projectName ? ' · ' + projectName : ' · all projects')}
        actions={
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Project">
              <Select value={selected} onChange={(e) => change({ projectId: e.target.value || undefined })} wrapperClassName="w-full sm:w-56">
                <option value="">All projects</option>
                {projects.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="As of">
              <Input
                className="w-40"
                type="date"
                value={to}
                max={todayIst()}
                onChange={(e) => {
                  if (dateSchema.safeParse(e.target.value).success) change({ asOf: e.target.value });
                }}
              />
            </Field>
          </div>
        }
      />
      <ErrorBanner error={analysis.error ?? projects.error} />
      {analysis.error ? (
        <Card>
          <Button variant="secondary" onClick={() => void analysis.refetch()}>
            Retry project analysis
          </Button>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-4 [&_.tabular-nums]:whitespace-normal [&_.tabular-nums]:[overflow-wrap:anywhere]">
            <StatCard
              label="Recorded spend"
              value={number(actual)}
              icon={Wallet}
              loading={analysis.isPending}
              sub="Project to date · includes assets"
            />
            <StatCard
              label="Posted billing"
              value={number(billed)}
              icon={ReceiptIndianRupee}
              tone="green"
              loading={analysis.isPending}
              sub="Before GST · posted entries"
            />
            <StatCard
              label="Billing less spend"
              value={number(billed - actual)}
              icon={ChartNoAxesCombined}
              tone={billed < actual ? 'amber' : 'blue'}
              loading={analysis.isPending}
              sub="Recorded difference to date"
            />
            <StatCard
              label="Budget remaining"
              value={loaded ? (budgeted.length ? formatINR(remaining) : 'Not set') : '—'}
              icon={Building2}
              tone={remaining < 0 ? 'red' : 'slate'}
              loading={analysis.isPending}
              sub={loaded ? budgeted.length + ' budgeted · ' + missing + ' without a budget' : 'Recorded project budgets'}
            />
          </div>
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.75fr)_minmax(280px,1fr)]">
            <Card
              title="Project comparison"
              aria-label="Project comparison"
              description="Project-to-date values from posted entries. Recorded spend includes fixed assets and the cost heads used in Analytics."
              actions={
                <Link to={path()} className={linkStyle}>
                  Open project analysis
                  <ArrowUpRight className="size-4" aria-hidden="true" />
                </Link>
              }
              flush
            >
              {analysis.isPending ? (
                <div className="space-y-4 p-5">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-28 rounded-lg" />
                  ))}
                </div>
              ) : rows.length === 0 ? (
                <EmptyState
                  compact
                  icon={Building2}
                  title="No projects in this view"
                  description="Choose another project or create a project in Masters."
                />
              ) : (
                <ul className="divide-y divide-slate-200">
                  {rows.map((row) => (
                    <li key={row.projectId} className="space-y-3 p-4 md:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 basis-44">
                          <Link to={path(row.projectId)} className="font-semibold text-slate-900 hover:text-blue-700 hover:underline">
                            {row.projectCode} · {row.projectName}
                          </Link>
                          <p className="mt-1 text-xs text-slate-500">
                            {row.status === 'closed' ? 'Closed project' : 'Active project'} ·{' '}
                            {row.hasBudget ? 'Budget ' + formatINR(row.budgetPaise) : 'Budget not set'}
                          </p>
                        </div>
                        <BudgetState row={row} />
                      </div>
                      <div className="grid grid-cols-1 gap-3 text-sm min-[420px]:grid-cols-2">
                        <div>
                          <p className="text-slate-500">Recorded spend</p>
                          <p className="mt-1 font-semibold tabular-nums text-slate-900">{formatINR(row.actualPaise)}</p>
                        </div>
                        <div>
                          <p className="text-slate-500">Posted billing</p>
                          <p className="mt-1 font-semibold tabular-nums text-slate-900">{formatINR(row.revenuePaise)}</p>
                        </div>
                      </div>
                      <CostOutlook row={row} className="rounded-lg bg-slate-50 px-3 py-2.5" />
                      <CashPosition row={row} className="rounded-lg border border-slate-100 px-3 py-2.5" />
                      {row.hasBudget && (
                        <div>
                          <Meter
                            value={row.actualPaise}
                            max={row.budgetPaise}
                            tone={row.actualPaise > row.budgetPaise ? 'red' : 'blue'}
                            label={row.projectCode + ' spend against budget'}
                          />
                          <p className="mt-1 text-right text-xs text-slate-500">
                            {Math.round((row.actualPaise / row.budgetPaise) * 100)}% of budget recorded
                          </p>
                        </div>
                      )}
                      <details className="text-sm">
                        <summary className="cursor-pointer font-medium text-slate-700">Cost breakdown</summary>
                        <dl className="mt-3 space-y-2">
                          {row.heads.map((head) => (
                            <div key={head.head} className="flex justify-between gap-2">
                              <dt className="text-slate-500">{BUDGET_HEAD_LABEL[head.head]}</dt>
                              <dd className="font-medium text-slate-800 tabular-nums">{formatINR(head.actualPaise)}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    </li>
                  ))}
                </ul>
              )}
              <p className="border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-500">
                Billing less spend reflects the entries recorded so far. Final profit depends on the completed scope, remaining costs and final
                account.
              </p>
            </Card>
            <div className="space-y-4">
              <Card
                title="Needs attention"
                description="Current budget and signing records"
                bodyClassName="space-y-4"
                aria-label="Project actions"
              >
                {analysis.isPending ? (
                  <Skeleton className="h-20" />
                ) : (
                  <>
                    <div className="flex items-start gap-2">
                      <CircleAlert
                        className={'mt-0.5 size-4 shrink-0 ' + (over.length ? 'text-red-600' : 'text-slate-400')}
                        aria-hidden="true"
                      />
                      <div>
                        <p className="text-sm font-semibold text-slate-800">
                          {over.length} {over.length === 1 ? 'project exceeds' : 'projects exceed'} budget
                        </p>
                        <p className="mt-1 text-xs text-slate-500">Review the recorded cost heads and remaining scope.</p>
                      </div>
                    </div>
                    {over.map((p) => (
                      <Link key={p.projectId} to={path(p.projectId)} className="block text-sm font-medium text-red-700 hover:underline">
                        {p.projectCode} · {formatINR(p.actualPaise - p.budgetPaise)} above budget
                      </Link>
                    ))}
                    {missing > 0 && (
                      <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
                        {missing} {missing === 1 ? 'project has' : 'projects have'} no recorded budget. Open project analysis to set the cost
                        heads.
                      </p>
                    )}
                  </>
                )}
                <div className="border-t border-slate-200 pt-3">
                  <div className="mb-3 flex items-center gap-2">
                    <FileSignature className="size-4 text-blue-600" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-slate-800">Awaiting signed agreement</h3>
                  </div>
                  <ErrorBanner error={bookings.error} />
                  {bookings.isPending ? (
                    <Skeleton className="h-14" />
                  ) : bookings.error ? (
                    <Button size="sm" variant="ghost" onClick={() => void bookings.refetch()}>
                      Retry signing records
                    </Button>
                  ) : pending.length === 0 ? (
                    <p className="text-sm text-slate-500">No turnkey pre-bookings are awaiting execution.</p>
                  ) : (
                    <ul className="space-y-3">
                      {pending.slice(0, 6).map((b) => (
                        <li key={b.id}>
                          <Link to="/bookings/$id" params={{ id: b.id }} className="block text-sm font-medium text-blue-700 hover:underline">
                            {b.bookingNo} · {b.clientName}
                          </Link>
                          <p className="mt-0.5 text-xs text-slate-500">Both signatures and the signed copy must be recorded.</p>
                        </li>
                      ))}
                      {pending.length > 6 && <li className="text-xs text-slate-500">{pending.length - 6} more pre-bookings in Bookings</li>}
                    </ul>
                  )}
                </div>
              </Card>
              <Card title="Reading these figures" bodyClassName="space-y-3 text-sm leading-6 text-slate-600">
                <p>Spend and billing are project-to-date through the reporting date. Budget comparisons use the current saved cost heads.</p>
                <p>Billing comes from posted revenue entries. Receipts, GST and unsigned quotation values are tracked separately.</p>
                <Link to={collectionsPath} className={linkStyle}>
                  Open client collections
                  <ArrowUpRight className="size-4" aria-hidden="true" />
                </Link>
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
