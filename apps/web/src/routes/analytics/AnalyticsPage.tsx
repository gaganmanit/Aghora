import { BUDGET_HEAD_LABEL, can, dateSchema, formatINR, fyOf, fyRange } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight, BadgePercent, ClipboardCheck, Info, Pencil, Scale, Siren, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { CashBreakdown } from './CashBreakdown';
import { useMe } from '../../auth';
import { bpsPct, ColumnChart, compactRupees, Legend, Meter, useSearchParam } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Card, cn, EmptyState, formatDate, formatRupees, Input, PageHeader, Select, Skeleton, StatCard } from '../../components/ui';
import { useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { BudgetDialog, CashPosition, CostOutlook, ForecastChart, ModuleTiles, monthRows } from './parts';
import type { Analytics, BudgetRow } from './types';

type Preset = 'fy' | 'last-fy' | 'quarter' | '6m' | 'custom';

const plusMonths = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n, 1);
  return d.toISOString().slice(0, 10);
};

/** 2026-11 → Nov 2026 */
const monthLabel = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

function range(p: Preset, custom: { from: string; to: string }) {
  const today = todayIst();
  const fy = fyOf(today);
  if (p === 'fy') return { from: fyRange(fy).from, to: today };
  if (p === 'last-fy') {
    const prev = fyRange(fyOf(plusMonths(fyRange(fy).from, -1)));
    return { from: prev.from, to: prev.to };
  }
  if (p === 'quarter') return { from: plusMonths(today, -2), to: today };
  if (p === '6m') return { from: plusMonths(today, -5), to: today };
  return custom;
}

const SERIES = [
  { key: 'inflow', label: 'Money in', colour: 'bg-emerald-500' },
  { key: 'outflow', label: 'Money out', colour: 'bg-rose-400' },
];

