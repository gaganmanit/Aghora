import { COLLECTIONS_MATCH_NOTE, COLLECTIONS_RERA_NOTE, RERA_NOTE } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Phone, PhoneCall, RefreshCw } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, type SessionUser } from '../api';
import { ME_KEY, useMe } from '../auth';
import { compactRupees, useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, buttonClass, Card, Field, formatDate, formatRupees, PageHeader, Select, Skeleton, useIsMobile } from '../components/ui';
import { useProjects } from '../masterData';
import { LogCallSheet, promiseText, type LastCall } from '../routes/invoices/LogCallSheet';
import { RemindButton } from '../routes/sales/ClientStatement';
import { scheduleIstRollover } from './rollover';

/** Pass 9, 4.9: the read behind design 9 (`GET /api/dashboard/collections`). */
export interface CollectionDemand {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  projectCode: string;
  clientPartyId: string;
  clientName: string;
  phone: string | null;
  /** Pass 12, 4.10: 'bill' for a works booking's running or final bill. */
  kind: 'stage' | 'extra' | 'bill';
  name: string;
  invoiceId: string;
  docNo: string | null;
  dueDate: string;
  amountPaise: number;
  unpaidPaise: number;
  daysLate: number;
  /** Pass 13, 2.4: the latest call note and its promise. Absent from an older server. */
  lastCall?: LastCall | null;
}
export interface CollectionsRead {
  asOf: string;
  projectId: string | null;
  hasBookings: boolean;
  canDemand: boolean;
  totals: { overduePaise: number; overdueBuyers: number; dueIn30Paise: number; collectedThisMonthPaise: number; collectedTdsThisMonthPaise: number; readyCount: number; unpostedCount: number };
  overdue: CollectionDemand[];
  dueSoon: CollectionDemand[];
  monthDues: { duePaise: number; paidPaise: number } | null;
  collected: Array<{ month: string; paise: number; tdsPaise: number }>;
  ready: Array<{ bookingId: string; bookingNo: string; projectId: string; projectCode: string; clientPartyId: string; clientName: string; stageId: string; lineNo: number; stageName: string; amountPaise: number; gstPaise: number; siteDoneOn: string; siteMilestones: string[] | null }>;
  unposted: Array<{ bookingId: string; bookingNo: string; clientName: string; name: string; invoiceId: string; docNo: string | null; totalPaise: number; status: string }>;
  projects: Array<{
    projectId: string;
    code: string;
    name: string;
    type: string;
    units: { sold: number; booked: number; held: number; available: number };
    bookedValuePaise: number;
    demandedPaise: number;
    receivedPaise: number;
    rera: null | { configured: false } | { configured: true; accountName: string | null; requiredPaise: number; balancePaise: number; shortPaise: number; jvAgreementId: string | null };
  }>;
  aging: { d0_30: number; d31_60: number; d61_90: number; d90_plus: number; totalPaise: number; unappliedPaise: number; advancePaise: number };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthText = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const STATUS_TEXT: Record<string, string> = { draft: 'Draft', submitted: 'Waiting for checking', verified: 'Waiting for approval' };
const FIRST = 10;

/**
 * Pass 9, 4.9: design 9 "Collections" (docs/research/dashboards/pass-09.md). What buyers owe and
 * from whom, what falls due, what came in, which stages are done on site with no demand, and
 * whether each RERA account holds its 70%. For the office; owner and accountant raise demands.
 */
export function Collections() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  return <CollectionsView me={me.data} key={`${me.data.id}:${me.data.role}`} />;
}

