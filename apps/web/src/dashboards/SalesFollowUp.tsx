import { can, formatINR, LEAD_STAGE_LABEL, OPEN_LEAD_STAGES } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarCheck, ClipboardSignature, FileCheck2, FileText, ReceiptIndianRupee, RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { api, ApiError } from '../api';
import { ME_KEY, useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, Card, cn, Field, formatDate, PageHeader, Select, Skeleton, StatCard } from '../components/ui';
import { SupervisorDashboard } from '../routes/dashboard';
import { SALES_ROOT, type FollowUp, type SalesSummary } from '../routes/sales/types';

interface Queue {
  asOf: string;
  page: number;
  pageSize: number;
  total: number;
  leadCount: number;
  overdue: number;
  dueToday: number;
  rows: Pick<FollowUp, 'id' | 'leadId' | 'leadName' | 'leadNo' | 'stage' | 'purpose' | 'assignedName' | 'dueDate'>[];
}

export function SalesFollowUp() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  return can(me.data.role, 'crm.manage') ? <OfficeSales userId={me.data.id} /> : <SupervisorDashboard me={me.data} />;
}

const plural = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's');
const link = 'font-medium text-blue-700 hover:underline';
const filters = ['all', 'overdue', 'today'] as const;

/** A late network response must never reset the next Indian midnight. */
export function scheduleSalesRollover(refresh: () => void) {
  const day = 86_400_000;
  let timer: number;
  const schedule = () => {
    timer = window.setTimeout(
      () => {
        schedule();
        refresh();
      },
      day - ((Date.now() + 330 * 60_000) % day) + 500,
    );
  };
  schedule();
  return () => window.clearTimeout(timer);
}

