import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { api, ApiError, type SessionUser } from '../api';
import { ME_KEY, useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, buttonClass, Card, Field, formatDate, PageHeader, Select, Skeleton, type BadgeTone } from '../components/ui';
import { useProjects } from '../masterData';
import { scheduleIstRollover } from './rollover';

/** Pass 10, 4.11: the read behind design 10 (`GET /api/dashboard/handover-readiness`). */
export type GateState = 'done' | 'open' | 'cannot' | 'not_started' | 'waiting';
export interface ReadinessGate {
  id: string;
  title: string;
  state: GateState;
  stateText: string;
  detail: string;
  who: string | null;
  count?: number;
  amountPaise?: number;
  daysLate?: number;
  link: string | null;
  actions: Array<{ label: string; link: string }>;
  lines?: Array<{ label: string; link: string | null }>;
  note?: string | null;
  projectLevel?: boolean;
}
export interface ReadinessHouse {
  bookingId: string;
  bookingNo: string;
  projectId: string;
  unitNo: string | null;
  clientName: string;
  promisedOn: string | null;
  promisedDays: number | null;
  handover: { id: string; status: string; docNo: string | null; handoverDate: string; dlpMonths: number; dlpEndsOn: string } | null;
  handedOver: boolean;
  openChecks: number;
  gates: ReadinessGate[];
}
export interface ReadinessRead {
  asOf: string;
  projectId: string | null;
  canAct: boolean;
  hasBookings: boolean;
  projects: Array<{ projectId: string; code: string; name: string; type: string; houseCount: number; gates: ReadinessGate[]; houses: ReadinessHouse[] }>;
  doFirst: Array<{ label: string; daysLate: number; link: string }>;
  afterHandover: Array<{ bookingId: string; bookingNo: string; unit: string; dlpEndsOn: string; daysLeft: number; open: number; overdue: number }>;
  datesAhead: Array<{ label: string; dueOn: string; link: string }>;
}

