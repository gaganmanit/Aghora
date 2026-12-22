import { can } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type SessionUser } from '../api';
import { ME_KEY, useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, buttonClass, Button, Card, cn, Field, formatDate, formatDateShort, Input, PageHeader, Skeleton, useIsMobile, type BadgeTone } from '../components/ui';
import { LABOUR_PATH } from '../routes/labour/types';
import type { DprWorkRow } from '../routes/site/types';
import { scheduleIstRollover } from './rollover';

interface SiteRow {
  projectId: string;
  code: string;
  name: string;
  report: { id: string; status: string; docNo: string | null } | null;
  reported: boolean;
  direct: { present: number; halfDay: number; absent: number; outsideGeofence: number } | null;
  contractors: { headcount: number; firms: number; lines: { contractorId: string | null; contractorName: string; trade: string; headcount: number }[] } | null;
  openBlockers: number;
  materialChecks: number;
  days: { date: string; reported: boolean }[];
  lastReport: { id: string; date: string } | null;
}
/** GET /api/dashboard/site-day: one consistent read of every site the user may see. No money. */
export interface SiteDayRead {
  date: string;
  isToday: boolean;
  activeProjects: number;
  reported: number;
  peopleRecorded: number;
  openBlockers: number;
  hoursLostOpen: number;
  /** null for a supervisor, who gets no review list. */
  awaitingReview: number | null;
  sites: SiteRow[];
  blockers: { id: string; dprId: string; projectId: string; projectCode: string; reportDate: string; category: string; description: string; hoursLost: string | null }[];
  materialChecks: {
    dprId: string; projectId: string; projectCode: string; reportDate: string; contractorId: string | null; contractorName: string | null;
    itemName: string; uom: string; normNames: string | null; expectedQty: string; actualQty: string; varianceBps: number | null; flag: string;
  }[];
  review: { id: string; docNo: string | null; projectId: string; projectCode: string; reportDate: string }[] | null;
}

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const hours = (h: string | number | null) => `${Number(h ?? 0).toLocaleString('en-IN')} h`;
const CATEGORY: Record<string, string> = {
  material: 'Material', labour: 'Labour', weather: 'Weather', drawing: 'Drawing', client: 'Client', equipment: 'Equipment', payment: 'Payment', other: 'Other',
};

function reportState(site: SiteRow, isToday: boolean): [string, BadgeTone] {
  if (!site.report) return [isToday ? 'Not reported' : 'No report', 'slate'];
  switch (site.report.status) {
    case 'draft': return ['Draft', 'amber'];
    case 'submitted': return ['Submitted', 'blue'];
    case 'posted': return ['Reviewed', 'green'];
    default: return [site.report.status, 'slate'];
  }
}

function checkText(c: SiteDayRead['materialChecks'][number]) {
  if (c.flag === 'no_issue') return 'nothing issued';
  const pct = Math.round(Math.abs(c.varianceBps ?? 0) / 100);
  return `${pct}% ${c.flag === 'over' ? 'over' : 'under'}`;
}

export function SiteDay() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  if (!me.data.active) return <p role="alert">This account no longer has access to site reports.</p>;
  return <SiteDayView me={me.data} key={JSON.stringify([me.data.id, me.data.role, [...me.data.projectIds].sort()])} />;
}

