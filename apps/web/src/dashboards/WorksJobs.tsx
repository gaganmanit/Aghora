import { JOB_STATUS_LABEL, JOB_STATUSES, TRADE_LABEL, TRADES, type JobStatus, type Trade } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { RefreshCw, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type SessionUser } from '../api';
import { ME_KEY, useMe } from '../auth';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, buttonClass, Card, Field, formatDate, formatRupees, Input, PageHeader, Select, Skeleton, useIsMobile } from '../components/ui';
import { scheduleIstRollover } from './rollover';

/** Pass 12, 4.9: the read behind design 12 (`GET /api/dashboard/works-jobs`). */
export interface Cell {
  state: 'ok' | 'not_yet' | 'cannot';
  paise: number | null;
  text: string | null;
  pct?: number | null;
  note?: string | null;
}
export interface WorksBoardJob {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  clientName: string;
  trades: Trade[];
  tradesText: string;
  supervisors: Array<{ id: string; name: string }>;
  status: JobStatus;
  statusLabel: string;
  daysRunning: number | null;
  quoted: Cell;
  measured: Cell;
  billed: Cell;
  received: Cell;
  toCollect: Cell;
  toBill: Cell;
  labourDue: Cell;
  cost: Cell;
  margin?: Cell & { kind: 'estimate' | 'actual' };
  next: { id: string; label: string; link: string };
  link: string;
}
interface Counter {
  paise: number;
  jobs: number;
  leftOut: number;
  leftOutText: string | null;
}
export interface WorksBoardOffice {
  view: 'office';
  date: string;
  title: string;
  jobs: WorksBoardJob[];
  counters: { running: { count: number }; toBill: Counter; toCollect: Counter; toPayLabour: Counter };
  waitingQuotations: number;
  waitingText: string | null;
  limits: string[];
  empty: { text: string; link: string | null } | null;
}
export interface WorksBoardSupervisor {
  view: 'supervisor';
  date: string;
  title: string;
  jobs: Array<{
    bookingId: string;
    bookingNo: string;
    projectId: string;
    projectCode: string;
    clientName: string;
    trades: Trade[];
    tradesText: string;
    statusLabel: string;
    lines: Array<{ lineNo: number; text: string; over: boolean }>;
    buttons: Array<{ label: string; link: string }>;
    link: string;
  }>;
  empty: { text: string; ask: string } | null;
}
export type WorksBoard = WorksBoardOffice | WorksBoardSupervisor;

const KEY = ['dashboard', 'works-jobs'] as const;
interface Filters {
  status?: JobStatus | 'all';
  trade?: Trade;
  supervisorId?: string;
  q?: string;
}

/** A link from the API: a path with an optional search, opened inside the app. */
function AppLink({ to, className, children, label }: { to: string; className?: string; children: ReactNode; label?: string }) {
  const [path, query] = to.split('?');
  const search = Object.fromEntries(new URLSearchParams(query ?? ''));
  return (
    <Link to={(path ?? '/') as never} search={search as never} className={className} aria-label={label}>
      {children}
    </Link>
  );
}

const pctText = (c: Cell) => (c.pct === null || c.pct === undefined ? '' : `${c.pct}%`);

/** One figure: the amount, Not yet, or Cannot check with Retry when the read failed. */
function Figure({ c, name, onRetry }: { c: Cell; name: string; onRetry: () => void }) {
  if (c.state === 'not_yet') return <span className="text-slate-500">{c.text ?? 'Not yet'}</span>;
  if (c.state === 'cannot') {
    const failed = (c.text ?? '').endsWith('Retry.');
    return (
      <span className="inline-flex flex-col items-end gap-0.5" title={c.text ?? undefined}>
        <span className="text-label font-medium text-red-700">Cannot check</span>
        {failed ? (
          <Button size="sm" variant="ghost" onClick={onRetry} aria-label={`Retry ${name}`}>
            Retry
          </Button>
        ) : (
          c.text && <span className="text-micro text-slate-500">{c.text.replace(/^Cannot check: /, '')}</span>
        )}
      </span>
    );
  }
  return <span className="tabular-nums">{formatRupees(c.paise ?? 0)}</span>;
}

function marginText(m: NonNullable<WorksBoardJob['margin']>) {
  if (m.state !== 'ok') return 'Cannot check';
  return `${pctText(m)}${m.kind === 'estimate' ? ' est.' : ''}`;
}