function OfficeSales({ userId }: { userId: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const scope = useSearchParam('scope') === 'mine' ? 'mine' : 'team';
  const requested = useSearchParam('due');
  const due = filters.find((v) => v === requested) ?? 'all';
  const page = Number(useSearchParam('page'));
  const params = new URLSearchParams({ scope, due, page: Number.isInteger(page) && page > 0 && page <= 1_000_000 ? String(page) : '1' });
  const change = (patch: Record<string, string | undefined>) =>
    void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, page: undefined, ...patch })) as never });
  const options = { retry: false, refetchOnWindowFocus: 'always' as const, gcTime: 0 };
  const tasks = useQuery({
    ...options,
    queryKey: [...SALES_ROOT, 'queue', userId, params.toString()],
    queryFn: ({ signal }) => api<Queue>('/api/sales/follow-up-queue?' + params, { signal }),
  });
  const summary = useQuery({
    ...options,
    queryKey: [...SALES_ROOT, 'summary', userId],
    queryFn: ({ signal }) => api<SalesSummary>('/api/sales/summary', { signal }),
  });
  const refresh = () => {
    void tasks.refetch();
    void summary.refetch();
  };
  const denied = [tasks.error, summary.error].some((e) => e instanceof ApiError && e.status === 403);
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  useEffect(
    () =>
      scheduleSalesRollover(() => {
        void qc.invalidateQueries({ queryKey: [...SALES_ROOT, 'queue', userId] });
        void qc.invalidateQueries({ queryKey: [...SALES_ROOT, 'summary', userId] });
      }),
    [qc, userId],
  );
  const q = tasks.data;
  const s = summary.data;
  const mismatched = q && s && q.asOf !== s.asOf;
  useEffect(() => {
    if (mismatched && !summary.isError && !tasks.isError) void qc.invalidateQueries({ queryKey: SALES_ROOT });
  }, [mismatched, qc, summary.isError, tasks.isError]);
  if (tasks.error || summary.error || mismatched)
    return (
      <Card title="Sales follow-up" bodyClassName="space-y-3">
        <ErrorBanner error={tasks.error ?? summary.error} />
        {mismatched && <p>Refreshing the reporting date…</p>}
        <Button onClick={refresh} loading={tasks.isFetching || summary.isFetching}>
          Retry sales dashboard
        </Button>
      </Card>
    );
  if (!q || !s) return <Skeleton className="h-64" />;
  const totalPages = Math.ceil(q.total / q.pageSize);
  const labels = { all: 'All due', overdue: 'Overdue', today: 'Due today' };
  const counts = { all: q.overdue + q.dueToday, overdue: q.overdue, today: q.dueToday };
  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        title="Sales follow-up"
        description={formatDate(q.asOf) + ' · IST'}
        actions={
          <Button variant="secondary" size="sm" icon={RefreshCw} loading={tasks.isFetching || summary.isFetching} onClick={refresh}>
            Refresh sales
          </Button>
        }
      />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
        <Card
          title="Calls and visits"
          aria-label="Follow-up tasks"
          flush
          description={plural(q.total, 'task') + ' · ' + plural(q.leadCount, 'lead')}
          actions={
            <Field label="Task owner" compact>
              <Select value={scope} onChange={(e) => change({ scope: e.target.value })}>
                <option value="team">Everyone</option>
                <option value="mine">My tasks</option>
              </Select>
            </Field>
          }
        >
          <div className="flex flex-wrap gap-1 border-b border-slate-200 px-3 py-3 sm:gap-2 md:px-5" role="group" aria-label="Due date">
            {filters.map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={v === due}
                onClick={() => change({ due: v })}
                className={cn(
                  'min-h-10 rounded-lg px-2 py-2 text-xs font-medium sm:px-3 sm:text-sm',
                  v === due ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200',
                )}
              >
                {labels[v]} <span className="ml-1 tabular-nums">{counts[v]}</span>
              </button>
            ))}
          </div>
          {q.rows.length === 0 ? (
            <div className="flex items-center gap-2 p-5 text-sm text-slate-600">
              <CalendarCheck className="size-5 text-emerald-600" aria-hidden="true" /> No follow-ups in this view
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {q.rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 text-sm md:px-5">
                  <div className="min-w-0 flex-1 basis-44">
                    <Link to="/leads/$id" params={{ id: row.leadId }} className={link}>
                      {row.leadName} <span className="inline-block text-xs text-slate-500">{row.leadNo}</span>
                    </Link>
                    <p className="mt-1 text-slate-900">{row.purpose}</p>
                    <p className="mt-1 text-xs text-slate-500">
                      {row.assignedName || 'Unassigned'} · {LEAD_STAGE_LABEL[row.stage]}
                    </p>
                  </div>
                  {row.dueDate < q.asOf ? (
                    <Badge tone="red">Overdue · {formatDate(row.dueDate)}</Badge>
                  ) : (
                    <Badge tone="amber">Due today</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 p-4">
              <Button size="sm" variant="secondary" disabled={q.page <= 1} onClick={() => change({ page: String(q.page - 1) })}>
                Previous
              </Button>
              <span className="text-sm tabular-nums" aria-live="polite">
                Page {q.page} of {totalPages}
              </span>
              <Button size="sm" variant="secondary" disabled={q.page >= totalPages} onClick={() => change({ page: String(q.page + 1) })}>
                Next
              </Button>
            </div>
          )}
        </Card>
        <Card title="Lead pipeline" description={plural(s.leads.open, 'open lead') + ' · all staff'} bodyClassName="space-y-4">
          {OPEN_LEAD_STAGES.map((stage) => {
            const count = s.leads.byStage[stage];
            return (
              <Link key={stage} to={'/leads?tab=' + stage} className="block text-sm">
                <span className="flex justify-between gap-2">
                  <span className={link}>{LEAD_STAGE_LABEL[stage]}</span> <strong>{count}</strong>
                </span>
                <span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-slate-100">
                  <span
                    className="block h-full rounded-full bg-blue-500"
                    style={{ width: (s.leads.open ? (100 * count) / s.leads.open : 0) + '%' }}
                  />
                </span>
              </Link>
            );
          })}
          <div className="border-t border-slate-200 pt-4 text-sm">
            <p className="text-slate-600">Win rate · closed leads</p>
            {s.conversionBps === null ? (
              <p className="mt-1 font-semibold">No closed leads</p>
            ) : (
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-2xl font-semibold tabular-nums">{s.conversionBps / 100}%</span>
                <span>
                  {s.leads.byStage.won} won · {s.leads.byStage.lost} lost
                </span>
              </div>
            )}
          </div>
        </Card>
      </div>
      <section aria-label="Company totals">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Company totals</h2>
          <div className="flex flex-wrap gap-4 text-sm">
            <Link className={link} to={'/quotations' as string}>
              All quotations
            </Link>
            <Link className={link} to={'/bookings' as string}>
              All bookings
            </Link>
            <Link className={link} to={'/receivables' as string}>
              Client receivables
            </Link>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 [&_.tabular-nums]:whitespace-normal [&_.tabular-nums]:[overflow-wrap:anywhere]">
          <StatCard
            label="Open quotations"
            icon={FileText}
            value={formatINR(s.quotes.sentOpenValuePaise)}
            sub={s.quotes.sentOpen + ' valid · Smart estimate incl. GST'}
          />
          <StatCard
            label="Accepted quotations"
            icon={FileCheck2}
            tone="green"
            value={formatINR(s.quotes.wonValuePaise)}
            sub={s.quotes.won + ' accepted · chosen package incl. GST'}
          />
          <StatCard
            label="Booked this month"
            icon={ClipboardSignature}
            tone="violet"
            value={formatINR(s.bookings.thisMonthValuePaise)}
            sub={plural(s.bookings.thisMonth, 'booking') + ' · before GST · includes pre-bookings'}
          />
          <StatCard
            label="Client receivables"
            icon={ReceiptIndianRupee}
            tone="amber"
            value={formatINR(s.receivables.totalPaise)}
            sub="Outstanding ledger balance"
          />
        </div>
      </section>
    </div>
  );
}