const KEY = ['dashboard', 'handover-readiness'] as const;
const TONE: Record<GateState, BadgeTone> = { done: 'green', open: 'amber', cannot: 'red', not_started: 'slate', waiting: 'slate' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortDate = (iso: string) => formatDate(iso).replace(/ \d{4}$/, '');
/** Open gates first, the most overdue first; then Cannot check and Not yet; Done last. */
const RANK: Record<GateState, number> = { open: 0, cannot: 1, not_started: 2, waiting: 3, done: 4 };
export const gateOrder = (gates: ReadinessGate[]) => [...gates].sort((a, b) => RANK[a.state] - RANK[b.state] || (b.daysLate ?? 0) - (a.daysLate ?? 0));

/** A link from the API: a path with an optional search, opened inside the app. */
function AppLink({ to, className, children, label }: { to: string; className?: string; children: React.ReactNode; label?: string }) {
  const [path, query] = to.split('?');
  const search = Object.fromEntries(new URLSearchParams(query ?? ''));
  const [bare, hash] = (path ?? '/').split('#');
  return (
    <Link to={bare as never} search={search as never} hash={hash} className={className} aria-label={label}>
      {children}
    </Link>
  );
}

function GateRow({ g, onRetry }: { g: ReadinessGate; onRetry: () => void }) {
  const failed = g.state === 'cannot' && g.detail.endsWith('Retry.');
  return (
    <li aria-label={g.title} className="grid min-w-0 gap-1 py-2.5 md:grid-cols-[9rem_8rem_minmax(0,1fr)_7rem_auto] md:items-start md:gap-3">
      <span className="text-sm font-medium text-slate-900">{g.title}</span>
      <span>
        <Badge tone={TONE[g.state]} size="sm">
          {g.stateText}
        </Badge>
      </span>
      <span className="min-w-0 text-sm text-slate-700">
        {g.detail}
        {g.note && <span className="block text-label text-slate-500">{g.note}</span>}
        {g.lines && g.lines.length > 0 && (
          <details className="mt-1">
            <summary className="cursor-pointer text-label font-medium text-blue-700">Show {plural(g.lines.length, 'item')}</summary>
            <ul className="mt-1 space-y-0.5">
              {g.lines.map((l, i) => (
                <li key={i} className="text-label">
                  {l.link ? (
                    <AppLink to={l.link} className="text-blue-700 hover:underline">
                      {l.label}
                    </AppLink>
                  ) : (
                    l.label
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </span>
      <span className="text-label text-slate-500">{g.who ?? ''}</span>
      <span className="flex flex-wrap gap-2">
        {failed ? (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        ) : (
          g.link && (
            <AppLink to={g.link} className="text-sm font-medium text-blue-700 hover:underline" label={`Open ${g.title}`}>
              Open
            </AppLink>
          )
        )}
        {g.actions.map((a) => (
          <AppLink key={a.label} to={a.link} className={buttonClass({ size: 'sm', variant: 'secondary' })}>
            {a.label}
          </AppLink>
        ))}
      </span>
    </li>
  );
}

function GateList({ gates, onRetry, label }: { gates: ReadinessGate[]; onRetry: () => void; label: string }) {
  const ordered = gateOrder(gates);
  const done = ordered.filter((g) => g.state === 'done');
  const rest = ordered.filter((g) => g.state !== 'done');
  return (
    <>
      <ul aria-label={label} className="divide-y divide-slate-100">
        {rest.map((g) => (
          <GateRow key={g.id} g={g} onRetry={onRetry} />
        ))}
      </ul>
      {done.length > 0 && (
        <details className="mt-1 border-t border-slate-100 pt-2">
          <summary className="flex cursor-pointer items-center gap-1 text-sm text-slate-600">
            <ChevronDown className="size-4" aria-hidden="true" /> Done: {done.map((g) => g.title).join(', ')}
          </summary>
          <ul className="divide-y divide-slate-100">
            {done.map((g) => (
              <GateRow key={g.id} g={g} onRetry={onRetry} />
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function HouseBlock({ h, projectCode, onRetry }: { h: ReadinessHouse; projectCode: string; onRetry: () => void }) {
  const promised = h.promisedOn ? `Promised ${formatDate(h.promisedOn)} (${plural(Math.abs(h.promisedDays ?? 0), 'day')}${(h.promisedDays ?? 0) < 0 ? ' late' : ''})` : 'No promised date';
  const after = h.gates.find((g) => g.id === 'after_handover');
  return (
    <section aria-label={`${h.unitNo ?? 'House'} ${h.bookingNo}`} className="min-w-0 border-t border-slate-100 pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="min-w-0 text-sm font-semibold text-slate-900">
          <Link to="/bookings/$id" params={{ id: h.bookingId }} className="hover:text-blue-700 hover:underline">
            {projectCode} · {h.unitNo ?? 'House'} · {h.clientName}
          </Link>
        </h3>
        <span className="text-label text-slate-500">{promised}</span>
      </div>
      {h.handedOver && h.handover ? (
        <>
          <p className="mt-1 text-sm text-slate-700">
            Handed over {formatDate(h.handover.handoverDate)}
            {h.handover.docNo ? ` · ${h.handover.docNo}` : ''}. Gates 1 to 7 are closed by the certificate.
          </p>
          {after && <GateList gates={[after]} onRetry={onRetry} label={`After handover for ${h.unitNo ?? h.bookingNo}`} />}
        </>
      ) : (
        <>
          <p className="mt-1 text-label font-medium text-amber-800">{h.openChecks === 0 ? 'All 6 checks done' : `${h.openChecks} of 6 checks open`}</p>
          <GateList gates={h.gates} onRetry={onRetry} label={`Checks for ${h.unitNo ?? h.bookingNo}`} />
        </>
      )}
    </section>
  );
}

/**
 * Pass 10, 4.11: design 10 "Handover readiness" (docs/research/dashboards/pass-10.md). Can this
 * house be handed over, what is in the way, who must act, and what is still open after the keys?
 * For the office; owner and accountant also get the demand and payment links.
 */
export function HandoverReadiness() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  return <ReadinessView me={me.data} key={`${me.data.id}:${me.data.role}`} />;
}

function ReadinessView({ me }: { me: SessionUser }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const projectId = useSearchParam('projectId');
  const projects = useProjects();
  const query = useQuery({
    queryKey: [...KEY, me.id, projectId ?? 'all'],
    queryFn: ({ signal }) => api<ReadinessRead>(`/api/dashboard/handover-readiness${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`, { signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  // Days left and days late move on at Indian midnight.
  useEffect(() => scheduleIstRollover(() => void qc.invalidateQueries({ queryKey: KEY })), [qc]);
  const pick = (value: string) => void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, projectId: value || undefined })) as never });
  // A failed or denied read clears the figures.
  const data = query.error ? undefined : query.data;
  const retry = () => void query.refetch();

  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader
        flush
        title="Handover readiness"
        description={data ? `${formatDate(data.asOf)} · what stands between each house and the keys` : 'What stands between each house and the keys, and what stays open after'}
        actions={
          <div className="flex flex-wrap items-end gap-2">
            {!denied && (
              <Field label="Project" compact>
                <Select value={projectId ?? ''} onChange={(e) => pick(e.target.value)}>
                  <option value="">All houses</option>
                  {(projects.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={retry} loading={query.isFetching}>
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
        <Card title="Handover readiness could not load" bodyClassName="space-y-3">
          <ErrorBanner error={query.error} />
          <Button onClick={retry} loading={query.isFetching}>
            Retry
          </Button>
        </Card>
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : (
        <>
          {data.datesAhead.length > 0 && (
            <p className="text-sm text-slate-600">
              Dates ahead:{' '}
              {data.datesAhead.map((d, i) => (
                <span key={d.label}>
                  {i > 0 && ' · '}
                  <AppLink to={d.link} className="text-blue-700 hover:underline">
                    {d.label} {shortDate(d.dueOn)}
                  </AppLink>
                </span>
              ))}
            </p>
          )}
          {!data.hasBookings ? (
            <Card>
              <p className="text-sm text-slate-700">No house to hand over yet.</p>
              <Link to={"/bookings" as never} className="mt-2 inline-block text-sm font-medium text-blue-700 hover:underline">
                Bookings
              </Link>
            </Card>
          ) : (
            data.projects.map((p) => (
              <Card key={p.projectId} title={`${p.code} · ${p.name}`} description={p.houseCount > 1 ? `${p.houseCount} houses. Contractors and site clearing are for the whole project.` : undefined} bodyClassName="space-y-3">
                <GateList gates={p.gates} onRetry={retry} label={`Project checks for ${p.code}`} />
                {p.houses.map((h) => (
                  <HouseBlock key={h.bookingId} h={h} projectCode={p.code} onRetry={retry} />
                ))}
              </Card>
            ))
          )}
          {data.hasBookings && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title={`Do first${data.doFirst.length ? ` (${data.doFirst.length})` : ''}`} description="Overdue, the most days late first.">
                {data.doFirst.length === 0 ? (
                  <p className="text-sm text-slate-600">Nothing overdue.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {data.doFirst.map((d, i) => (
                      <li key={i} className="text-sm">
                        <AppLink to={d.link} className="text-blue-700 hover:underline">
                          {d.label}
                        </AppLink>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title="After handover (all houses)">
                {data.afterHandover.length === 0 ? (
                  <p className="text-sm text-slate-600">None handed over yet.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {data.afterHandover.map((a) => (
                      <li key={a.bookingId} className="text-sm text-slate-700">
                        <span className="font-medium text-slate-900">{a.unit}</span> · {a.bookingNo} ·{' '}
                        {a.dlpEndsOn >= data.asOf ? `${plural(a.daysLeft, 'day')} left` : `defect period over ${formatDate(a.dlpEndsOn)}`} ·{' '}
                        {a.open ? `${plural(a.open, 'ticket')} open, ${a.overdue} overdue` : 'nothing open'}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
