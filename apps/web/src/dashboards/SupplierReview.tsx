import { can, formatINR } from '@aghora/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { useEffect } from 'react';
import { api, ApiError } from '../api';
import { ME_KEY, useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { Button, Card, cn, formatDate, Select, Skeleton } from '../components/ui';
import { scheduleIstRollover } from './rollover';

interface Bill {
  id: string;
  docNo: string | null;
  reversalDate?: string;
  partyId: string;
  partyName: string;
  projectId: string | null;
  projectName: string | null;
  date: string;
  dueDate: string;
  outstandingPaise: number;
}
type Snapshot = { asOf: string; bills: Bill[] };
const labels = { all: 'All bills', overdue: 'Overdue', today: 'Due today', upcoming: 'Upcoming' };
const groups = Object.keys(labels) as (keyof typeof labels)[];
const dueGroup = (bill: Bill, asOf: string) => (bill.dueDate < asOf ? 'overdue' : bill.dueDate > asOf ? 'upcoming' : 'today');
const marker = { all: 'bg-slate-500', overdue: 'bg-red-500', today: 'bg-amber-500', upcoming: 'bg-teal-600' };
const pageSize = 15;

export function SupplierReview() {
  const me = useMe();
  if (me.error) return <p role="alert">Unable to check report access.</p>;
  if (!me.data) return <Skeleton className="h-64" />;
  const { id, active, role, projectIds } = me.data;
  if (!active || !can(role, 'reports.view')) return <p role="alert">Supplier balances require report access.</p>;
  const scope = JSON.stringify([id, role, [...projectIds].sort()]);
  return <SupplierQueue key={scope} scope={scope} />;
}

function SupplierQueue({ scope }: { scope: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const project = useSearchParam('billSite'),
    supplier = useSearchParam('supplier');
  const requested = useSearchParam('due');
  const group = groups.find((g) => g === requested) ?? 'all';
  const requestedPage = Number(useSearchParam('billPage'));
  const set = (patch: Record<string, string | undefined>) =>
    void navigate({ to: '/', search: ((old: Record<string, unknown>) => ({ ...old, billPage: undefined, ...patch })) as never });
  const reset = () => set({ billSite: undefined, supplier: undefined, due: undefined });
  const query = useQuery({
    queryKey: ['dashboard', 'supplier-review', scope],
    queryFn: ({ signal }) => api<Snapshot>('/api/dashboard/supplier-review', { signal }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status);
  useEffect(() => {
    if (denied) void qc.invalidateQueries({ queryKey: ME_KEY });
  }, [denied, qc]);
  useEffect(
    () =>
      scheduleIstRollover(() => {
        void qc.invalidateQueries({ queryKey: ['dashboard', 'supplier-review', scope] });
      }),
    [qc, scope],
  );
  const refresh = (
    <Button variant="secondary" size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>
      <RefreshCw className="size-4" aria-hidden />
      Refresh bills
    </Button>
  );
  if (query.error)
    return (
      <Card title={denied ? 'Supplier balances require report access.' : 'Supplier balances unavailable'} bodyClassName="p-4">
        {refresh}
      </Card>
    );
  if (!query.data) return <Skeleton className="h-64" />;
  const { asOf, bills } = query.data;
  const sites = new Map(bills.map((b) => [b.projectId ?? 'none', b.projectName ?? 'No project']));
  const suppliers = new Map(bills.map((b) => [b.partyId, b.partyName]));
  if ((project && !sites.has(project)) || (supplier && !suppliers.has(supplier)))
    return (
      <Card title="Selection unavailable" bodyClassName="flex flex-wrap gap-2">
        <Button onClick={reset}>Clear filters</Button>
        {refresh}
      </Card>
    );
  const scoped = bills.filter((b) => (!project || (b.projectId ?? 'none') === project) && (!supplier || b.partyId === supplier));
  const buckets = groups.map((key) => {
    const rows = key === 'all' ? scoped : scoped.filter((b) => dueGroup(b, asOf) === key);
    return { key, rows, total: rows.reduce((sum, b) => sum + b.outstandingPaise, 0) };
  });
  if (buckets.some((b) => !Number.isSafeInteger(b.total)))
    return (
      <Card title="This selection exceeds the amount limit" bodyClassName="p-4">
        {refresh}
      </Card>
    );
  const visible = buckets.find((b) => b.key === group)!.rows;
  const pages = Math.max(1, Math.ceil(visible.length / pageSize));
  const page = Number.isSafeInteger(requestedPage) ? Math.max(1, Math.min(pages, requestedPage)) : 1;
  const total = buckets[0]!.total;
  const options = (map: Map<string, string>) =>
    [...map]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([id, name]) => (
        <option key={id} value={id}>
          {name}
        </option>
      ));
  return (
    <div className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Supplier review</h1>
          <p className="mt-1 text-sm text-slate-600">
            Estimated balances · {formatDate(asOf)} · Updated{' '}
            {new Date(query.dataUpdatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}{' '}
            IST
          </p>
        </div>
        {refresh}
      </header>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 flex-1 basis-52 space-y-1 text-sm font-medium">
          Supplier
          <Select aria-label="Supplier" value={supplier ?? ''} onChange={(e) => set({ supplier: e.target.value || undefined })}>
            <option value="">All suppliers</option>
            {options(suppliers)}
          </Select>
        </label>
        <label className="min-w-0 flex-1 basis-52 space-y-1 text-sm font-medium">
          Bill project
          <Select aria-label="Bill project" value={project ?? ''} onChange={(e) => set({ billSite: e.target.value || undefined })}>
            <option value="">All projects</option>
            {options(sites)}
          </Select>
        </label>
        {(supplier || project || group !== 'all') && (
          <Button variant="ghost" size="sm" onClick={reset}>
            Clear filters
          </Button>
        )}
      </div>
      <section aria-label="Estimated balances by due date" className="space-y-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {buckets.map(({ key, rows, total }) => (
            <button
              type="button"
              key={key}
              aria-label={labels[key] + ' ' + rows.length}
              aria-pressed={key === group}
              onClick={() => set({ due: key === 'all' ? undefined : key })}
              className={cn(
                'min-w-0 rounded-xl border bg-white p-3 text-left transition sm:p-4',
                key === group ? 'border-blue-500 ring-2 ring-blue-100' : 'border-slate-200 hover:border-blue-300',
              )}
            >
              <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-slate-600">
                <span aria-hidden className={cn('size-2 rounded-full', marker[key])} />
                {labels[key]}
                <span className="ml-auto text-xs tabular-nums">{rows.length}</span>
              </span>
              <span className="mt-2 block text-lg font-semibold tracking-tight text-slate-900 tabular-nums [overflow-wrap:anywhere] xl:text-2xl">
                {formatINR(total)}
              </span>
            </button>
          ))}
        </div>
        {total > 0 && (
          <div aria-hidden className="flex h-1.5 overflow-hidden rounded-full">
            {buckets.slice(1).map((b) => (
              <span key={b.key} className={marker[b.key]} style={{ width: (b.total / total) * 100 + '%' }} />
            ))}
          </div>
        )}
      </section>
      <section aria-label="Supplier bills" className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <h2 className="px-4 py-3 font-semibold text-slate-900">
          {labels[group]} · {visible.length}
        </h2>
        {!visible.length ? (
          <p className="border-t border-slate-200 p-5 text-sm text-slate-600">
            {bills.length ? 'No bills match these filters' : 'No open supplier bills'}
          </p>
        ) : (
          <div role="table" aria-label="Estimated open amounts">
            <div
              role="row"
              className="hidden grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-600 md:grid"
            >
              {['Supplier and bill', 'Project', 'Due date', 'Open amount'].map((n) => (
                <div role="columnheader" key={n} className="last:text-right">
                  {n}
                </div>
              ))}
            </div>
            {visible.slice((page - 1) * pageSize, page * pageSize).map((b) => {
              const key = dueGroup(b, asOf);
              return (
                <div
                  role="row"
                  key={b.id}
                  className="grid grid-cols-2 items-center gap-3 border-t border-slate-200 px-4 py-3 text-sm text-slate-700 [overflow-wrap:anywhere] md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]"
                >
                  <div role="cell">
                    <div className="font-semibold text-slate-900">{b.partyName}</div>
                    <Link className="font-medium text-blue-700 hover:underline" to="/bills/$id" params={{ id: b.id }}>
                      {b.docNo || 'View bill'}
                    </Link>
                    <span className="block text-xs text-slate-500">{formatDate(b.date)}</span>
                    {b.reversalDate && (
                      <span className="block text-xs font-medium text-amber-800">Cancelled · reverses {formatDate(b.reversalDate)}</span>
                    )}
                  </div>
                  <div role="cell" className="text-right md:text-left">
                    {b.projectName ?? 'No project'}
                  </div>
                  <div role="cell">
                    <span className="block text-xs text-slate-600">{labels[key]}</span>
                    {formatDate(b.dueDate)}
                  </div>
                  <div role="cell" className="text-right font-semibold text-slate-900 tabular-nums">
                    {formatINR(b.outstandingPaise)}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-200 p-3 text-sm">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => set({ billPage: String(page - 1) })}>
              Previous
            </Button>
            {page} / {pages}
            <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => set({ billPage: String(page + 1) })}>
              Next
            </Button>
          </div>
        )}
      </section>
      <p className="text-sm text-slate-600">
        Estimates apply each supplier’s ledger balance to the newest bills first across all projects. Due dates use the supplier’s credit
        days. Open a bill to check its details.
      </p>
    </div>
  );
}