function CollectionsView({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const projectId = useSearchParam('projectId');
  const projects = useProjects();
  const query = useQuery({
    queryKey: ['dashboard', 'collections', me.id, projectId ?? 'all'],
    queryFn: ({ signal }) => api<CollectionsRead>(`/api/dashboard/collections${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`, { signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  // "Overdue" and "this month" move on at Indian midnight.
  useEffect(() => scheduleIstRollover(() => void qc.invalidateQueries({ queryKey: ['dashboard', 'collections'] })), [qc]);
  const pick = (value: string) => void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, projectId: value || undefined })) as never });
  // A failed or denied read clears the figures.
  const data = query.error ? undefined : query.data;

  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        title="Collections"
        description={data ? `${formatDate(data.asOf)} · what buyers owe, what came in, what to demand next` : 'What buyers owe, what came in, and what can be demanded next'}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            {!denied && (
              <Field label="Project" compact>
                <Select value={projectId ?? ''} onChange={(e) => pick(e.target.value)}>
                  <option value="">All projects</option>
                  {(projects.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void query.refetch()} loading={query.isFetching}>
              Refresh
            </Button>
          </div>
        }
      />
      {denied ? (
        <Card>
          <p className="text-sm text-slate-700">This dashboard is for the office.</p>
          <Link to="/account" className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
            Choose another dashboard
          </Link>
        </Card>
      ) : query.error ? (
        <Card title="Collections could not load" bodyClassName="space-y-3">
          <ErrorBanner error={query.error} />
          <Button onClick={() => void query.refetch()} loading={query.isFetching}>
            Retry
          </Button>
        </Card>
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : !data.hasBookings && data.projects.length === 0 ? (
        <NoBookings />
      ) : (
        <CollectionsBody data={data} />
      )}
    </div>
  );
}

function NoBookings() {
  return (
    <Card>
      <p className="text-sm font-medium text-slate-800">No bookings yet</p>
      <p className="mt-1 text-sm text-slate-600">Demands and receipts show here once a unit or contract is booked.</p>
      <Link to="/units" className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
        Go to Units
      </Link>
    </Card>
  );
}

function Figure({ label, value, detail, tone }: { label: string; value: ReactNode; detail?: ReactNode; tone?: 'red' }) {
  return (
    <li className={`rounded-xl border bg-white px-3 py-3 shadow-card ${tone === 'red' ? 'border-red-200' : 'border-slate-200'}`}>
      <span className="block text-xs font-medium text-slate-600 sm:text-sm">{label}</span>
      <span className={`mt-1 block text-base font-semibold tabular-nums sm:text-lg ${tone === 'red' ? 'text-red-700' : 'text-slate-900'}`}>{value}</span>
      {detail && <span className="block text-label text-slate-500">{detail}</span>}
    </li>
  );
}

function CollectionsBody({ data }: { data: CollectionsRead }) {
  const mobile = useIsMobile();
  const t = data.totals;
  const thisMonth = monthText(data.asOf.slice(0, 7));
  return (
    <>
      {data.hasBookings && (
        <ul aria-label="Collections figures" className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Figure label="Overdue" value={formatRupees(t.overduePaise)} detail={plural(t.overdueBuyers, 'buyer')} tone={t.overduePaise > 0 ? 'red' : undefined} />
          <Figure label="Due in 30 days" value={formatRupees(t.dueIn30Paise)} />
          <Figure label={`Collected in ${thisMonth}`} value={formatRupees(t.collectedThisMonthPaise)} detail={t.collectedTdsThisMonthPaise > 0 ? `of which buyer's TDS ${formatRupees(t.collectedTdsThisMonthPaise)}` : 'Gross, refunds not netted off'} />
          <Figure label="Done, not demanded" value={String(t.readyCount)} />
        </ul>
      )}
      {!data.hasBookings && <NoBookings />}

      {data.hasBookings && (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <OverdueCard rows={data.overdue} />
          <AgingCard aging={data.aging} />
        </div>
      )}

      {data.hasBookings && (
        <div className="grid gap-5 lg:grid-cols-2">
          <ReadyCard data={data} />
          <UnpostedCard rows={data.unposted} />
        </div>
      )}

      {data.hasBookings && (
        <div className="grid gap-5 lg:grid-cols-2">
          <DueSoonCard rows={data.dueSoon} />
          <CollectedCard data={data} />
        </div>
      )}

      {data.projects.length > 0 && <ProjectsCard projects={data.projects} mobile={mobile} />}
    </>
  );
}

function DemandRow({ d, late }: { d: CollectionDemand; late: boolean }) {
  const [logging, setLogging] = useState(false);
  const promise = promiseText(d.lastCall ?? null);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56">
        <Link to={`/bookings/${d.bookingId}` as never} className="text-sm font-medium text-blue-700 hover:underline">
          {d.clientName}
        </Link>
        <p className="text-label text-slate-600">
          {d.bookingNo} · {d.name} · {late ? `${plural(d.daysLate, 'day')} late` : `due ${formatDate(d.dueDate)}`}
        </p>
        {/* Pass 13, 2.4: the last call and its promise. */}
        {d.lastCall && (
          <p className="text-label text-slate-600">
            {promise && <span className="font-medium text-slate-800">{promise}. </span>}
            Called {formatDate(d.lastCall.on)} ({d.lastCall.byName}): {d.lastCall.note}
            {d.lastCall.nextCallOn ? ` Next call ${formatDate(d.lastCall.nextCallOn)}.` : ''}
          </p>
        )}
      </div>
      <span className="text-sm font-semibold text-slate-900 tabular-nums">{formatRupees(d.unpaidPaise)}</span>
      {late && (
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          {d.phone ? (
            <>
              <RemindButton bookingId={d.bookingId} />
              <a href={`tel:${d.phone}`} className={buttonClass({ size: 'sm', variant: 'ghost' })}>
                <Phone className="size-4" aria-hidden="true" />
                Call
              </a>
            </>
          ) : (
            <span className="text-label text-amber-700">No phone number</span>
          )}
          <Button size="sm" variant="ghost" icon={PhoneCall} aria-label={`Log call with ${d.clientName} on ${d.docNo ?? d.name}`} onClick={() => setLogging(true)}>
            Log call
          </Button>
        </div>
      )}
      {logging && <LogCallSheet invoiceId={d.invoiceId} title={`${d.clientName} · ${d.docNo ?? d.name}`} unpaidPaise={d.unpaidPaise} onClose={() => setLogging(false)} />}
    </li>
  );
}

function OverdueCard({ rows }: { rows: CollectionDemand[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST);
  return (
    <Card title="Overdue demands" aria-label="Overdue demands" description="Oldest due date first. Unpaid follows receipts set against the oldest demand first." flush>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-slate-600">No demand is past its due date.</p>
      ) : (
        <>
          <ul className="divide-y divide-slate-100">
            {shown.map((d) => (
              <DemandRow key={d.invoiceId} d={d} late />
            ))}
          </ul>
          {rows.length > FIRST && (
            <div className="border-t border-slate-100 px-4 py-3">
              <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>
                {all ? `Show the first ${FIRST}` : `Show all ${rows.length}`}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function AgingCard({ aging }: { aging: CollectionsRead['aging'] }) {
  const buckets: Array<[string, number]> = [
    ['0-30 days', aging.d0_30],
    ['31-60 days', aging.d31_60],
    ['61-90 days', aging.d61_90],
    ['Over 90 days', aging.d90_plus],
  ];
  return (
    <Card title="Age since invoice date" aria-label="Age since invoice date" description="All clients, from the ledger.">
      <dl className="grid grid-cols-2 gap-2 text-sm">
        {buckets.map(([label, paise]) => (
          <div key={label} className="rounded-lg bg-slate-50 px-3 py-2">
            <dt className="text-label text-slate-500">{label}</dt>
            <dd className="font-semibold text-slate-900 tabular-nums">{formatRupees(paise)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-label text-slate-600">
        Advance held {formatRupees(aging.advancePaise)} · received, not set against a demand {formatRupees(aging.unappliedPaise)}
      </p>
      <Link to={"/receivables" as never} className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
        Open receivables
      </Link>
    </Card>
  );
}

function ReadyCard({ data }: { data: CollectionsRead }) {
  return (
    <Card title="Ready to demand" aria-label="Ready to demand" description="Stages recorded done on site with no demand." flush>
      <p className="mx-4 mt-3 rounded-lg bg-amber-50 px-3 py-2 text-label text-amber-900">{COLLECTIONS_MATCH_NOTE}</p>
      {data.ready.length === 0 ? (
        <p className="px-4 py-4 text-sm text-slate-600">No matching stage is recorded done.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.ready.map((r) => (
            <li key={r.stageId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium text-slate-900">
                  {r.bookingNo} · {r.stageName}
                </p>
                <p className="text-label text-slate-600">
                  {r.clientName} · done {formatDate(r.siteDoneOn)}
                </p>
              </div>
              <span className="text-sm font-semibold text-slate-900 tabular-nums">{formatRupees(r.amountPaise + r.gstPaise)}</span>
              <Link to={`/bookings/${r.bookingId}` as never} className={buttonClass({ size: 'sm', variant: data.canDemand ? 'secondary' : 'ghost' })}>
                {data.canDemand ? `Raise demand: ${r.stageName}` : `Open ${r.bookingNo}`}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function UnpostedCard({ rows }: { rows: CollectionsRead['unposted'] }) {
  return (
    <Card title="Demands not yet posted" aria-label="Demands not yet posted" description="Raised, waiting for checking or approval." flush>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-slate-600">Every demand raised is posted.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => (
            <li key={r.invoiceId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <Link to={`/invoices/${r.invoiceId}` as never} className="text-sm font-medium text-blue-700 hover:underline">
                  {r.bookingNo} · {r.name}
                </Link>
                <p className="text-label text-slate-600">{r.clientName}</p>
              </div>
              <span className="text-sm font-semibold text-slate-900 tabular-nums">{formatRupees(r.totalPaise)}</span>
              <Badge tone="amber" size="sm">
                {STATUS_TEXT[r.status] ?? r.status}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function DueSoonCard({ rows }: { rows: CollectionDemand[] }) {
  return (
    <Card title="Due in the next 30 days" aria-label="Due in the next 30 days" flush>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-slate-600">No demand falls due in the next 30 days.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {rows.map((d) => (
            <DemandRow key={d.invoiceId} d={d} late={false} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function CollectedCard({ data }: { data: CollectionsRead }) {
  const max = Math.max(1, ...data.collected.map((m) => m.paise));
  const month = monthText(data.asOf.slice(0, 7));
  const share = data.monthDues && data.monthDues.duePaise > 0 ? Math.round((data.monthDues.paidPaise * 100) / data.monthDues.duePaise) : null;
  return (
    <Card title="Collected, last 6 months" aria-label="Collected, last 6 months" description="Gross of the buyer's TDS; refunds are not netted off.">
      <ul className="flex h-32 items-end gap-2" aria-label="Collected by month">
        {data.collected.map((m, i) => (
          <li key={m.month} className="flex flex-1 flex-col items-center gap-1" aria-label={`${monthText(m.month)}: ${formatRupees(m.paise)}`}>
            <span className="text-micro text-slate-600 tabular-nums">{m.paise ? compactRupees(m.paise) : ''}</span>
            <span className={`w-full rounded-t ${i === data.collected.length - 1 ? 'bg-blue-600' : 'bg-blue-300'}`} style={{ height: `${Math.max(2, (m.paise / max) * 80)}px` }} />
            <span className="text-micro text-slate-500">{MONTHS[Number(m.month.slice(5, 7)) - 1]}</span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-slate-700">{share === null ? `No demand falls due in ${month}.` : `Of demands due in ${month}: ${share}% paid`}</p>
    </Card>
  );
}

function ReraCell({ rera }: { rera: CollectionsRead['projects'][number]['rera'] }) {
  if (!rera) return <span className="text-slate-400">Not a development project</span>;
  if (!rera.configured) return <span className="text-amber-700">Account not set</span>;
  const body = (
    <>
      Required {formatRupees(rera.requiredPaise)} · balance {formatRupees(rera.balancePaise)}
      {rera.shortPaise > 0 ? <span className="ml-1 font-semibold text-red-700">Short {formatRupees(rera.shortPaise)}</span> : <span className="ml-1 text-emerald-700">Holds 70%</span>}
    </>
  );
  return rera.jvAgreementId ? (
    <Link to={`/jv/${rera.jvAgreementId}` as never} className="hover:underline">
      {body}
    </Link>
  ) : (
    <span>{body}</span>
  );
}

function ProjectsCard({ projects, mobile }: { projects: CollectionsRead['projects']; mobile: boolean }) {
  const rera = projects.some((p) => p.type === 'development');
  const units = (u: CollectionsRead['projects'][number]['units']) => `${u.sold} sold, ${u.booked} booked, ${u.held} held, ${u.available} free`;
  return (
    <Card title="Projects" aria-label="Projects" description="Booked value is before GST; demanded and received include it." flush>
      {mobile ? (
        <ul className="divide-y divide-slate-100">
          {projects.map((p) => (
            <li key={p.projectId} className="space-y-1 px-4 py-3 text-sm">
              <p className="font-medium text-slate-900">
                {p.code} · {p.name}
              </p>
              <Link to="/units" search={{ projectId: p.projectId } as never} className="text-label text-blue-700 hover:underline">
                {units(p.units)}
              </Link>
              <p className="text-label text-slate-600">
                Booked {formatRupees(p.bookedValuePaise)} · demanded {formatRupees(p.demandedPaise)} · received {formatRupees(p.receivedPaise)}
              </p>
              {rera && (
                <p className="text-label">
                  RERA: <ReraCell rera={p.rera} />
                </p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-label text-slate-500">
              <tr>
                <th className="px-4 py-2 font-medium">Project</th>
                <th className="px-4 py-2 font-medium">Units</th>
                <th className="px-4 py-2 text-right font-medium">Booked value</th>
                <th className="px-4 py-2 text-right font-medium">Demanded</th>
                <th className="px-4 py-2 text-right font-medium">Received</th>
                {rera && <th className="px-4 py-2 font-medium">RERA account</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {projects.map((p) => (
                <tr key={p.projectId}>
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {p.code} · {p.name}
                  </td>
                  <td className="px-4 py-2.5">
                    <Link to="/units" search={{ projectId: p.projectId } as never} className="text-blue-700 hover:underline">
                      {units(p.units)}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatRupees(p.bookedValuePaise)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatRupees(p.demandedPaise)}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatRupees(p.receivedPaise)}</td>
                  {rera && (
                    <td className="px-4 py-2.5">
                      <ReraCell rera={p.rera} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rera && (
        <div className="space-y-1 border-t border-slate-100 px-4 py-3">
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-label text-amber-900">{COLLECTIONS_RERA_NOTE}</p>
          <p className="text-label text-slate-500">{RERA_NOTE}</p>
        </div>
      )}
    </Card>
  );
}