function BudgetTable({ rows, canEdit, onEdit }: { rows: BudgetRow[]; canEdit: boolean; onEdit: (r: BudgetRow) => void }) {
  if (rows.length === 0) return <EmptyState compact icon={Scale} title="No projects" />;
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((p) => {
        const pct = p.budgetPaise > 0 ? Math.round((p.actualPaise / p.budgetPaise) * 100) : null;
        return (
          <li key={p.projectId} className="px-4 py-4 md:px-5">
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {p.projectCode} · {p.projectName}
                </p>
                <p className="text-label text-slate-500">
                  Spent {formatRupees(p.actualPaise)}
                  {p.hasBudget ? ` of ${formatRupees(p.budgetPaise)}` : ' · no budget set'}
                  {p.revenuePaise > 0 && ` · billed ${formatRupees(p.revenuePaise)}`}
                </p>
              </div>
              {pct !== null && (
                <Badge tone={pct > 100 ? 'red' : pct > 85 ? 'amber' : 'green'} dot>
                  {pct}% used
                </Badge>
              )}
              {canEdit && (
                <Button size="sm" variant={p.hasBudget ? 'ghost' : 'secondary'} icon={Pencil} onClick={() => onEdit(p)}>
                  {p.hasBudget ? 'Edit budget' : 'Set budget'}
                </Button>
              )}
            </div>
            <CostOutlook row={p} className="mb-2 rounded-lg bg-slate-50 px-3 py-2.5" />
            <CashPosition row={p} className="mb-4 rounded-lg border border-slate-100 px-3 py-2.5" />
            <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
              {p.heads.map((h) => {
                const over = h.budgetPaise > 0 && h.actualPaise > h.budgetPaise;
                return (
                  <div key={h.head}>
                    <div className="mb-1 flex items-baseline justify-between gap-2 text-label">
                      <span className="font-medium text-slate-700">{BUDGET_HEAD_LABEL[h.head]}</span>
                      <span className={cn('tabular-nums', over ? 'font-semibold text-red-700' : 'text-slate-500')}>
                        {compactRupees(h.actualPaise)}
                        <span className="text-slate-400"> / {h.budgetPaise > 0 ? compactRupees(h.budgetPaise) : '—'}</span>
                      </span>
                    </div>
                    <Meter value={h.actualPaise} max={h.budgetPaise || Math.max(h.actualPaise, 1)} tone={h.budgetPaise > 0 ? (h.actualPaise / h.budgetPaise > 0.85 ? 'amber' : 'blue') : 'slate'} label={`${BUDGET_HEAD_LABEL[h.head]} spent against budget`} />
                    {!!h.committedPaise && <p className="mt-1 text-label text-slate-500">Committed {compactRupees(h.committedPaise)} more</p>}
                  </div>
                );
              })}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Row({ label, value, to, tone }: { label: string; value: string | number; to?: string; tone?: 'red' | 'amber' }) {
  const inner = (
    <>
      <span className="text-sm text-slate-600">{label}</span>
      <span className={cn('text-sm font-semibold tabular-nums', tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-800' : 'text-slate-900')}>{value}</span>
    </>
  );
  return to ? (
    <Link to={to} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-slate-50 md:px-5">
      {inner}
    </Link>
  ) : (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5 md:px-5">{inner}</div>
  );
}

/** M13 analytics: cash in and out, a 12-week forecast, budget vs actual, GST, approvals and governance. */
/** Tile figures: exact rupees, or crores to two places once a figure reaches ₹1 Cr so it fits the tile. */
function kpiRupees(paise: number): string {
  const r = Math.abs(paise) / 100;
  return r >= 1e7 ? `${paise < 0 ? '−' : ''}₹${(r / 1e7).toFixed(2)} Cr` : formatRupees(paise);
}

export function AnalyticsPage() {
  const me = useMe().data;
  const projects = useProjects().data ?? [];
  const projectParam = useSearchParam('projectId');
  const fromParam = useSearchParam('from');
  const toParam = useSearchParam('to');
  const validRange = !!fromParam && !!toParam && dateSchema.safeParse(fromParam).success && dateSchema.safeParse(toParam).success && fromParam <= toParam;
  const source = { projectParam, fromParam, toParam };
  const linkedDates = { from: validRange ? fromParam : fyRange(fyOf(todayIst())).from, to: validRange ? toParam : todayIst() };
  const [savedFilters, setFilters] = useState(() => ({
    source, projectId: projectParam ?? '', preset: (validRange ? 'custom' : 'fy') as Preset, custom: linkedDates,
  }));
  let filters = savedFilters;
  const projectChanged = source.projectParam !== savedFilters.source.projectParam;
  const datesChanged = source.fromParam !== savedFilters.source.fromParam || source.toParam !== savedFilters.source.toParam;
  if (projectChanged || datesChanged) {
    // Apply a new deep link before reading its financial query. Unchanged URL fields preserve manual selections.
    filters = {
      ...savedFilters, source,
      ...(projectChanged ? { projectId: projectParam ?? '' } : {}),
      ...(datesChanged ? { preset: (validRange ? 'custom' : 'fy') as Preset, custom: linkedDates } : {}),
    };
    setFilters(filters);
  }
  const { projectId, preset, custom } = filters;
  const setProjectId = (value: string) => setFilters(current => ({ ...current, projectId: value }));
  const setPreset = (value: Preset) => setFilters(current => ({ ...current, preset: value }));
  const setCustom = (update: (current: { from: string; to: string }) => { from: string; to: string }) =>
    setFilters(current => ({ ...current, custom: update(current.custom) }));
  const [editing, setEditing] = useState<BudgetRow | null>(null);
  const r = range(preset, custom);
  const qs = new URLSearchParams({ from: r.from, to: r.to, ...(projectId ? { projectId } : {}) });
  const q = useQuery({ queryKey: ['analytics', qs.toString()], queryFn: () => api<Analytics>(`/api/analytics?${qs}`) });
  const scope = q.data?.forecast.scope;
  const mismatch = scope && (scope.kind !== (projectId ? 'project' : 'company') || scope.projectId !== (projectId || null));
  const error = mismatch ? new ApiError(409, 'CASH_SCOPE_CHANGED', 'The forecast does not match the selected project. Refresh analytics.') : q.error;
  const a = error ? undefined : q.data;
  const openingLabel = scope?.kind === 'project' ? 'Project net cash' : projectId ? 'Company cash & bank' : 'Cash & bank today';
  const loading = q.isPending;
  const canBudget = !!me && can(me.role, 'budgets.manage');
  const net = a ? a.cashflow.inflowPaise - a.cashflow.outflowPaise : 0;
  const PATH = (p: string): string => p;

  return (
    <div>
      <PageHeader
        title="Analytics"
        description={a ? `${formatDate(a.from)} to ${formatDate(a.to)}${projectId ? ` · ${projects.find((p) => p.id === projectId)?.name ?? ''}` : ' · all projects'}` : 'Cash, budgets, GST and work in progress at a glance.'}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Project" wrapperClassName="w-52" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} {p.name}
                </option>
              ))}
            </Select>
            <Select aria-label="Period" wrapperClassName="w-44" value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
              <option value="fy">This financial year</option>
              <option value="last-fy">Last financial year</option>
              <option value="quarter">Last 3 months</option>
              <option value="6m">Last 6 months</option>
              <option value="custom">Custom dates</option>
            </Select>
            {preset === 'custom' && (
              <>
                <Input type="date" aria-label="From" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className="w-40" />
                <Input type="date" aria-label="To" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className="w-40" />
              </>
            )}
          </div>
        }
      />
      {error ? (
        <div className="space-y-3">
          <ErrorBanner error={error} />
          <Button variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}>Retry analytics</Button>
        </div>
      ) : <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-5">
          <StatCard label="Money in" value={kpiRupees(a?.cashflow.inflowPaise ?? 0)} sub="Receipts into cash and bank" icon={ArrowDownLeft} tone="green" loading={loading} />
          <StatCard label="Money out" value={kpiRupees(a?.cashflow.outflowPaise ?? 0)} sub="Payments from cash and bank" icon={ArrowUpRight} tone="red" loading={loading} />
          <StatCard label="Net cash flow" value={kpiRupees(net)} sub={net >= 0 ? 'More in than out' : 'More out than in'} icon={net >= 0 ? TrendingUp : TrendingDown} tone={net >= 0 ? 'green' : 'amber'} loading={loading} />
          <StatCard label={openingLabel} value={kpiRupees(a?.forecast.openingPaise ?? 0)} sub={a ? `Lowest weekly close · ${compactRupees(a.forecast.lowestClosingPaise)}` : undefined} icon={Wallet} tone="blue" loading={loading} />
          <StatCard
            label="Pending approvals"
            value={a?.approvals.count ?? 0}
            sub={a ? `${formatRupees(a.approvals.valuePaise)} waiting` : undefined}
            icon={ClipboardCheck}
            tone="violet"
            to="/approvals"
            loading={loading}
            className="col-span-2 xl:col-span-1"
          />
        </div>

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <Card title="Money in and out by month" description={<Legend series={SERIES} />}>
            {loading || !a ? <Skeleton className="h-[240px] w-full" /> : <ColumnChart title="Money in and out by month" rows={monthRows(a)} series={SERIES} />}
          </Card>
          <Card
            title="Cash forecast, next 12 weeks"
            description={scope?.kind === 'project'
              ? 'Net cash assigned to this project through today, plus dated entries and estimates. Shared amounts without a clear project are excluded.'
              : scope ? 'Cash and bank through today, plus future posted entries and estimates for outstanding invoices, bills, orders and wages.'
              : projectId ? 'The opening balance covers the company. Expected movements reflect the selected project.'
              : 'Opening cash, outstanding invoices, bills, orders and wages.'}
          >
            {loading || !a ? (
              <Skeleton className="h-[240px] w-full" />
            ) : (
              <>
                <ForecastChart weeks={a.forecast.weeks} opening={a.forecast.openingPaise} openingLabel={openingLabel} />
                <CashBreakdown key={qs.toString() + a.today} forecast={a.forecast} />
                <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 text-sm">
                  <div>
                    <dt className="text-label text-slate-500">Overdue from clients</dt>
                    <dd className="wrap-anywhere font-semibold text-slate-900 tabular-nums">{formatINR(a.forecast.overdueReceivablesPaise)}</dd>
                  </div>
                  <div>
                    <dt className="text-label text-slate-500">Overdue to suppliers</dt>
                    <dd className="wrap-anywhere font-semibold text-slate-900 tabular-nums">{formatINR(a.forecast.overduePayablesPaise)}</dd>
                  </div>
                </dl>
              </>
            )}
          </Card>
        </div>

        {a && a.forecast.upcoming.length > 0 && (
          <Card title="Cash movements over the next 30 days" description="Overdue estimates first, followed by dated receipts and payments." flush>
            <ul className="divide-y divide-slate-100">
              {a.forecast.upcoming.slice(0, 8).map((f, i) => {
                const overdue = f.basis !== 'posted' && f.due < a.today;
                const timing = f.basis === 'posted' ? 'Posted for' : overdue ? 'Overdue since' : f.basis === 'estimate' ? 'Estimated for' : 'Due';
                const body = (
                  <>
                    <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', f.kind === 'receipt' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600')}>
                      {f.kind === 'receipt' ? <ArrowDownLeft className="size-4" aria-hidden="true" /> : <ArrowUpRight className="size-4" aria-hidden="true" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-900">{f.party}</span>
                      <span className="block wrap-anywhere text-label text-slate-500">
                        {f.source} {f.ref}
                      </span>
                    </span>
                    <span className="max-w-[52%] text-right wrap-anywhere">
                      <span className={cn('block text-sm font-semibold tabular-nums', f.kind === 'receipt' ? 'text-emerald-700' : 'text-slate-900')}>{formatINR(f.paise)}</span>
                      <span className={cn('block text-micro', overdue ? 'font-semibold text-red-700' : 'text-slate-500')}>{timing} {formatDate(f.due)}</span>
                    </span>
                  </>
                );
                return (
                  <li key={i}>
                    {f.link ? (
                      <Link to={PATH(f.link)} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 md:px-5">
                        {body}
                      </Link>
                    ) : (
                      <div className="flex items-center gap-3 px-4 py-2.5 md:px-5">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        <Card title="Budget against actual" description="Project to date, by cost head. Posted wastage is shown separately. Credits reduce recorded costs." flush>
          {loading || !a ? (
            <div className="space-y-3 p-5">
              <Skeleton className="h-5 w-1/3" />
              <Skeleton className="h-2 w-full" />
              <Skeleton className="h-2 w-2/3" />
            </div>
          ) : (
            <BudgetTable rows={a.budgets} canEdit={canBudget} onEdit={setEditing} />
          )}
        </Card>

        <div className="grid items-start gap-5 lg:grid-cols-3">
          <Card title={`GST · ${a ? monthLabel(a.gst.period) : ''}`} description="The return month: the last finished month in the period." flush actions={<BadgePercent className="size-4 text-slate-400" aria-hidden="true" />}>
            {a ? (
              <div className="divide-y divide-slate-100">
                <Row label="Output GST" value={formatRupees(a.gst.outputTaxPaise)} />
                <Row label="Input tax credit" value={formatRupees(a.gst.inputTaxPaise)} />
                <Row label="Net payable" value={formatRupees(a.gst.netPayablePaise)} />
                <Row label="ITC at risk (2B)" value={formatRupees(a.gst.reconciliation.itcAtRiskPaise)} tone={a.gst.reconciliation.itcAtRiskPaise > 0 ? 'red' : undefined} to="/gst" />
                <Row label="2B match rate" value={bpsPct(a.gst.reconciliation.matchRateBps, 1)} to="/gst" />
              </div>
            ) : (
              <Skeleton className="m-5 h-32" />
            )}
          </Card>
          <Card title="Waiting for approval" description="Documents you can see, by type." flush actions={<ClipboardCheck className="size-4 text-slate-400" aria-hidden="true" />}>
            {a && a.approvals.byType.length === 0 && <EmptyState compact title="Nothing waiting" description="Every document has been dealt with." />}
            {a && a.approvals.byType.length > 0 && (
              <div className="divide-y divide-slate-100">
                {a.approvals.byType.map((t) => (
                  <Row key={t.docType} label={`${t.label} · ${t.count}${t.oldestDays > 0 ? ` · oldest ${t.oldestDays}d` : ''}`} value={formatRupees(t.valuePaise)} tone={t.oldestDays > 3 ? 'amber' : undefined} to="/approvals" />
                ))}
              </div>
            )}
            {!a && <Skeleton className="m-5 h-32" />}
          </Card>
          <Card title="Governance" description="What needs attention outside the books." flush actions={<Siren className="size-4 text-slate-400" aria-hidden="true" />}>
            {a ? (
              <div className="divide-y divide-slate-100">
                <Row label={`Open escalations (L1 ${a.governance.escalations.byLevel[0]} · L2 ${a.governance.escalations.byLevel[1]} · L3 ${a.governance.escalations.byLevel[2]})`} value={a.governance.escalations.open} tone={a.governance.escalations.byLevel[2] > 0 ? 'red' : undefined} to="/escalations" />
                <Row label="Documents expiring in 30 days" value={a.governance.documents.expiringSoon} tone={a.governance.documents.expiringSoon > 0 ? 'amber' : undefined} to="/documents" />
                <Row label="Documents expired" value={a.governance.documents.expired} tone={a.governance.documents.expired > 0 ? 'red' : undefined} to="/documents" />
                <Row label={`Bank lines to reconcile (${compactRupees(a.governance.bank.unreconciledPaise)})`} value={a.governance.bank.unreconciledLines} to="/bank-reco" />
              </div>
            ) : (
              <Skeleton className="m-5 h-32" />
            )}
          </Card>
        </div>

        <ModuleTiles />
        <p className="flex items-center gap-1.5 text-label text-slate-400">
          <Info className="size-3.5" aria-hidden="true" />
          Figures use approved entries. Estimates include the remaining value of open purchase orders.
        </p>
      </div>}
      {editing && !error && <BudgetDialog row={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}
