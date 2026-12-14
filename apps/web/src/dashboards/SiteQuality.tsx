import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { api, ApiError } from '../api';
import { ME_KEY, useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, Card, cn, Field, formatDate, PageHeader, Select, Skeleton } from '../components/ui';
import { scheduleIstRollover } from './rollover';

const kinds = {
  inspection: ['Inspection', '/quality/'],
  snag: ['Snag', '/snags/'],
  ticket: ['Defect ticket', '/handover/tickets/'],
  handover: ['Handover', '/handover/'],
} as const;
interface WorkItem {
  id: string;
  kind: keyof typeof kinds;
  projectId: string;
  title: string;
  state: 'open' | 'review';
  dueDate: string | null;
  critical: boolean;
  fixId: string | null;
}
interface Worklist {
  asOf: string;
  projects: { id: string; code: string; name: string }[];
  items: WorkItem[];
}

const actions = { all: 'All', overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', undated: 'No date', review: 'Review' };
const order = Object.keys(actions) as (keyof typeof actions)[];
function bucket(row: WorkItem, day: string): Exclude<keyof typeof actions, 'all'> {
  if (row.state === 'review') return 'review';
  if (!row.dueDate) return 'undated';
  if (row.dueDate === day) return 'today';
  return row.dueDate < day ? 'overdue' : 'upcoming';
}

export function SiteQuality() {
  const me = useMe();
  if (me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <Skeleton className="h-64" />;
  if (!me.data.active) return <p role="alert">This account no longer has access to site quality.</p>;
  const { id, role, projectIds } = me.data;
  return <QualityQueue scope={JSON.stringify([id, role, [...projectIds].sort()])} />;
}

const pageSize = 15;
function QualityQueue({ scope }: { scope: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const site = useSearchParam('site');
  const requestedKind = useSearchParam('kind');
  const kind = requestedKind && Object.hasOwn(kinds, requestedKind) ? requestedKind : undefined;
  const requested = useSearchParam('action');
  const action = order.find(k => k === requested) ?? 'all';
  const page = Number(useSearchParam('page'));
  const set = (patch: Record<string, string | undefined>) =>
    void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, page: undefined, ...patch })) as never });
  const query = useQuery({
    queryKey: ['quality', 'worklist', scope],
    queryFn: ({ signal }) => api<Worklist>('/api/quality/worklist', { signal }),
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && query.error.status === 403;
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  useEffect(() => scheduleIstRollover(() => {
    void qc.invalidateQueries({ queryKey: ['quality', 'worklist', scope] });
  }), [qc, scope]);
  const refresh = () => void query.refetch();
  if (query.error || query.isPaused) return (
    <Card title="Site quality and handover" bodyClassName="space-y-3">
      {query.error ? <ErrorBanner error={query.error} /> : <p>Reconnect to check site quality.</p>}
      <Button onClick={refresh} loading={query.isFetching}>Retry quality dashboard</Button>
    </Card>
  );
  if (!query.data) return <Skeleton className="h-64" />;
  const { projects, items, asOf } = query.data;
  const byId = new Map(projects.map(p => [p.id, p]));
  const selected = site ? byId.get(site) : null;
  if (site && !selected) return (
    <Card title="Selected project unavailable" bodyClassName="flex flex-wrap gap-3">
      <Button onClick={() => set({ site: undefined, action: undefined, kind: undefined })}>View available projects</Button>
      <Button variant="secondary" onClick={refresh} loading={query.isFetching}>Refresh quality</Button>
    </Card>
  );
  const rows = items.filter(item => (!site || item.projectId === site) && (!kind || item.kind === kind)).map(item => ({ ...item, group: bucket(item, asOf) }));
  const counts = { all: rows.length, overdue: 0, today: 0, upcoming: 0, undated: 0, review: 0 };
  for (const row of rows) counts[row.group]++;
  const filtered = rows.filter(row => action === 'all' || row.group === action).sort((a, b) =>
    Number(b.critical) - Number(a.critical) || order.indexOf(a.group) - order.indexOf(b.group)
    || (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Number.isInteger(page) && page > 0 ? Math.min(pages, page) : 1;
  const updated = new Date(query.dataUpdatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="space-y-5 [overflow-wrap:anywhere]">
      <PageHeader flush title="Site quality and handover" description={formatDate(asOf) + ' · Updated ' + updated + ' IST'}
        actions={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={refresh} loading={query.isFetching}>Refresh quality</Button>} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] gap-2 sm:max-w-xl">
        <Field label="Quality project" compact className="min-w-0 max-w-full">
          <Select value={site ?? ''} onChange={e => set({ site: e.target.value || undefined })}>
            <option value="">All available projects</option>
            {projects.map(p => <option value={p.id} key={p.id}>{p.code} · {p.name}</option>)}
          </Select>
        </Field>
        <Field label="Record type" compact className="min-w-0">
          <Select value={kind ?? ''} onChange={e => set({ kind: e.target.value || undefined })}>
            <option value="">All types</option>
            {Object.entries(kinds).map(([id, [name]]) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>
        </div>
        <p className="max-w-sm text-sm text-slate-600">Repairs awaiting a check appear under Review. Each record counts once.</p>
      </div>
      <div role="group" aria-label="Filter by next action" className="grid grid-cols-3 gap-2 lg:grid-cols-6">
        {order.map(k => <button key={k} type="button" aria-label={actions[k] + ' ' + counts[k]} aria-pressed={action === k} onClick={() => set({ action: k === 'all' ? undefined : k })}
          className={cn('min-w-0 rounded-xl border bg-white px-3 py-3 text-left hover:border-blue-400 focus-visible:ring-2 focus-visible:ring-blue-500',
            k === action ? 'border-blue-500 bg-blue-50 ring-1 ring-blue-500' : 'border-slate-200')}>
          <span className="block text-xs font-medium text-slate-600 sm:text-sm">{actions[k]}</span>
          <span className={cn('mt-1 block text-2xl font-semibold tabular-nums',
            k === 'overdue' && counts[k] ? 'text-red-700' : k === 'review' ? 'text-blue-700' : 'text-slate-900')}>{counts[k]}</span>
        </button>)}
      </div>
      <Card flush title={selected ? selected.code + ' · ' + selected.name : 'All available projects'}
        description={actions[action] + ' · Critical items first'}
        actions={<span role="status" className="text-sm text-slate-600">{filtered.length} of {rows.length} records</span>}>
        {filtered.length === 0 ? <p className="p-6 text-sm text-slate-600">No work in this view</p> : (
          <ul className="divide-y divide-slate-100">
            {filtered.slice((current - 1) * pageSize, current * pageSize).map(row => (
              <li key={row.kind + row.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1 basis-56">
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    {byId.get(row.projectId)?.code} · {kinds[row.kind][0]}
                    {row.critical && <Badge tone="red">Critical</Badge>}
                  </div>
                  <Link to={kinds[row.kind][1] + row.id} className="font-medium text-blue-700 hover:underline">{row.title}</Link>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  {row.fixId && <Link to="/snags/fixes/$id" params={{ id: row.fixId }} className="font-medium text-blue-700 hover:underline">Review repair</Link>}
                  <span className={cn('text-slate-600', row.group === 'overdue' && 'font-medium text-red-700')}>
                    {actions[row.group]}{row.dueDate && row.group !== 'review' && ' · ' + formatDate(row.dueDate)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
        {pages > 1 && <div className="flex items-center justify-between border-t border-slate-100 p-3 text-sm">
          <Button variant="secondary" size="sm" disabled={current <= 1} onClick={() => set({ page: String(current - 1) })}>Previous</Button>
          {current} / {pages}
          <Button variant="secondary" size="sm" disabled={current >= pages} onClick={() => set({ page: String(current + 1) })}>Next</Button>
        </div>}
      </Card>
    </div>
  );
}
