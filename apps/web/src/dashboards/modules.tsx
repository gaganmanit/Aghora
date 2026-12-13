import { useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { Blocks, ChevronRight, FileSignature, LandPlot, NotebookPen, ShieldCheck, Target, Warehouse } from 'lucide-react';
import { api } from '../api';
import { useMe } from '../auth';
import { compactRupees } from '../components/charts';
import { Card, cn, Skeleton } from '../components/ui';

/*
 * The other modules' read-only summary endpoints, typed with the fields the dashboard and
 * Analytics use (each endpoint returns more). Fetched tolerantly: an endpoint the role may not
 * read (403) or that is missing (404) is simply left out.
 */

export interface ContractsSummary {
  workOrders: { active: number; activeValuePaise: number; awaitingApproval: number };
  raBills: { pending: number; pendingTotalPaise: number; approvedFyNetPaise: number };
  retentionHeldPaise: number;
  measurements: { awaitingVerification: number };
}
export interface DprSummary {
  activeProjects: number;
  submittedToday: number;
  missingToday: number;
  awaitingReview: number;
  openBlockers: number;
  hoursLostOpen: number;
  variances7Days: number;
}
export interface InventorySummary {
  stockValuePaise: number;
  audits: { awaitingApproval: number; withVariance: number; flaggedLines: number };
  wastageMtd: { count: number; valuePaise: number };
  assets: { total: number; dueVerification: number; byCondition: Record<string, number> };
  recoveries: { count: number; totalPaise: number };
}
export interface QualitySummary {
  inspections: { passRatePct: number | null; openFails: number; awaitingSignoff: number };
  snags: { open: number; overdue: number };
  dlpTickets: { open: number; overdue: number };
  warranties: { expiring: number; alertDays: number };
}
export interface SalesSummary {
  leads: { open: number };
  followUps: { overdue: number; dueToday: number };
  quotes: { sentOpen: number; sentOpenValuePaise: number; awaitingApproval: number };
  conversionBps: number | null;
  bookings: { thisMonth: number; thisMonthValuePaise: number; expiredHolds: number };
  receivables: { totalPaise: number; d90_plus: number };
}
export interface JvSummary {
  parcels: { total: number; active: number };
  tranchesDue30: { count: number; amountPaise: number };
  tranchesOverdue: { count: number; amountPaise: number };
  approvals: { pending: number; expiring: number; expired: number };
}

export interface ModuleSummaries {
  contracts?: ContractsSummary;
  dpr?: DprSummary;
  inventory?: InventorySummary;
  quality?: QualitySummary;
  sales?: SalesSummary;
  jv?: JvSummary;
}

const ENDPOINTS = [
  ['contracts', '/api/contracts/summary'],
  ['dpr', '/api/dpr/summary'],
  ['inventory', '/api/inventory/summary'],
  ['quality', '/api/quality/summary'],
  ['sales', '/api/sales/summary'],
  ['jv', '/api/jv/summary'],
] as const satisfies ReadonlyArray<readonly [keyof ModuleSummaries, string]>;

/** Every module summary the user may read; `loading` until all have answered (or failed). */
export function useModuleSummaries(enabled = true): { data: ModuleSummaries; loading: boolean } {
  const me = useMe();
  const actor = me.data;
  const allowed = enabled && !me.error && !!actor?.active && actor.role !== 'supervisor';
  const results = useQueries({
    queries: ENDPOINTS.map(([key, path]) => ({
      queryKey: ['module-summary', key, actor?.id, actor?.role],
      queryFn: ({ signal }: { signal: AbortSignal }) => api<unknown>(path, { signal }),
      retry: false,
      staleTime: 60_000,
      refetchOnWindowFocus: 'always' as const,
      gcTime: 0,
      enabled: allowed,
    })),
  });
  const data: ModuleSummaries = {};
  ENDPOINTS.forEach(([key], i) => {
    const r = results[i]!;
    if (allowed && r.isSuccess) (data as Record<string, unknown>)[key] = r.data;
  });
  return { data, loading: allowed && results.some((r) => r.isPending) };
}

interface Fig {
  label: string;
  value: string;
  tone?: 'red' | 'amber';
}
export interface ModuleTile {
  key: keyof ModuleSummaries;
  title: string;
  icon: LucideIcon;
  to: string;
  figures: Fig[];
}

const n = (v: number) => v.toLocaleString('en-IN');
const warn = (v: number, tone: 'red' | 'amber' = 'amber') => (v > 0 ? tone : undefined);

/**
 * Four headline figures per module, each module linking to its main list. A summary of an
 * unexpected shape (an older or newer API) leaves its tile out rather than breaking the page.
 */
export function moduleTiles(s: ModuleSummaries): ModuleTile[] {
  const out: ModuleTile[] = [];
  const tile = (build: () => ModuleTile) => {
    try {
      const t = build();
      if (t.figures.every((f) => !f.value.includes('NaN') && !f.value.includes('undefined'))) out.push(t);
    } catch {
      // Shape not as expected: leave the module out.
    }
  };
  if (s.contracts) {
    const c = s.contracts;
    tile(() => ({
      key: 'contracts',
      title: 'Contracts',
      icon: FileSignature,
      to: '/work-orders',
      figures: [
        { label: 'Active work orders', value: `${n(c.workOrders.active)} · ${compactRupees(c.workOrders.activeValuePaise)}` },
        { label: 'RA bills pending', value: `${n(c.raBills.pending)} · ${compactRupees(c.raBills.pendingTotalPaise)}`, tone: warn(c.raBills.pending) },
        { label: 'Retention held', value: compactRupees(c.retentionHeldPaise) },
        { label: 'Measurements to verify', value: n(c.measurements.awaitingVerification), tone: warn(c.measurements.awaitingVerification) },
      ],
    }));
  }
  if (s.dpr) {
    const d = s.dpr;
    tile(() => ({
      key: 'dpr',
      title: 'Daily progress',
      icon: NotebookPen,
      to: '/dpr',
      figures: [
        { label: 'Reports today', value: `${n(d.submittedToday)} of ${n(d.activeProjects)} sites`, tone: warn(d.missingToday) },
        { label: 'Awaiting review', value: n(d.awaitingReview) },
        { label: 'Open blockers', value: n(d.openBlockers), tone: warn(d.openBlockers, 'red') },
        { label: 'Material variances, 7 days', value: n(d.variances7Days), tone: warn(d.variances7Days) },
      ],
    }));
  }
  if (s.inventory) {
    const i = s.inventory;
    tile(() => ({
      key: 'inventory',
      title: 'Stores',
      icon: Warehouse,
      to: '/stock-control',
      figures: [
        { label: 'Stock at sites', value: compactRupees(i.stockValuePaise) },
        { label: 'Audit variances open', value: n(i.audits.withVariance), tone: warn(i.audits.withVariance) },
        { label: 'Wastage this month', value: `${n(i.wastageMtd.count)} · ${compactRupees(i.wastageMtd.valuePaise)}`, tone: warn(i.wastageMtd.count) },
        { label: 'Assets due a check', value: `${n(i.assets.dueVerification)} of ${n(i.assets.total)}`, tone: warn(i.assets.dueVerification) },
      ],
    }));
  }
  if (s.quality) {
    const q = s.quality;
    tile(() => ({
      key: 'quality',
      title: 'Quality',
      icon: ShieldCheck,
      to: '/quality',
      figures: [
        { label: 'Inspection pass rate', value: q.inspections.passRatePct == null ? '—' : `${q.inspections.passRatePct.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%` },
        { label: 'Failed, not cleared', value: n(q.inspections.openFails), tone: warn(q.inspections.openFails, 'red') },
        { label: 'Open snags', value: n(q.snags.open), tone: warn(q.snags.overdue) },
        { label: 'DLP tickets open', value: n(q.dlpTickets.open), tone: warn(q.dlpTickets.overdue, 'red') },
      ],
    }));
  }
  if (s.sales) {
    const x = s.sales;
    tile(() => ({
      key: 'sales',
      title: 'Sales',
      icon: Target,
      to: '/leads',
      figures: [
        { label: 'Open leads', value: n(x.leads.open) },
        { label: 'Follow-ups overdue', value: n(x.followUps.overdue), tone: warn(x.followUps.overdue, 'red') },
        { label: 'Quotes out', value: `${n(x.quotes.sentOpen)} · ${compactRupees(x.quotes.sentOpenValuePaise)}` },
        { label: 'Bookings this month', value: `${n(x.bookings.thisMonth)} · ${compactRupees(x.bookings.thisMonthValuePaise)}` },
      ],
    }));
  }
  if (s.jv) {
    const j = s.jv;
    tile(() => ({
      key: 'jv',
      title: 'JV land',
      icon: LandPlot,
      to: '/jv',
      figures: [
        { label: 'Active parcels', value: `${n(j.parcels.active)} of ${n(j.parcels.total)}` },
        { label: 'Tranches due, 30 days', value: `${n(j.tranchesDue30.count)} · ${compactRupees(j.tranchesDue30.amountPaise)}` },
        { label: 'Tranches overdue', value: `${n(j.tranchesOverdue.count)} · ${compactRupees(j.tranchesOverdue.amountPaise)}`, tone: warn(j.tranchesOverdue.count, 'red') },
        { label: 'Approvals expiring', value: n(j.approvals.expiring + j.approvals.expired), tone: warn(j.approvals.expired, 'red') ?? warn(j.approvals.expiring) },
      ],
    }));
  }
  return out;
}

/** One card of module tiles (Analytics and the dashboard); nothing when no module answered. */
export function ModuleTilesCard({ summaries, loading, title = 'Across the business', description = 'Headline figures from contracts, site, stores, quality, sales and JV land.' }: { summaries: ModuleSummaries; loading: boolean; title?: string; description?: string }) {
  const tiles = moduleTiles(summaries);
  if (!loading && tiles.length === 0) return null;
  return (
    <Card title={title} description={description} actions={<Blocks className="size-4 text-slate-400" aria-hidden="true" />} aria-label={title}>
      {loading && tiles.length === 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((k) => (
            <Skeleton key={k} className="h-28 w-full" />
          ))}
        </div>
      ) : (
        <div className={cn('grid gap-3 sm:grid-cols-2', tiles.length >= 3 && 'xl:grid-cols-3')}>
          {tiles.map((t) => (
            <Link key={t.key} to={t.to} className="group rounded-lg border border-slate-200 p-3.5 transition-colors hover:border-slate-300 hover:bg-slate-50" aria-label={`${t.title}: open`}>
              <p className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-900">
                <t.icon className="size-4 text-slate-500" aria-hidden="true" />
                <span className="flex-1">{t.title}</span>
                <ChevronRight className="size-4 text-slate-300 group-hover:text-slate-500" aria-hidden="true" />
              </p>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
                {t.figures.map((f) => (
                  <div key={f.label} className="min-w-0">
                    <dt className="truncate text-micro text-slate-500" title={f.label}>
                      {f.label}
                    </dt>
                    <dd className={cn('text-sm font-semibold tabular-nums', f.tone === 'red' ? 'text-red-700' : f.tone === 'amber' ? 'text-amber-700' : 'text-slate-900')}>{f.value}</dd>
                  </div>
                ))}
              </dl>
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}
