import { can, HINDRANCE_LABEL, type DocStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Camera, CircleAlert, ClipboardCheck, Clock3, MessageCircle, Milestone, NotebookPen, Plus, Scale, TriangleAlert, Users } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, BackLink, buttonClass, Card, cn, DataTable, formatDate, PageHeader, SearchInput, Select, StatCard, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import { AlignmentBadge, DprStatusBadge, hoursText, useDprSummary, varianceText, WeatherChip } from './parts';
import { DPR_LISTS_KEY, DPR_PATH, type DprKpis, type DprSummaryRow } from './types';
import { DprForm } from './DprForm';
import { fmtQty } from '../contracts/parts';

type Tab = '' | DocStatus;

/**
 * Daily progress reports: today's position per site, blockers still open, material used off
 * the norm in the last week, and every report. A supervisor sees their sites.
 */
export function DprListPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: [...DPR_LISTS_KEY, {}],
    refetchOnWindowFocus: 'always',
    queryFn: () => api<DprSummaryRow[]>('/api/dpr'),
  });
  const summary = useDprSummary();
  const projects = useProjects().data ?? [];
  const [tab, setTab] = useState<Tab>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const canWrite = !!me && can(me.role, 'dpr.create');
  const filtered = (list.error ? [] : list.data ?? []).filter((d) => (!projectId || d.projectId === projectId) && matches(q, d.docNo, d.projectCode, d.projectName, d.activities));
  const rows = filtered.filter((d) => !tab || d.status === tab);
  const count = (t: DocStatus) => (!list.error && list.data ? filtered.filter((d) => d.status === t).length : undefined);
  const s = summary.error ? undefined : summary.data;

  const columns: Column<DprSummaryRow>[] = [
    {
      header: 'Date',
      width: '120px',
      cell: (d) => (
        <Link to="/dpr/$id" params={{ id: d.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {formatDate(d.reportDate)}
        </Link>
      ),
    },
    {
      header: 'Site',
      cell: (d) => (
        <div className="min-w-28">
          <p className="font-medium text-slate-900">{d.projectCode}</p>
          <p className="text-label whitespace-nowrap text-slate-500 tabular-nums">{d.docNo ?? 'Draft'}</p>
        </div>
      ),
    },
    {
      header: 'Work done',
      cell: (d) => <p className="line-clamp-2 max-w-[26rem] min-w-56 text-slate-700">{d.activities ?? <span className="text-slate-400">Nothing reported</span>}</p>,
    },
    {
      header: 'Weather',
      hideOnSmall: true,
      cell: (d) => <WeatherChip weather={d.weather} className="whitespace-nowrap" />,
    },
    {
      header: 'People',
      numeric: true,
      cell: (d) => <span className="tabular-nums">{d.headcount || '—'}</span>,
    },
    {
      header: 'Flags',
      cell: (d) => (
        <span className="flex flex-wrap gap-1">
          {d.openHindrances > 0 && (
            <Badge tone="amber" size="sm">
              {d.openHindrances} {d.openHindrances === 1 ? 'blocker' : 'blockers'}
            </Badge>
          )}
          {d.flaggedAlignments > 0 && (
            <Badge tone="red" size="sm">
              {d.flaggedAlignments} off norm
            </Badge>
          )}
          {d.photoCount > 0 && (
            <span className="inline-flex items-center gap-1 text-label text-slate-500">
              <Camera className="size-3.5" aria-hidden="true" />
              {d.photoCount}
            </span>
          )}
        </span>
      ),
    },
    { header: 'Status', cell: (d) => <DprStatusBadge status={d.status} /> },
  ];

  const newButton = (
    <>
      <Link to="/stage-plan" className={buttonClass({ variant: 'secondary' })}>
        <Milestone className="size-4" aria-hidden="true" />
        Stage plan
      </Link>
      {me && me.role !== 'supervisor' && (
        <Link to="/progress-update" className={buttonClass({ variant: 'secondary' })}>
          <MessageCircle className="size-4" aria-hidden="true" />
          Client update
        </Link>
      )}
      {canWrite && (
        <Link to="/dpr/new" className={buttonClass()}>
          <Plus className="size-4" aria-hidden="true" />
          New report
        </Link>
      )}
    </>
  );

  return (
    <div>
      <PageHeader title="Daily reports" description="What each site did today: people, work, material, machinery and blockers, reviewed by the manager." actions={newButton} />
      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard
          label="Reported today"
          icon={ClipboardCheck}
          tone={s && s.missingToday > 0 ? 'amber' : 'green'}
          loading={summary.isPending}
          value={s ? `${s.submittedToday} of ${s.activeProjects}` : '—'}
          sub={s ? (s.missingToday ? `${s.missingToday} ${s.missingToday === 1 ? 'site' : 'sites'} not yet` : 'Every site has reported') : undefined}
        />
        <StatCard label="Awaiting review" icon={Clock3} tone="blue" loading={summary.isPending} value={s?.awaitingReview ?? '—'} sub="Submitted, not reviewed" />
        <StatCard
          label="Open blockers"
          icon={TriangleAlert}
          tone="amber"
          loading={summary.isPending}
          value={s?.openBlockers ?? '—'}
          sub={s ? s.hoursLostOpen ? `${s.hoursLostOpen.toLocaleString('en-IN')} hours lost so far` : 'Nothing holding work up' : undefined}
        />
        <StatCard label="Off the norm, 7 days" icon={Scale} tone="red" loading={summary.isPending} value={s?.variances7Days ?? '—'} sub="Contractor material use" />
      </div>
      {s && s.projects.length > 0 && <TodayStrip kpis={s} canWrite={canWrite} />}

      {s && (s.blockers.length > 0 || s.variances.length > 0) && (
        <div className="mb-5 grid gap-5 lg:grid-cols-2 lg:items-start">
          {s.blockers.length > 0 && (
            <Card title="Open blockers" description="Oldest first. Resolve them from the report." bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {s.blockers.slice(0, 6).map((b) => (
                  <li key={b.id}>
                    <Link to="/dpr/$id" params={{ id: b.dprId }} className="flex items-start gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                      <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-900">{HINDRANCE_LABEL[b.category]}</span>
                        <span className="line-clamp-2 block text-label text-slate-600">{b.description}</span>
                        <span className="block text-label text-slate-500 tabular-nums">
                          {b.projectCode} · since {formatDate(b.reportDate)}
                          {hoursText(b.hoursLost) ? ` · ${hoursText(b.hoursLost)}` : ''}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {s.variances.length > 0 && (
            <Card title="Material off the norm" description={`Since ${formatDate(s.since)}: issued against what the reported work should use.`} bodyClassName="p-0">
              <ul className="divide-y divide-slate-100">
                {s.variances.slice(0, 6).map((v, i) => (
                  <li key={`${v.dprId}-${i}`}>
                    <Link to="/dpr/$id" params={{ id: v.dprId }} className="block px-4 py-3 transition-colors hover:bg-slate-50 md:px-5">
                      <span className="flex items-start justify-between gap-3">
                        <span className="min-w-0 text-sm font-medium text-slate-900">
                          {v.contractorName ?? 'Direct work'} · {v.itemName}
                        </span>
                        <span className={cn('shrink-0 text-sm font-semibold tabular-nums', v.flag === 'over' ? 'text-red-700' : 'text-amber-800')}>{varianceText(v.varianceBps)}</span>
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-label text-slate-500 tabular-nums">
                        <AlignmentBadge flag={v.flag} />
                        {v.projectCode} · {formatDate(v.reportDate)} · issued {fmtQty(v.actualQty)} vs {fmtQty(v.expectedQty)} {v.uom} by norm
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Tabs
        label="Status"
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[
          {
            id: '' as Tab,
            label: 'All',
            count: !list.error && list.data ? filtered.length : undefined,
          },
          { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
          {
            id: 'submitted' as Tab,
            label: 'Awaiting review',
            count: count('submitted'),
          },
          { id: 'posted' as Tab, label: 'Reviewed', count: count('posted') },
        ]}
      />
      <ErrorBanner error={list.error ?? summary.error} />
      <DataTable
        label="Daily reports"
        columns={columns}
        rows={rows}
        rowKey={(d) => d.id}
        loading={list.isPending}
        onRowClick={(d) => void navigate({ to: '/dpr/$id', params: { id: d.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search site or work" label="Search reports" />
            <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-52 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All sites</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          list.error ? { icon: NotebookPen, title: 'Report list unavailable' } : q || tab || projectId
            ? {
                icon: NotebookPen,
                title: 'No reports match',
                description: 'Try another tab, site or search.',
              }
            : {
                icon: NotebookPen,
                title: 'No daily reports yet',
                description: 'The site supervisor writes one at the end of each day.',
                action: newButton,
              }
        }
        mobileCard={(d) => (
          <div className="space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[15px] font-medium text-slate-900">
                  {d.projectCode} · {formatDate(d.reportDate)}
                </p>
                <p className="line-clamp-2 text-label text-slate-500">{d.activities ?? 'Nothing reported'}</p>
              </div>
              <DprStatusBadge status={d.status} size="sm" />
            </div>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-slate-500">
              <WeatherChip weather={d.weather} />
              <span className="inline-flex items-center gap-1">
                <Users className="size-3.5" aria-hidden="true" /> {d.headcount}
              </span>
              {d.openHindrances > 0 && <span className="font-medium text-amber-800">{d.openHindrances} blocker</span>}
              {d.flaggedAlignments > 0 && <span className="font-medium text-red-700">{d.flaggedAlignments} off norm</span>}
            </p>
          </div>
        )}
      />
    </div>
  );
}

/** Each active site's report for today: a tile to open it, or to start it. */
function TodayStrip({ kpis, canWrite }: { kpis: DprKpis; canWrite: boolean }) {
  return (
    <section aria-labelledby="dpr-today-h" className="mb-5">
      <h2 id="dpr-today-h" className="mb-2 px-1 text-sm font-semibold text-slate-900">
        Today, {formatDate(kpis.asOf)}
      </h2>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.projects.map((p) => {
          const body = (
            <>
              <span className="min-w-0">
                <span className="block truncate font-semibold text-slate-900">{p.code}</span>
                <span className="block truncate text-label text-slate-500">{p.name}</span>
              </span>
              {p.today ? (
                <DprStatusBadge status={p.today.status} size="sm" />
              ) : (
                <Badge tone="amber" size="sm" dot>
                  Not started
                </Badge>
              )}
            </>
          );
          const cls = 'flex min-h-14 items-center justify-between gap-3 rounded-xl bg-white px-4 py-3 shadow-xs ring-1 ring-slate-200 transition-colors hover:ring-slate-300';
          return (
            <li key={p.projectId}>
              {p.today ? (
                <Link to="/dpr/$id" params={{ id: p.today.id }} className={cls}>
                  {body}
                </Link>
              ) : canWrite ? (
                <Link to="/dpr/new" search={{ projectId: p.projectId }} className={cn(cls, 'ring-dashed')}>
                  {body}
                </Link>
              ) : (
                <div className={cls}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** /dpr/new, optionally ?projectId= from the day strip. */
export function NewDprPage({ projectId }: { projectId?: string }) {
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={<BackLink to={DPR_PATH}>Daily reports</BackLink>}
        title="Daily report"
        description="Fill it in at the end of the day. Attendance, deliveries and issues are read from the site's records."
      />
      <DprForm projectId={projectId} onSaved={(d) => void navigate({ to: '/dpr/$id', params: { id: d.id } })} onCancel={() => void navigate({ to: DPR_PATH })} />
    </div>
  );
}