function SiteDayView({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const date = useSearchParam('date');
  const queryKey = ['dashboard', 'site-day', me.id, date ?? 'today'];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<SiteDayRead>(`/api/dashboard/site-day${date ? `?date=${encodeURIComponent(date)}` : ''}`, { signal }),
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  // Today's view moves to the new day at Indian midnight; a chosen date stays put.
  useEffect(() => (date ? undefined : scheduleIstRollover(() => void qc.invalidateQueries({ queryKey: ['dashboard', 'site-day'] }))), [qc, date]);
  const pick = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return;
    void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, date: value === todayIst() ? undefined : value })) as never });
  };
  const refresh = () => void query.refetch();
  const data = query.data;
  const updated = data && new Date(query.dataUpdatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });

  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        title="Site day"
        description={data ? `${formatDate(data.date)} (IST) · Updated ${updated} IST` : 'Did each site report, who was there, and what stopped work'}
        actions={
          <div className="flex items-end gap-2">
            <Field label="Date" compact>
              <Input type="date" value={date ?? data?.date ?? todayIst()} max={todayIst()} onChange={(e) => pick(e.target.value)} />
            </Field>
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={refresh} loading={query.isFetching}>Refresh</Button>
          </div>
        }
      />
      {query.error || query.isPaused ? (
        <Card title="Site day could not load" bodyClassName="space-y-3">
          {query.error ? <ErrorBanner error={query.error} /> : <p>Reconnect to see the site day.</p>}
          <Button onClick={refresh} loading={query.isFetching}>Retry site day</Button>
        </Card>
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.activeProjects === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">
            {me.role === 'supervisor' && me.projectIds.length === 0 ? 'Ask the office to assign you to a project.' : 'No active sites.'}
          </p>
        </Card>
      ) : (
        <SiteDayBody data={data} me={me} />
      )}
    </div>
  );
}

function Counter({ label, value, sub, to }: { label: string; value: ReactNode; sub?: string; to?: { hash: string; aria: string } }) {
  const inner = (
    <>
      <span className="block text-xs font-medium text-slate-600 sm:text-sm">{label}</span>
      <span className="mt-1 block text-2xl font-semibold text-slate-900 tabular-nums">{value}</span>
      {sub && <span className="block text-xs text-slate-500">{sub}</span>}
    </>
  );
  const cls = 'block h-full rounded-xl border border-slate-200 bg-white px-3 py-3 shadow-card';
  return (
    <li>
      {to ? (
        <Link to="/" hash={to.hash} search={(old: Record<string, unknown>) => old} aria-label={to.aria} className={cn(cls, 'hover:border-blue-400')}>
          {inner}
        </Link>
      ) : (
        <div className={cls}>{inner}</div>
      )}
    </li>
  );
}

/** The API sends at most 50 blockers and 50 reports to review, oldest first: say so when a list is cut (re-review N-5). */
const capNote = (shown: number, total: number) => `Showing first ${shown} of ${total}, oldest first`;

