import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { History } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, EmptyState, FilterField, Input, PageHeader, Select } from '../../components/ui';
import { formatIstDateTime } from '../../workflow';

/** Pass 11, 4.9 (research D4): who changed this? The owner's and the accountant's audit trail. */
export interface AuditRow {
  id: number;
  at: string;
  actorId: string | null;
  actorName: string | null;
  role: string | null;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  device: string | null;
}
interface Person {
  id: string;
  name: string;
  role: string;
}
export interface AuditFilters {
  from?: string;
  to?: string;
  actorId?: string;
  entity?: string;
  entityId?: string;
}

const KEYS: Array<keyof AuditFilters> = ['from', 'to', 'actorId', 'entity', 'entityId'];
const word = (s: string) => s.replace(/_/g, ' ');
const shown = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return 'blank';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

/** What changed, key by key: "name: Old → New". A new or removed record lists what it held. */
export function changes(before: unknown, after: unknown): string[] {
  const b = before && typeof before === 'object' && !Array.isArray(before) ? (before as Record<string, unknown>) : null;
  const a = after && typeof after === 'object' && !Array.isArray(after) ? (after as Record<string, unknown>) : null;
  if (!b && !a) return [before, after].filter((v) => v !== null && v !== undefined).map(shown);
  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])];
  const out: string[] = [];
  for (const k of keys) {
    const was = b?.[k];
    const now = a?.[k];
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    if (!b) out.push(`${word(k)}: ${shown(now)}`);
    else if (!a) out.push(`${word(k)}: was ${shown(was)}`);
    else out.push(`${word(k)}: ${shown(was)} → ${shown(now)}`);
  }
  return out;
}

const query = (f: AuditFilters, cursor?: number) => {
  const p = new URLSearchParams();
  for (const k of KEYS) if (f[k]) p.set(k, f[k]!);
  if (cursor) p.set('cursor', String(cursor));
  const s = p.toString();
  return `/api/audit${s ? `?${s}` : ''}`;
};

export function AuditPage() {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const filters: AuditFilters = Object.fromEntries(KEYS.filter((k) => typeof raw[k] === 'string' && raw[k]).map((k) => [k, String(raw[k])]));
  const navigate = useNavigate();
  const set = (k: keyof AuditFilters, v: string) => {
    const next: Record<string, string> = {};
    for (const key of KEYS) if (filters[key]) next[key] = filters[key]!;
    if (v) next[k] = v;
    else delete next[k];
    void navigate({ to: '/audit' as never, search: next as never });
  };
  const people = useQuery({ queryKey: ['audit', 'people'], queryFn: () => api<{ people: Person[] }>('/api/audit/people') });
  const rows = useInfiniteQuery({
    queryKey: ['audit', filters],
    queryFn: ({ pageParam }) => api<{ rows: AuditRow[]; nextCursor: number | null }>(query(filters, pageParam)),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const list = rows.data?.pages.flatMap((p) => p.rows) ?? [];

  return (
    <div>
      <PageHeader
        title="Audit log"
        description="Who changed what, and when. Newest first. Passwords and secrets are hidden, and bank numbers show their last four digits."
        meta={<span>The audit trail the books must keep: CA to confirm.</span>}
      />
      <div className="mb-4 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-card md:grid-cols-5">
        <FilterField label="From">
          <Input type="date" value={filters.from ?? ''} onChange={(e) => set('from', e.target.value)} />
        </FilterField>
        <FilterField label="To">
          <Input type="date" value={filters.to ?? ''} onChange={(e) => set('to', e.target.value)} />
        </FilterField>
        <FilterField label="Person">
          <Select value={filters.actorId ?? ''} onChange={(e) => set('actorId', e.target.value)}>
            <option value="">Everyone</option>
            {(people.data?.people ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.role})
              </option>
            ))}
          </Select>
        </FilterField>
        <FilterField label="Record type">
          <Input value={filters.entity ?? ''} placeholder="e.g. parties" onChange={(e) => set('entity', e.target.value.trim())} />
        </FilterField>
        <FilterField label="Record id" className="col-span-2 md:col-span-1">
          <Input value={filters.entityId ?? ''} onChange={(e) => set('entityId', e.target.value.trim())} />
        </FilterField>
      </div>
      {rows.isError ? (
        <ErrorBanner error={rows.error} />
      ) : rows.isPending ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : list.length === 0 ? (
        <EmptyState icon={History} title="No changes found" description="Nothing in the audit trail matches these filters." bordered />
      ) : (
        <ol className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white shadow-card" aria-label="Changes">
          {list.map((r) => {
            const lines = changes(r.before, r.after);
            return (
              <li key={r.id} className="min-w-0 px-4 py-3">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                  <span className="font-medium text-slate-900">{r.actorName ?? 'System'}</span>
                  {r.role && <span className="text-slate-500">({r.role})</span>}
                  <span className="text-slate-700">{word(r.action)}</span>
                  <span className="text-slate-700">{word(r.entity)}</span>
                  <span className="font-mono text-label break-all text-slate-500">{r.entityId}</span>
                </div>
                <p className="mt-0.5 text-label text-slate-500">{formatIstDateTime(r.at)}</p>
                {lines.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5 text-sm break-words text-slate-700">
                    {lines.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {rows.hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button variant="secondary" loading={rows.isFetchingNextPage} onClick={() => void rows.fetchNextPage()}>
            Show older changes
          </Button>
        </div>
      )}
    </div>
  );
}