function CounterRow({ label, value, sub, note }: { label: string; value: string; sub?: string; note?: string | null }) {
  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-slate-200 bg-white px-3 py-2">
      <span className="text-label text-slate-500">{label}</span>
      <span className="text-base font-semibold tabular-nums text-slate-900">{value}</span>
      {sub && <span className="text-micro text-slate-500">{sub}</span>}
      {note && <span className="text-micro text-amber-800">{note}</span>}
    </li>
  );
}

const jobsText = (n: number) => `${n} ${n === 1 ? 'job' : 'jobs'}`;

function Counters({ b }: { b: WorksBoardOffice }) {
  const c = b.counters;
  return (
    <ul aria-label="Counters" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <CounterRow label="Running" value={String(c.running.count)} sub={`${c.running.count} running`} />
      <CounterRow label="To bill" value={formatRupees(c.toBill.paise)} sub={jobsText(c.toBill.jobs)} note={c.toBill.leftOutText} />
      <CounterRow label="To collect" value={formatRupees(c.toCollect.paise)} sub={jobsText(c.toCollect.jobs)} note={c.toCollect.leftOutText} />
      <CounterRow label="To pay labour" value={formatRupees(c.toPayLabour.paise)} sub={jobsText(c.toPayLabour.jobs)} note={c.toPayLabour.leftOutText} />
    </ul>
  );
}

const jobTitle = (j: { clientName: string; tradesText: string }) => `${j.clientName}: ${j.tradesText}`;
const daysText = (n: number | null) => (n === null ? 'not started' : `${n} ${n === 1 ? 'day' : 'days'}`);

function JobCard({ j, onRetry }: { j: WorksBoardJob; onRetry: () => void }) {
  const measured = j.measured.state === 'ok' ? `Measured ${pctText(j.measured)}` : j.measured.state === 'not_yet' ? 'Not measured yet' : 'Measured: Cannot check';
  const billed = j.billed.state === 'ok' ? `Billed ${pctText(j.billed) || formatRupees(j.billed.paise ?? 0)}` : 'Billed: Cannot check';
  const collect = j.toCollect.state === 'ok' ? `To collect ${formatRupees(j.toCollect.paise ?? 0)}` : 'To collect: Cannot check';
  return (
    <li aria-label={jobTitle(j)} className="min-w-0 space-y-1 py-3">
      <AppLink to={j.link} className="block text-sm font-semibold text-slate-900 hover:text-blue-700 hover:underline">
        {jobTitle(j)}
      </AppLink>
      <p className="text-micro text-slate-500">
        {j.bookingNo} · {j.statusLabel} · {daysText(j.daysRunning)}
      </p>
      <p className="text-sm text-slate-700">
        {measured} · {billed}
      </p>
      {j.measured.note && <p className="text-label text-amber-800">{j.measured.note}</p>}
      <p className="text-sm text-slate-700">{j.margin ? `${collect} · Margin ${marginText(j.margin)}` : collect}</p>
      {j.labourDue.state === 'cannot' && (
        <p className="flex items-center gap-2 text-label text-red-700">
          Labour due: Cannot check
          <Button size="sm" variant="ghost" onClick={onRetry} aria-label="Retry Labour due">
            Retry
          </Button>
        </p>
      )}
      <AppLink to={j.next.link} className="flex items-center justify-between rounded-md bg-slate-50 px-2 py-1.5 text-sm font-medium text-blue-700" label={`Next: ${j.next.label}`}>
        <span>
          <span className="mr-2 text-micro font-semibold tracking-wide text-slate-500">NEXT</span>
          {j.next.label}
        </span>
        <span aria-hidden="true">›</span>
      </AppLink>
    </li>
  );
}