function SiteDayBody({ data, me }: { data: SiteDayRead; me: SessionUser }) {
  const mobile = useIsMobile();
  const shownBlockers = data.blockers.length;
  return (
    <>
      <ul aria-label="Site day figures" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Counter label="Sites reported" value={`${data.reported} of ${data.activeProjects}`} />
        <Counter label="People recorded" value={data.peopleRecorded} sub="Direct labour marked, plus contractors on submitted reports" />
        <Counter label="Open blockers" value={data.openBlockers} sub={`${hours(data.hoursLostOpen)} lost`} />
        {data.awaitingReview !== null && (
          <Counter label="Awaiting review" value={data.awaitingReview} to={{ hash: 'review', aria: `Awaiting review ${data.awaitingReview}` }} />
        )}
      </ul>

      <Card flush title="Sites" description="Not reported first, then the most blockers">
        <ul className="divide-y divide-slate-100">
          {data.sites.map((site) => (
            <li key={site.projectId}>
              <SiteCard site={site} date={data.date} isToday={data.isToday} me={me} />
            </li>
          ))}
        </ul>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title={`Open blockers (${data.openBlockers})`} open={!mobile} empty={shownBlockers === 0 ? 'No open blockers.' : null}
          note={shownBlockers < data.openBlockers ? capNote(shownBlockers, data.openBlockers) : undefined}>
          {data.blockers.map((b) => (
            <li key={b.id}>
              <Link to="/dpr/$id" params={{ id: b.dprId }} className="flex flex-wrap gap-x-2 px-4 py-2.5 text-sm hover:bg-slate-50">
                <span className="text-slate-500">{formatDateShort(b.reportDate)}</span>
                <span className="font-medium">{b.projectCode}</span>
                <span className="text-slate-600">{CATEGORY[b.category] ?? b.category}</span>
                <span className="min-w-0 flex-1 text-blue-700">{b.description}</span>
                {b.hoursLost && <span className="text-slate-600 tabular-nums">{hours(b.hoursLost)}</span>}
              </Link>
            </li>
          ))}
        </Section>
        <Section title={`Material checks (${data.materialChecks.length})`} open={!mobile} empty={data.materialChecks.length === 0 ? 'No checks recorded.' : null}
          note="Material used against the norm on submitted reports, last 7 days">
          {data.materialChecks.map((c, i) => (
            <li key={`${c.dprId}-${i}`}>
              <Link to="/dpr/$id" params={{ id: c.dprId }} className="flex flex-wrap gap-x-2 px-4 py-2.5 text-sm hover:bg-slate-50">
                <span className="text-slate-500">{formatDateShort(c.reportDate)}</span>
                <span className="font-medium">{c.projectCode}</span>
                <span className="text-blue-700">{c.itemName}</span>
                <span className="min-w-0 flex-1 text-slate-600">{c.contractorName ?? 'No contractor'}</span>
                <span className={cn('tabular-nums', c.flag === 'over' ? 'font-medium text-red-700' : 'text-amber-800')}>{checkText(c)}</span>
              </Link>
            </li>
          ))}
        </Section>
      </div>

      {data.review && (
        <Section id="review" title={`Awaiting review (${data.awaitingReview ?? data.review.length})`} open={!mobile} empty={data.review.length === 0 ? 'No reports waiting.' : null}
          note={data.awaitingReview !== null && data.review.length > 0 && data.review.length < data.awaitingReview ? capNote(data.review.length, data.awaitingReview) : undefined}>
          {data.review.map((r) => (
            <li key={r.id}>
              <Link to="/dpr/$id" params={{ id: r.id }} className="flex flex-wrap gap-x-3 px-4 py-2.5 text-sm hover:bg-slate-50">
                <span className="font-medium">{r.projectCode}</span>
                <span className="text-slate-500">{formatDate(r.reportDate)}</span>
                <span className="min-w-0 flex-1 text-blue-700">{r.docNo}</span>
                <span className="text-blue-700">Open</span>
              </Link>
            </li>
          ))}
        </Section>
      )}
    </>
  );
}

function Section({ id, title, open, empty, note, children }: { id?: string; title: string; open: boolean; empty: string | null; note?: string; children: ReactNode }) {
  return (
    <section id={id} aria-label={title} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
      <details open={open} className="group">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900 md:px-5">{title}</summary>
        {note && <p className="px-4 pb-2 text-xs text-slate-500 md:px-5">{note}</p>}
        {empty ? <p className="px-4 pb-4 text-sm text-slate-600 md:px-5">{empty}</p> : <ul className="divide-y divide-slate-100 border-t border-slate-100">{children}</ul>}
      </details>
    </section>
  );
}

function SiteCard({ site, date, isToday, me }: { site: SiteRow; date: string; isToday: boolean; me: SessionUser }) {
  const [state, tone] = reportState(site, isToday);
  const [expanded, setExpanded] = useState(false);
  const reportedDays = site.days.filter((d) => d.reported).length;
  const contractors = site.contractors
    ? `Contractors ${site.contractors.headcount} (${plural(site.contractors.firms, 'firm')})`
    : site.report?.status === 'draft'
      ? 'Contractors: draft only'
      : site.reported
        ? 'Contractors: none recorded'
        : 'Contractors: no report yet';
  const link = 'inline-flex min-h-11 items-center md:min-h-0';
  return (
    <article aria-label={`${site.code} ${site.name}`} className="space-y-2 px-4 py-3 md:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-slate-900">
          {site.code} <span className="font-normal text-slate-600">{site.name}</span>
        </h3>
        <Badge tone={tone}>{state}</Badge>
      </div>
      <div className="grid gap-1 text-sm text-slate-700 md:grid-cols-3">
        <p>
          {site.direct
            ? `Direct ${site.direct.present} present, ${site.direct.halfDay} half day, ${site.direct.absent} absent`
            : 'Direct labour not marked'}
          {site.direct && site.direct.outsideGeofence > 0 && (
            <span className="block text-amber-800">{site.direct.outsideGeofence} marked outside the site boundary</span>
          )}
        </p>
        <p>{contractors}</p>
        <p>
          {plural(site.openBlockers, 'blocker')} · {plural(site.materialChecks, 'material check')}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="flex items-center gap-2 text-slate-600">
          <span className="flex gap-0.5" aria-hidden="true">
            {site.days.map((d) => (
              <span key={d.date} title={`${formatDateShort(d.date)}: ${d.reported ? 'reported' : 'no report'}`}
                className={cn('size-3 rounded-sm', d.reported ? 'bg-emerald-500' : 'border border-slate-300 bg-white')} />
            ))}
          </span>
          {reportedDays} of 7 days
        </span>
        {site.lastReport && (
          <Link to="/dpr/$id" params={{ id: site.lastReport.id }} className={cn(link, 'text-blue-700 hover:underline')}>
            Last report {formatDateShort(site.lastReport.date)}
          </Link>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {site.report ? (
          <Link to="/dpr/$id" params={{ id: site.report.id }} aria-label={`${site.report.status === 'draft' ? 'Open draft' : 'Open report'} for ${site.code}`}
            className={buttonClass({ size: 'sm', variant: 'secondary' })}>
            {site.report.status === 'draft' ? 'Open draft' : 'Open report'}
          </Link>
        ) : (
          isToday && can(me.role, 'dpr.create') && (
            <Link to="/dpr/new" search={{ projectId: site.projectId }} aria-label={`Start report for ${site.code}`} className={buttonClass({ size: 'sm' })}>
              Start report
            </Link>
          )
        )}
        {can(me.role, 'attendance.mark') && (
          <Link to={LABOUR_PATH} search={{ projectId: site.projectId, date } as never} aria-label={`Attendance for ${site.code}`} className={buttonClass({ size: 'sm', variant: 'secondary' })}>
            Attendance
          </Link>
        )}
      </div>
      <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary className="cursor-pointer text-sm font-medium text-blue-700">Details</summary>
        <div className="mt-2 space-y-2 text-sm text-slate-700">
          {site.contractors ? (
            <ul aria-label={`Contractor headcount at ${site.code}`}>
              {site.contractors.lines.map((l) => (
                <li key={`${l.contractorId}-${l.trade}`}>{l.contractorName}, {l.trade}: {l.headcount}</li>
              ))}
            </ul>
          ) : (
            <p>No contractor headcount for this day.</p>
          )}
          {site.direct && site.direct.outsideGeofence > 0 && <p>Check the attendance marked outside the site boundary on the attendance page.</p>}
          {expanded && site.report && <Activities dprId={site.report.id} />}
        </div>
      </details>
    </article>
  );
}

function Activities({ dprId }: { dprId: string }) {
  const q = useQuery({ queryKey: ['dpr', dprId], queryFn: ({ signal }) => api<{ work: DprWorkRow[] }>(`/api/dpr/${dprId}`, { signal }) });
  if (q.error) return <ErrorBanner error={q.error} />;
  if (!q.data) return <Skeleton className="h-6 w-48" />;
  if (q.data.work.length === 0) return <p>No work recorded on this report.</p>;
  return (
    <ul aria-label="Work done">
      {q.data.work.map((w) => (
        <li key={w.lineNo}>
          {w.activity}
          {w.location ? `, ${w.location}` : ''}
          {w.pctComplete !== null && w.pctComplete !== undefined ? `: ${w.pctComplete}% done` : ''}
        </li>
      ))}
    </ul>
  );
}