function JobTable({ jobs, onRetry }: { jobs: WorksBoardJob[]; onRetry: () => void }) {
  const withMargin = jobs.some((j) => j.margin);
  const num = 'whitespace-nowrap px-2 py-2 text-right align-top';
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-slate-200 text-left text-label text-slate-500">
          <th className="min-w-[14rem] px-2 py-2 font-medium">Job / client</th>
          <th className={`${num} font-medium`}>Quoted</th>
          <th className={`${num} font-medium`}>Measured</th>
          <th className={`${num} font-medium`}>Billed</th>
          <th className={`${num} font-medium`}>Received</th>
          <th className={`${num} font-medium`}>To collect</th>
          <th className={`${num} font-medium`}>Labour due</th>
          {withMargin && <th className={`${num} font-medium`}>Margin</th>}
          <th className="whitespace-nowrap px-2 py-2 font-medium">Next</th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((j) => (
          <tr key={j.bookingId} aria-label={jobTitle(j)} className="border-b border-slate-100">
            <td className="px-2 py-2 align-top">
              <AppLink to={j.link} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
                {jobTitle(j)}
              </AppLink>
              <span className="block text-micro text-slate-500">
                {j.bookingNo} · {j.statusLabel} · {daysText(j.daysRunning)}
              </span>
            </td>
            <td className={num}>
              <Figure c={j.quoted} name="Quoted" onRetry={onRetry} />
            </td>
            <td className={num}>
              <Figure c={j.measured} name="Measured" onRetry={onRetry} />
              {j.measured.state === 'ok' && <span className="block text-micro text-slate-500">{pctText(j.measured)}</span>}
              {j.measured.note && <span className="block text-micro text-amber-800">{j.measured.note}</span>}
            </td>
            <td className={num}>
              <Figure c={j.billed} name="Billed" onRetry={onRetry} />
              {j.billed.state === 'ok' && pctText(j.billed) && <span className="block text-micro text-slate-500">{pctText(j.billed)}</span>}
            </td>
            <td className={num}>
              <Figure c={j.received} name="Received" onRetry={onRetry} />
            </td>
            <td className={num}>
              <Figure c={j.toCollect} name="To collect" onRetry={onRetry} />
            </td>
            <td className={num}>
              <Figure c={j.labourDue} name="Labour due" onRetry={onRetry} />
            </td>
            {withMargin && (
              <td className={num}>
                {j.margin ? (
                  j.margin.state === 'ok' ? (
                    <>
                      <span className="tabular-nums">{pctText(j.margin)}</span>
                      <span className="block text-micro text-slate-500">{j.margin.text}</span>
                    </>
                  ) : (
                    <Figure c={j.margin} name="Margin" onRetry={onRetry} />
                  )
                ) : null}
              </td>
            )}
            <td className="whitespace-nowrap px-2 py-2 align-top">
              <AppLink to={j.next.link} className="font-medium text-blue-700 hover:underline" label={`Next: ${j.next.label}`}>
                {j.next.label}
              </AppLink>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Pass 12, 4.9: design 12 "Works jobs" (docs/research/dashboards/pass-12.md). For each small job:
 * quoted, measured, billed, received, what labour is owed, the margin (owner and manager) and the
 * next thing to do. A supervisor sees his jobs as quantities, with no money.
 */
export function WorksJobs() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  return <BoardView me={me.data} key={`${me.data.id}:${me.data.role}`} />;
}

function BoardView({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const supervisor = me.role === 'supervisor';
  const [filters, setFilters] = useState<Filters>({});
  const [search, setSearch] = useState('');
  const query = useQuery({
    queryKey: [...KEY, me.id, filters],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as Array<[string, string]>).toString();
      return api<WorksBoard>(`/api/dashboard/works-jobs${params ? `?${params}` : ''}`, { signal });
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  // The date at the top is the India date of the read: roll it at IST midnight.
  useEffect(() => scheduleIstRollover(() => void qc.invalidateQueries({ queryKey: KEY })), [qc]);
  // A failed or denied read clears the figures.
  const data = query.error ? undefined : query.data;
  const retry = () => void query.refetch();
  const set = (patch: Filters) => setFilters((f) => Object.fromEntries(Object.entries({ ...f, ...patch }).filter(([, v]) => v)) as Filters);

  const title = supervisor ? 'My jobs' : 'Works jobs';
  const office = data?.view === 'office' ? data : null;
  const mine = data?.view === 'supervisor' ? data : null;
  const supervisors = office ? [...new Map(office.jobs.flatMap((j) => j.supervisors).map((s) => [s.id, s])).values()] : [];

  const chips: Array<{ key: keyof Filters; label: string }> = [];
  if (filters.status) chips.push({ key: 'status', label: filters.status === 'all' ? 'Every status' : JOB_STATUS_LABEL[filters.status] });
  if (filters.trade) chips.push({ key: 'trade', label: TRADE_LABEL[filters.trade] });
  if (filters.supervisorId) chips.push({ key: 'supervisorId', label: supervisors.find((s) => s.id === filters.supervisorId)?.name ?? 'Supervisor' });
  if (filters.q) chips.push({ key: 'q', label: `“${filters.q}”` });

  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        title={title}
        description={data ? `${formatDate(data.date)} · ${supervisor ? 'your sites, by quantity' : 'quoted, measured, billed, received and what is next'}` : 'Each small job: measured, billed, paid and what is next'}
        actions={
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={retry} loading={query.isFetching}>
            Refresh
          </Button>
        }
      />
      {!supervisor && !denied && (
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Status" compact>
            <Select value={filters.status ?? ''} onChange={(e) => set({ status: (e.target.value || undefined) as Filters['status'] })}>
              <option value="">Not closed</option>
              {JOB_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {JOB_STATUS_LABEL[s]}
                </option>
              ))}
              <option value="all">Every status</option>
            </Select>
          </Field>
          <Field label="Trade" compact>
            <Select value={filters.trade ?? ''} onChange={(e) => set({ trade: (e.target.value || undefined) as Trade | undefined })}>
              <option value="">Any trade</option>
              {TRADES.map((t) => (
                <option key={t} value={t}>
                  {TRADE_LABEL[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Supervisor" compact>
            <Select value={filters.supervisorId ?? ''} onChange={(e) => set({ supervisorId: e.target.value || undefined })}>
              <option value="">Any supervisor</option>
              {supervisors.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </Field>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              set({ q: search.trim() || undefined });
            }}
          >
            <Field label="Search job or client" compact>
              <Input value={search} onChange={(e) => setSearch(e.target.value)} maxLength={100} />
            </Field>
            <Button size="sm" variant="secondary" type="submit">
              Search
            </Button>
          </form>
        </div>
      )}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-label text-slate-500">Filters:</span>
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              aria-label={`Remove filter ${c.label}`}
              className="inline-flex min-h-9 items-center gap-1 rounded-full border border-slate-300 bg-white px-3 text-sm text-slate-700 hover:bg-slate-50"
              onClick={() => {
                if (c.key === 'q') setSearch('');
                set({ [c.key]: undefined } as Filters);
              }}
            >
              {c.label}
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}
      {denied ? (
        <Card>
          <p className="text-sm text-slate-700">This dashboard could not be opened with your access.</p>
          <Link to="/account" className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
            Choose another dashboard
          </Link>
        </Card>
      ) : query.error ? (
        <Card title="Works jobs could not load" bodyClassName="space-y-3">
          <ErrorBanner error={query.error} />
          <Button onClick={retry} loading={query.isFetching}>
            Retry
          </Button>
        </Card>
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : mine ? (
        mine.empty ? (
          <Card>
            <p className="text-sm text-slate-700">{mine.empty.text}</p>
            <p className="mt-1 text-sm text-slate-600">{mine.empty.ask}</p>
          </Card>
        ) : (
          <ul aria-label="My jobs" className="space-y-3">
            {mine.jobs.map((j) => (
              <li key={j.bookingId} aria-label={jobTitle(j)}>
                <Card>
                  <AppLink to={j.link} className="text-sm font-semibold text-slate-900 hover:text-blue-700 hover:underline">
                    {jobTitle(j)}
                  </AppLink>
                  <p className="text-micro text-slate-500">
                    {j.bookingNo} · {j.statusLabel}
                  </p>
                  <ul className="mt-2 space-y-1">
                    {j.lines.map((l) => (
                      <li key={l.lineNo} className="text-sm text-slate-700">
                        {l.text}
                        {l.over && (
                          <span className="ml-2">
                            <Badge tone="amber" size="sm">
                              over quoted
                            </Badge>
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {j.buttons.map((b) => (
                      <AppLink key={b.label} to={b.link} className={buttonClass({ size: 'sm', variant: b.label === 'Measure' ? 'primary' : 'secondary' })}>
                        {b.label}
                      </AppLink>
                    ))}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )
      ) : office ? (
        <>
          <Counters b={office} />
          {office.waitingText && (
            <p className="text-sm text-slate-700">
              <Link to={'/quotations' as never} className="text-blue-700 hover:underline">
                {office.waitingText}
              </Link>
            </p>
          )}
          {office.empty ? (
            <Card>
              <p className="text-sm text-slate-700">{office.empty.text}</p>
              {office.empty.link && (
                <AppLink to={office.empty.link} className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
                  Quotations
                </AppLink>
              )}
            </Card>
          ) : isMobile ? (
            <Card>
              <ul aria-label="Jobs" className="divide-y divide-slate-100">
                {office.jobs.map((j) => (
                  <JobCard key={j.bookingId} j={j} onRetry={retry} />
                ))}
              </ul>
            </Card>
          ) : (
            <Card>
              <div className="overflow-x-auto">
                <JobTable jobs={office.jobs} onRetry={retry} />
              </div>
            </Card>
          )}
          {office.limits.length > 0 && (
            <Card title="What these figures leave out">
              <ul className="list-disc space-y-1 pl-5 text-label text-slate-600">
                {office.limits.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </Card>
          )}
        </>
      ) : null}
    </div>
  );
}
