import { can, type Role } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import {
  AlarmClock,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BadgePercent,
  BadgeCheck,
  CalendarClock,
  ChevronRight,
  CircleCheckBig,
  ClipboardCheck,
  ClipboardList,
  FileWarning,
  KeyRound,
  LandPlot,
  ListChecks,
  NotebookPen,
  PhoneCall,
  ShieldX,
  Calculator,
  ClipboardPen,
  Drill,
  Building2,
  HardHat,
  PackageCheck,
  PackageOpen,
  ReceiptIndianRupee,
  ShieldAlert,
  ShoppingCart,
  Siren,
  Store,
  Truck,
  Wallet,
  Warehouse,
} from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { useMe, type SessionUser } from '../auth';
import { bpsPct, compactRupees, Meter, monthLabel, Sparkline } from '../components/charts';
import { inboxAmountPaise, inboxQuery } from '../components/WorkflowActions';
import { Badge, buttonClass, Card, cn, EmptyState, formatDateShort, formatRupees, Select, Skeleton, StatCard, useIsMobile } from '../components/ui';
import { useProjects } from '../masterData';
import { ActionList, Greeting, ListSkeleton, partOfDay, viewAll } from '../routes/dashboard';
import type { DmsTree } from '../routes/documents/types';
import type { GstMonth } from '../routes/gst/types';
import { LABOUR_PATH } from '../routes/labour/types';
import { INDENT_LISTS_KEY, PO_LISTS_KEY, STOCK_KEY, type IndentSummary, type PoSummary, type StockBalance } from '../routes/purchase/types';
import { todayIst } from '../workflow';
import { ModuleTilesCard, useModuleSummaries, type ModuleSummaries } from './modules';
import { SUMMARY_KEY, type DashboardSummary, type Figure, type ProcurementSummary } from './types';

/*
 * Design 1, "Procurement control" (pass 01). Built from the synthesis in
 * docs/research/dashboards/pass-01.md: attention-required block (Zoho Procurement, Zoho
 * Inventory, Oracle EBS), request-to-PO pipeline strip (Zoho Creator), vendor performance
 * with top 5 of N and an OTIF exception list (Infor LN, Dynamics 365, Odoo), deliveries due
 * in 7 and 15 days and overdue (Oracle EBS), PO value with a six-month sparkline (Infor LN),
 * site stock with a site selector (Infor M3), payables ageing in fixed buckets (Zoho
 * Procurement) and a role-aware arrangement.
 */

type Tone = 'red' | 'amber' | 'blue' | 'violet';

interface AttentionItem {
  key: string;
  icon: LucideIcon;
  label: string;
  detail: string;
  count: number;
  tone: Tone;
  to: string;
  tab?: string;
}

const TONE_CHIP: Record<Tone, string> = {
  red: 'bg-red-50 text-red-600 ring-red-100',
  amber: 'bg-amber-50 text-amber-700 ring-amber-100',
  blue: 'bg-blue-50 text-blue-600 ring-blue-100',
  violet: 'bg-violet-50 text-violet-600 ring-violet-100',
};
const TONE_ORDER: Record<Tone, number> = { red: 0, amber: 1, violet: 2, blue: 3 };

/** Section routes are typed as plain strings; a link with search params needs one too. */
const STOCK_PATH: string = '/stock';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const deliveryValue = (f: Figure) => f.remainingPaise ?? f.valuePaise;
const deliveryAmount = (f: Figure) => `${formatRupees(deliveryValue(f))} ${f.remainingPaise === undefined ? 'original order value' : 'remaining to receive'}`;
const money = (f: Figure) => (f.valuePaise > 0 ? formatRupees(f.valuePaise) : '');

/** The month before today's, as YYYY-MM: the GST return month being worked on. */
function lastMonth(): string {
  const [y, m] = todayIst().split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Everything late or waiting, most urgent first; only non-zero lines are shown. */
function attentionItems(
  role: Role,
  p: ProcurementSummary,
  extra: { approvals?: number; approvalsPaise?: number; itcAtRiskPaise?: number; itcIssues?: number; gstPeriod: string; escalations?: number; topLevel?: number; docsExpired?: number; docsExpiring?: number; modules?: ModuleSummaries },
): AttentionItem[] {
  const out: AttentionItem[] = [];
  const add = (i: AttentionItem) => i.count > 0 && out.push(i);
  if (extra.approvals !== undefined)
    add({ key: 'approvals', icon: ClipboardCheck, label: 'Waiting for your approval', detail: extra.approvalsPaise ? formatRupees(extra.approvalsPaise) : 'Across every kind of document', count: extra.approvals, tone: 'violet', to: '/approvals' });
  add({ key: 'overdue', icon: AlarmClock, label: 'Deliveries overdue', detail: `${deliveryAmount(p.overduePos)} past the expected date`, count: p.overduePos.count, tone: 'red', to: '/purchase-orders', tab: 'overdue' });
  add({ key: 'bills-overdue', icon: ReceiptIndianRupee, label: 'Supplier bills overdue', detail: `${formatRupees(p.billsOverdue.valuePaise)} past the due date`, count: p.billsOverdue.count, tone: 'red', to: '/bills' });
  if (extra.topLevel)
    add({ key: 'l3', icon: Siren, label: 'Escalated to level 3', detail: 'Needs the owner', count: extra.topLevel, tone: 'red', to: '/escalations' });
  add({ key: 'awaiting', icon: ShoppingCart, label: 'Purchase orders awaiting approval', detail: money(p.pipeline.awaitingApproval), count: p.pipeline.awaitingApproval.count, tone: 'amber', to: '/purchase-orders', tab: 'awaiting' });
  add({ key: 'due7', icon: Truck, label: 'Deliveries due this week', detail: deliveryAmount(p.dueThisWeek), count: p.dueThisWeek.count, tone: 'blue', to: '/purchase-orders', tab: 'issued' });
  add({ key: 'bills-due', icon: CalendarClock, label: 'Bills due in 7 days', detail: formatRupees(p.billsDueNext7.valuePaise), count: p.billsDueNext7.count, tone: 'amber', to: '/bills' });
  add({ key: 'low', icon: PackageOpen, label: 'Items below reorder level', detail: 'At site stores', count: p.lowStockCount, tone: 'amber', to: '/stock', tab: 'low' });
  add({ key: 'indents', icon: ClipboardList, label: 'Indents to approve', detail: 'Site requests for material', count: p.pendingIndents, tone: 'blue', to: '/indents', tab: 'submitted' });
  add({ key: 'not-ordered', icon: ShoppingCart, label: 'Approved indents with quantity to order', detail: 'Raise a purchase order', count: p.pipeline.approvedNotOrdered, tone: 'blue', to: '/indents', tab: 'approved' });
  if (extra.itcAtRiskPaise && extra.itcAtRiskPaise > 0)
    add({ key: 'itc', icon: BadgePercent, label: 'ITC at risk in GSTR-2B', detail: `${formatRupees(extra.itcAtRiskPaise)} of ITC, ${monthLabel(extra.gstPeriod)} return`, count: Math.max(extra.itcIssues ?? 1, 1), tone: 'amber', to: '/gst' });
  if (can(role, 'vendors.verify'))
    add({ key: 'vendors', icon: ShieldAlert, label: 'Vendors not verified', detail: 'GSTIN, PAN and bank to check', count: p.unverifiedVendors, tone: 'blue', to: '/vendors' });
  if (extra.escalations !== undefined)
    add({ key: 'esc', icon: Siren, label: 'Open escalations', detail: 'Past their time limit', count: extra.escalations - (extra.topLevel ?? 0), tone: 'amber', to: '/escalations' });
  if (extra.docsExpired !== undefined)
    add({ key: 'docs-expired', icon: FileWarning, label: 'Documents expired', detail: 'Licences, insurance, certificates', count: extra.docsExpired, tone: 'red', to: '/documents' });
  if (extra.docsExpiring !== undefined)
    add({ key: 'docs-expiring', icon: FileWarning, label: 'Documents expiring in 30 days', detail: 'Renew before they lapse', count: extra.docsExpiring, tone: 'amber', to: '/documents' });
  for (const i of moduleAttention(extra.modules ?? {}, extra.approvals !== undefined)) add(i);
  return out.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/**
 * Lines from the other modules' summaries (contracts, site, stores, quality, sales, JV land).
 * Documents waiting for an approval are already in "Waiting for your approval" for approvers,
 * so RA bills and stock audits awaiting approval are listed only for the other office roles.
 */
function moduleAttention(m: ModuleSummaries, hasApprovalsLine: boolean): AttentionItem[] {
  const out: AttentionItem[] = [];
  const safe = (f: () => AttentionItem | null) => {
    try {
      const i = f();
      if (i && Number.isFinite(i.count)) out.push(i);
    } catch {
      // A summary of another shape: leave the line out.
    }
  };
  const { contracts, dpr, inventory, quality, sales, jv } = m;
  if (quality) {
    safe(() => ({ key: 'qa-fails', icon: ShieldX, label: 'Failed inspections not cleared', detail: 'Billing of the milestone waits for a re-inspection', count: quality.inspections.openFails, tone: 'red', to: '/quality' }));
    safe(() => ({ key: 'dlp-overdue', icon: KeyRound, label: 'Defect tickets past their fix date', detail: 'Client complaints in the defect liability period', count: quality.dlpTickets.overdue, tone: 'red', to: '/handover/tickets' }));
    safe(() => ({ key: 'snags-overdue', icon: ListChecks, label: 'Snags overdue', detail: `${quality.snags.open} open in all`, count: quality.snags.overdue, tone: 'amber', to: '/snags' }));
    safe(() => ({ key: 'warranties', icon: ClipboardPen, label: `Warranties ending in ${quality.warranties.alertDays} days`, detail: 'Claim or renew before they end', count: quality.warranties.expiring, tone: 'blue', to: '/handover/warranties' }));
  }
  if (jv) {
    safe(() => ({ key: 'jv-overdue', icon: LandPlot, label: 'JV land tranches overdue', detail: `${formatRupees(jv.tranchesOverdue.amountPaise)} to landowners`, count: jv.tranchesOverdue.count, tone: 'red', to: '/jv' }));
    safe(() => ({ key: 'jv-expired', icon: LandPlot, label: 'JV approvals expired', detail: 'RERA, diversion, permissions', count: jv.approvals.expired, tone: 'red', to: '/jv' }));
    safe(() => ({ key: 'jv-expiring', icon: LandPlot, label: 'JV approvals expiring', detail: 'Renew before they lapse', count: jv.approvals.expiring, tone: 'amber', to: '/jv' }));
  }
  if (sales) {
    safe(() => ({ key: 'followups', icon: PhoneCall, label: 'Lead follow-ups overdue', detail: sales.followUps.dueToday ? `${sales.followUps.dueToday} more due today` : 'Call back the leads', count: sales.followUps.overdue, tone: 'amber', to: '/leads/follow-ups' }));
    safe(() => ({ key: 'holds', icon: Building2, label: 'Unit holds expired', detail: 'Release the unit or take the booking', count: sales.bookings.expiredHolds, tone: 'amber', to: '/bookings' }));
  }
  if (dpr) safe(() => ({ key: 'blockers', icon: NotebookPen, label: 'Site blockers open', detail: dpr.hoursLostOpen ? `${dpr.hoursLostOpen} h of work lost so far` : 'Reported on daily reports', count: dpr.openBlockers, tone: 'amber', to: '/dpr' }));
  if (inventory) safe(() => ({ key: 'assets-due', icon: Drill, label: 'Site assets due a check-in', detail: 'Physical check with a photo', count: inventory.assets.dueVerification, tone: 'blue', to: '/assets' }));
  if (!hasApprovalsLine) {
    if (contracts) safe(() => ({ key: 'ra-pending', icon: Calculator, label: 'RA bills awaiting approval', detail: formatRupees(contracts.raBills.pendingTotalPaise), count: contracts.raBills.pending, tone: 'blue', to: '/ra-bills' }));
    if (inventory) safe(() => ({ key: 'audits-pending', icon: Warehouse, label: 'Stock audits awaiting approval', detail: `${inventory.audits.flaggedLines} lines beyond tolerance`, count: inventory.audits.awaitingApproval, tone: 'blue', to: '/stock-control/audits' }));
  }
  return out;
}

/** On a phone the first five lines show, the rest behind "Show all". */
const PHONE_LINES = 5;

function AttentionCard({ items, loading }: { items: AttentionItem[]; loading: boolean }) {
  const phone = useIsMobile();
  const [all, setAll] = useState(false);
  const shown = phone && !all ? items.slice(0, PHONE_LINES) : items;
  return (
    <Card
      title={
        <span className="inline-flex items-center gap-2">
          Attention required
          {!loading && items.length > 0 && <Badge tone={items.some((i) => i.tone === 'red') ? 'red' : 'amber'} size="sm">{items.length}</Badge>}
        </span>
      }
      description="What is late or waiting on someone. Each line opens the list behind it."
      flush
      aria-label="Attention required"
    >
      {loading ? (
        <ListSkeleton rows={4} />
      ) : items.length === 0 ? (
        <EmptyState compact icon={CircleCheckBig} title="Nothing needs attention" description="No overdue deliveries, bills or approvals right now." />
      ) : (
        <ul className="grid grid-cols-1 divide-y divide-slate-100 md:grid-cols-2 md:divide-y-0">
          {shown.map((i, n) => (
            <li key={i.key} className={cn('md:border-slate-100', n % 2 === 0 && 'md:border-r', n >= 2 && 'md:border-t')}>
              <Link
                to={i.to}
                search={(i.tab ? { tab: i.tab } : {}) as never}
                className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5"
              >
                <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset', TONE_CHIP[i.tone])}>
                  <i.icon className="size-[18px]" aria-hidden="true" strokeWidth={1.9} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-900 group-hover:text-blue-700">{i.label}</span>
                  {i.detail && <span className="block truncate text-label text-slate-500 tabular-nums">{i.detail}</span>}
                </span>
                <span className={cn('text-lg font-semibold tabular-nums', i.tone === 'red' ? 'text-red-700' : 'text-slate-900')}>{i.count}</span>
                <ChevronRight className="size-4 shrink-0 text-slate-300 group-hover:text-slate-500" aria-hidden="true" />
              </Link>
            </li>
          ))}
          {shown.length < items.length && (
            <li>
              <button type="button" onClick={() => setAll(true)} className="w-full px-4 py-3 text-left text-sm font-medium text-blue-600 hover:bg-slate-50">
                Show all {items.length}
              </button>
            </li>
          )}
        </ul>
      )}
    </Card>
  );
}

/** Indent → order → receipt, each stage a link to the list filtered to it. */
function PipelineStrip({ p, loading }: { p?: ProcurementSummary; loading: boolean }) {
  const stages: Array<{ label: string; count: number; value?: number; to: string; tab: string; tone?: 'amber' | 'emerald' }> = p
    ? [
        { label: 'Indents to approve', count: p.pipeline.requested, to: '/indents', tab: 'submitted' },
        { label: 'Approved, quantity to order', count: p.pipeline.approvedNotOrdered, to: '/indents', tab: 'approved' },
        { label: 'Orders awaiting approval', count: p.pipeline.awaitingApproval.count, value: p.pipeline.awaitingApproval.valuePaise, to: '/purchase-orders', tab: 'awaiting', tone: 'amber' },
        { label: 'Issued, not received', count: p.pipeline.issued.count, value: p.pipeline.issued.valuePaise, to: '/purchase-orders', tab: 'issued' },
        { label: 'Partly received', count: p.pipeline.partReceived.count, value: p.pipeline.partReceived.valuePaise, to: '/purchase-orders', tab: 'partial' },
        { label: 'Received this FY', count: p.pipeline.receivedThisFy.count, value: p.pipeline.receivedThisFy.valuePaise, to: '/purchase-orders', tab: 'received', tone: 'emerald' },
      ]
    : [];
  return (
    <section aria-labelledby="pipeline-title">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="pipeline-title" className="text-base font-semibold text-slate-900">
          Procurement pipeline
        </h2>
        <p className="hidden text-label text-slate-500 sm:block">From site indent to goods received</p>
      </div>
      <ol className="-mx-4 flex snap-x snap-mandatory gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:grid md:grid-cols-3 md:gap-3 md:overflow-visible md:px-0 xl:grid-cols-6">
        {loading
          ? Array.from({ length: 6 }, (_, i) => (
              <li key={i} className="min-w-[168px] snap-start rounded-xl border border-slate-200 bg-white p-3.5 shadow-card">
                <Skeleton className="h-3 w-20" />
                <Skeleton className="mt-3 h-7 w-12" />
              </li>
            ))
          : stages.map((s, i) => (
              <li key={s.label} className="relative min-w-[168px] snap-start md:min-w-0">
                <Link
                  to={s.to}
                  search={{ tab: s.tab } as never}
                  className="group flex h-full flex-col rounded-xl border border-slate-200 bg-white p-3.5 shadow-card transition-[border-color,box-shadow] hover:border-slate-300 hover:shadow-sm"
                >
                  <span className="flex items-start gap-2 text-label leading-4 font-medium text-slate-500">
                    <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600 tabular-nums">{i + 1}</span>
                    <span className="line-clamp-2 min-h-8 group-hover:text-slate-700">{s.label}</span>
                  </span>
                  <span
                    className={cn(
                      'mt-1 text-[26px] leading-8 font-semibold tracking-tight tabular-nums',
                      s.count > 0 && s.tone === 'amber' ? 'text-amber-700' : s.tone === 'emerald' ? 'text-emerald-700' : 'text-slate-900',
                    )}
                  >
                    {s.count}
                  </span>
                  <span className="mt-0.5 h-4 text-label text-slate-500 tabular-nums">{s.value !== undefined ? (s.value > 0 ? compactRupees(s.value) : '—') : ''}</span>
                </Link>
                {i < stages.length - 1 && (
                  <ArrowRight className="absolute top-1/2 -right-2.5 z-10 hidden size-4 -translate-y-1/2 rounded-full bg-slate-50 text-slate-400 xl:block" aria-hidden="true" />
                )}
              </li>
            ))}
      </ol>
    </section>
  );
}

function PoValueCard({ p, loading }: { p?: ProcurementSummary; loading: boolean }) {
  const months = p?.poValueByMonth ?? [];
  const cur = months[months.length - 1];
  const prev = months[months.length - 2];
  const delta = cur && prev && prev.valuePaise > 0 ? Math.round(((cur.valuePaise - prev.valuePaise) / prev.valuePaise) * 100) : null;
  const max = Math.max(...months.map((m) => m.valuePaise), 1);
  return (
    <Card title="Purchase orders this month" description="Value of orders raised, last six months" actions={viewAll('/purchase-orders', 'Orders')} aria-label="Purchase order value">
      {loading || !cur ? (
        <div className="space-y-3">
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-16 w-full" />
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
            <div>
              <p className="text-[28px] leading-9 font-semibold tracking-tight text-slate-900 tabular-nums">{formatRupees(cur.valuePaise)}</p>
              <p className="text-label text-slate-500">
                {plural(cur.count, 'order')} in {monthLabel(cur.month)}
              </p>
            </div>
            {delta !== null &&
              (delta === 0 ? (
                <Badge tone="slate" size="sm">
                  Same as {monthLabel(prev!.month, false)}
                </Badge>
              ) : (
                <Badge tone={delta > 0 ? 'blue' : 'slate'} size="sm">
                  {delta > 0 ? <ArrowUpRight className="size-3" aria-hidden="true" /> : <ArrowDownRight className="size-3" aria-hidden="true" />}
                  {Math.abs(delta)}% vs {monthLabel(prev!.month, false)}
                </Badge>
              ))}
          </div>
          <Sparkline values={months.map((m) => m.valuePaise)} label={`Order value over six months, ${months.map((m) => `${monthLabel(m.month, false)} ${compactRupees(m.valuePaise)}`).join(', ')}`} className="mt-4 h-12" />
          <ol className="mt-3 grid grid-cols-6 gap-1.5" aria-hidden="true">
            {months.map((m) => (
              <li key={m.month} className="text-center">
                <div className="mx-auto flex h-8 w-full items-end justify-center">
                  <div className={cn('w-full max-w-6 rounded-sm', m === cur ? 'bg-blue-500' : 'bg-slate-200')} style={{ height: `${Math.max(m.valuePaise > 0 ? 8 : 2, (m.valuePaise / max) * 100)}%` }} />
                </div>
                <p className="mt-1 text-micro font-medium text-slate-500">{monthLabel(m.month, false)}</p>
                <p className="text-micro text-slate-400 tabular-nums">{m.valuePaise ? compactRupees(m.valuePaise) : '—'}</p>
              </li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

function Tile({ label, figure, tone, to, tab }: { label: string; figure: Figure; tone: 'red' | 'amber' | 'slate'; to: string; tab: string }) {
  return (
    <Link
      to={to}
      search={{ tab } as never}
      className={cn(
        'rounded-lg border p-3 transition-colors',
        tone === 'red' && figure.count > 0 ? 'border-red-200 bg-red-50/60 hover:bg-red-50' : tone === 'amber' && figure.count > 0 ? 'border-amber-200 bg-amber-50/50 hover:bg-amber-50' : 'border-slate-200 hover:bg-slate-50',
      )}
    >
      <p className="text-label font-medium text-slate-600">{label}</p>
      <p className={cn('mt-1 text-2xl leading-8 font-semibold tabular-nums', tone === 'red' && figure.count > 0 ? 'text-red-700' : 'text-slate-900')}>{figure.count}</p>
      <p className="truncate text-label text-slate-500 tabular-nums">{compactRupees(deliveryValue(figure))}<span className="mt-0.5 block text-micro">{figure.remainingPaise === undefined ? 'Original order value' : 'Still to receive'}</span></p>
    </Link>
  );
}

function PerfRow({ label, value, bps, sub }: { label: string; value: string; bps: number | null; sub: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm text-slate-600">{label}</span>
        <span className="text-sm font-semibold text-slate-900 tabular-nums">{value}</span>
      </div>
      {bps !== null && <Meter value={bps} max={10000} tone={bps >= 8500 ? 'emerald' : bps >= 6500 ? 'amber' : 'red'} className="mt-1.5" label={`${label} ${value}`} />}
      <p className="mt-1 text-micro text-slate-400">{sub}</p>
    </div>
  );
}

function DeliveriesCard({ p, loading }: { p?: ProcurementSummary; loading: boolean }) {
  return (
    <Card title="Deliveries" description="Orders by expected date, and how vendors deliver" actions={viewAll('/deliveries', 'Received')} aria-label="Deliveries">
      {loading || !p ? (
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Tile label="Overdue" figure={p.overduePos} tone="red" to="/purchase-orders" tab="overdue" />
            <Tile label="Due in 7 days" figure={p.dueThisWeek} tone="amber" to="/purchase-orders" tab="issued" />
            <Tile label="Due in 15 days" figure={p.dueNext15} tone="slate" to="/purchase-orders" tab="issued" />
          </div>
          <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
            <PerfRow label="On time" value={bpsPct(p.delivery.onTimeBps)} bps={p.delivery.onTimeBps} sub={`${plural(p.delivery.deliveries, 'delivery', 'deliveries')} in the last 180 days, against the expected date`} />
            <PerfRow label="In full" value={bpsPct(p.delivery.inFullBps)} bps={p.delivery.inFullBps} sub={`${plural(p.delivery.closedOrders, 'closed order')}: all quantity received, nothing rejected`} />
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm text-slate-600">Average days to deliver</span>
              <span className="text-sm font-semibold text-slate-900 tabular-nums">{p.delivery.avgDaysToDeliver === null ? '—' : `${p.delivery.avgDaysToDeliver} days`}</span>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

const AGE_COLOURS = ['bg-emerald-500', 'bg-amber-300', 'bg-amber-500', 'bg-red-500'];

function PayablesCard({ s, loading }: { s?: DashboardSummary; loading: boolean }) {
  const p = s?.procurement;
  const total = p ? p.payablesAging.reduce((t, b) => t + b.paise, 0) : 0;
  return (
    <Card title="Payables ageing" description="Unpaid supplier and contractor bills, by age" actions={viewAll('/bills', 'Bills')} aria-label="Payables ageing">
      {loading || !p ? (
        <div className="space-y-3">
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-3 w-full rounded-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <>
          <p className="text-[28px] leading-9 font-semibold tracking-tight text-slate-900 tabular-nums">{formatRupees(total)}</p>
          <p className="text-label text-slate-500">{plural(p.payablesAging.reduce((t, b) => t + b.count, 0), 'open bill')}</p>
          <div className="mt-4 flex h-3 gap-0.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
            {total > 0 && p.payablesAging.map((b, i) => (b.paise > 0 ? <div key={b.label} className={AGE_COLOURS[i]} style={{ width: `${(b.paise / total) * 100}%` }} /> : null))}
          </div>
          <dl className="mt-3 divide-y divide-slate-100">
            {p.payablesAging.map((b, i) => (
              <div key={b.label} className="flex items-center gap-2 py-1.5 text-sm">
                <span className={cn('size-2.5 shrink-0 rounded-sm', AGE_COLOURS[i])} aria-hidden="true" />
                <dt className="flex-1 text-slate-600">{b.label}</dt>
                <dd className="text-label text-slate-400 tabular-nums">{b.count}</dd>
                <dd className="w-28 text-right font-medium text-slate-900 tabular-nums">{formatRupees(b.paise)}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3 text-sm">
            <div>
              <p className="text-label text-slate-500">Overdue</p>
              <p className={cn('font-semibold tabular-nums', p.billsOverdue.count ? 'text-red-700' : 'text-slate-900')}>
                {formatRupees(p.billsOverdue.valuePaise)} <span className="text-label font-normal text-slate-500">· {p.billsOverdue.count}</span>
              </p>
            </div>
            <div>
              <p className="text-label text-slate-500">Due in 7 days</p>
              <p className="font-semibold text-slate-900 tabular-nums">
                {formatRupees(p.billsDueNext7.valuePaise)} <span className="text-label font-normal text-slate-500">· {p.billsDueNext7.count}</span>
              </p>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

function VendorsCard({ p, loading }: { p?: ProcurementSummary; loading: boolean }) {
  const top = p?.topVendors;
  return (
    <Card
      title="Vendor performance"
      description={top ? `Top ${Math.min(5, top.totalVendors)} of ${top.totalVendors} vendors by order value this FY` : 'Top vendors by order value this FY'}
      actions={viewAll('/vendors', 'Vendors')}
      flush
      aria-label="Vendor performance"
    >
      {loading || !p || !top ? (
        <ListSkeleton rows={5} />
      ) : top.top.length === 0 ? (
        <EmptyState compact icon={Store} title="No orders this year" description="Vendors appear here once purchase orders are issued." />
      ) : (
        <>
          <ul className="divide-y divide-slate-100">
            {top.top.map((v, i) => (
              <li key={v.vendorId}>
                <Link to="/vendors/$id" params={{ id: v.vendorId }} className="grid grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2.5 hover:bg-slate-50 md:px-5">
                  <span className="text-label font-semibold text-slate-400 tabular-nums">{i + 1}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-slate-900">{v.name}</span>
                    <span className="mt-1 flex items-center gap-2">
                      <Meter value={v.shareBps} max={10000} className="h-1.5 flex-1" />
                      <span className="w-10 text-right text-micro text-slate-500 tabular-nums">{bpsPct(v.shareBps)}</span>
                    </span>
                  </span>
                  <span className="text-right">
                    <span className="block text-sm font-semibold text-slate-900 tabular-nums">{compactRupees(v.valuePaise)}</span>
                    <span className="block text-micro text-slate-500">{plural(v.orders, 'order')}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="border-t border-slate-200 bg-slate-50/60 px-4 py-2.5 md:px-5">
            <h3 className="text-label font-semibold text-slate-700">Not on time or in full</h3>
          </div>
          {p.vendorExceptions.length === 0 ? (
            <p className="px-4 py-4 text-sm text-slate-500 md:px-5">Every vendor delivered on time and in full.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {p.vendorExceptions.map((v) => (
                <li key={v.vendorId}>
                  <Link to="/vendors/$id" params={{ id: v.vendorId }} className="block px-4 py-2.5 hover:bg-slate-50 md:px-5">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-slate-900">{v.name}</span>
                      <span className="flex shrink-0 gap-1">
                        {v.overdueOrders > 0 && <Badge tone="red" size="sm">{v.overdueOrders} overdue</Badge>}
                        {v.lateDeliveries > 0 && <Badge tone="amber" size="sm">{v.lateDeliveries} late</Badge>}
                        {v.rejectedLines > 0 && <Badge tone="slate" size="sm">{plural(v.rejectedLines, 'line')} rejected</Badge>}
                      </span>
                    </span>
                    <span className="mt-1.5 flex items-center gap-2">
                      <Meter value={v.receivedValuePaise} max={v.orderedValuePaise} tone="emerald" className="h-1.5 flex-1" label={`${v.name} received against ordered`} />
                      <span className="text-micro text-slate-500 tabular-nums">
                        {compactRupees(v.receivedValuePaise)} of {compactRupees(v.orderedValuePaise)} received
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function StockCard({ p, loading }: { p?: ProcurementSummary; loading: boolean }) {
  const [site, setSite] = useState('');
  const sites = p ? [...new Map([...p.stockByProject, ...p.lowStock].map((s) => [s.projectId, s.projectCode])).entries()] : [];
  const low = (p?.lowStock ?? []).filter((l) => !site || l.projectId === site);
  const bySite = (p?.stockByProject ?? []).filter((s) => !site || s.projectId === site);
  const value = bySite.reduce((t, s) => t + s.valuePaise, 0);
  const max = Math.max(...(p?.stockByProject ?? []).map((s) => s.valuePaise), 1);
  return (
    <Card
      title="Site stock"
      description="Material value at site stores, and what is running low"
      actions={
        sites.length > 1 ? (
          <Select aria-label="Site" value={site} onChange={(e) => setSite(e.target.value)} wrapperClassName="w-36" className="h-8 text-sm">
            <option value="">All sites</option>
            {sites.map(([id, code]) => (
              <option key={id} value={id}>
                {code}
              </option>
            ))}
          </Select>
        ) : undefined
      }
      flush
      aria-label="Site stock"
    >
      {loading || !p ? (
        <ListSkeleton rows={4} />
      ) : (
        <>
          <div className="px-4 pt-4 md:px-5">
            <p className="text-label text-slate-500">Stock value{site ? '' : ' across sites'}</p>
            <p className="text-2xl leading-8 font-semibold tracking-tight text-slate-900 tabular-nums">{formatRupees(value)}</p>
            {!site && bySite.length > 0 && (
              <ul className="mt-3 space-y-2">
                {bySite.slice(0, 4).map((s) => (
                  <li key={s.projectId} className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-center gap-3 text-sm">
                    <span className="font-medium text-slate-700" title={s.projectName}>
                      {s.projectCode}
                    </span>
                    <Meter value={s.valuePaise} max={max} className="h-1.5" />
                    <span className="text-label text-slate-600 tabular-nums">{compactRupees(s.valuePaise)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="mt-4 flex items-center justify-between border-y border-slate-200 bg-slate-50/60 px-4 py-2.5 md:px-5">
            <h3 className="text-label font-semibold text-slate-700">Below reorder level</h3>
            <Link to={STOCK_PATH} search={{ tab: 'low' } as never} className="text-label font-medium text-blue-600 hover:text-blue-700">
              {plural(site ? low.length : p.lowStockCount, 'item')}
            </Link>
          </div>
          {low.length === 0 ? (
            <p className="px-4 py-4 text-sm text-slate-500 md:px-5">Nothing is below its reorder level.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {low.slice(0, 6).map((l) => {
                const qty = Number(l.qty);
                const reorder = Number(l.reorderLevel ?? 0);
                return (
                  <li key={`${l.projectId}:${l.itemId}`} className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-3 px-4 py-2.5 md:px-5">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-900">{l.itemName}</span>
                      <span className="block text-label text-slate-500">{l.projectCode}</span>
                    </span>
                    <span>
                      <span className="block text-right text-label text-slate-600 tabular-nums">
                        <span className={cn('font-semibold', qty <= 0 ? 'text-red-700' : 'text-amber-700')}>{qty.toLocaleString('en-IN')}</span> / {reorder.toLocaleString('en-IN')} {l.uom}
                      </span>
                      <Meter value={qty} max={reorder} tone={qty <= 0 ? 'red' : 'amber'} className="mt-1 h-1.5" />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function RecentGrnsCard({ p, loading }: { p?: ProcurementSummary; loading: boolean }) {
  return (
    <Card title="Recent deliveries" description="Goods received at site" actions={viewAll('/deliveries', 'All deliveries')} flush aria-label="Recent deliveries">
      {loading || !p ? (
        <ListSkeleton rows={5} />
      ) : p.recentGrns.length === 0 ? (
        <EmptyState compact icon={PackageCheck} title="No deliveries yet" description="Goods received notes appear here once posted." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {p.recentGrns.map((g) => (
            <li key={g.id}>
              <Link to="/deliveries/$id" params={{ id: g.id }} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 md:px-5">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
                  <PackageCheck className="size-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-900">{g.vendorName}</span>
                  <span className="block truncate text-label text-slate-500">
                    {g.docNo ?? 'Draft'} · {g.projectCode} · {formatDateShort(g.grnDate)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className="text-sm font-semibold text-slate-900 tabular-nums">{formatRupees(g.acceptedValuePaise)}</span>
                  {g.hasRejection && (
                    <Badge tone="amber" size="sm">
                      Rejection
                    </Badge>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Owner, manager and accountant. */
function OfficeView({ me }: { me: SessionUser }) {
  const approver = me.role === 'owner' || me.role === 'manager';
  const accountant = me.role === 'accountant';
  const summary = useQuery({ queryKey: SUMMARY_KEY, queryFn: () => api<DashboardSummary>('/api/dashboard/summary') });
  const inbox = useQuery({ ...inboxQuery, enabled: approver });
  const gstPeriod = lastMonth();
  const gst = useQuery({ queryKey: ['gst', 'summary', gstPeriod], queryFn: () => api<GstMonth>(`/api/gst/summary?period=${gstPeriod}`), retry: false });
  const tickets = useQuery({ queryKey: ['escalations', 'tickets', 'open'], queryFn: () => api<Array<{ level: 1 | 2 | 3 }>>('/api/escalations/tickets?status=open'), retry: false });
  const docs = useQuery({ queryKey: ['dms', 'tree'], queryFn: () => api<DmsTree>('/api/dms/tree'), retry: false });
  const modules = useModuleSummaries();
  const projects = new Map((useProjects().data ?? []).map((p) => [p.id, p.code]));
  const s = summary.data;
  const p = s?.procurement;
  const loading = summary.isPending;

  const items = p
    ? attentionItems(me.role, p, {
        approvals: approver ? inbox.data?.length : undefined,
        approvalsPaise: inbox.data && inboxAmountPaise(inbox.data),
        itcAtRiskPaise: gst.data?.reconciliation.itcAtRiskPaise,
        itcIssues: gst.data?.reconciliation.openIssues,
        gstPeriod,
        escalations: tickets.data?.length,
        topLevel: tickets.data?.filter((t) => t.level === 3).length,
        docsExpired: docs.data?.expired,
        docsExpiring: docs.data?.expiringSoon,
        modules: modules.data,
      })
    : [];

  const kpis = (
    <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
      <StatCard label="Cash & bank" value={formatRupees(s?.cashBankPaise ?? 0)} sub="Across cash and bank ledgers" icon={Wallet} tone="blue" loading={loading} to="/reports" />
      <StatCard
        label="Payables"
        value={formatRupees(s?.payablesPaise ?? 0)}
        sub={p && p.billsOverdue.count > 0 ? <span className="text-red-700">{compactRupees(p.billsOverdue.valuePaise)} overdue</span> : 'Due to suppliers & contractors'}
        icon={ArrowUpRight}
        tone="amber"
        loading={loading}
        to="/bills"
      />
      <StatCard
        label="Open purchase orders"
        value={p ? p.openPos.count : 0}
        sub={p ? `${compactRupees(deliveryValue(p.openPos))} ${p.openPos.remainingPaise === undefined ? 'original order value' : 'still to receive'}` : ''}
        icon={ShoppingCart}
        tone="violet"
        loading={loading}
        to="/purchase-orders"
      />
      <StatCard label="Stock at sites" value={formatRupees(p?.stockValuePaise ?? 0)} sub={p ? `${plural(p.stockByProject.length, 'site')} holding material` : ''} icon={Warehouse} tone="green" loading={loading} to="/stock" />
    </div>
  );

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3 md:mb-7">
        <div>
          <p className="text-label font-medium text-slate-500">{s ? `As of ${formatDateShort(s.asOf)} · FY 20${s.fy.slice(0, 2)}-${s.fy.slice(3, 5)}` : ' '}</p>
          <h1 className="mt-1 text-[22px] leading-8 font-semibold tracking-tight text-slate-900 md:text-2xl">
            {partOfDay()}, {me.name}
          </h1>
          <p className="mt-0.5 text-sm text-slate-500 md:text-[15px]">
            {loading ? 'Gathering figures…' : items.length === 0 ? 'Nothing is late or waiting on you.' : `${plural(items.length, 'thing')} need${items.length === 1 ? 's' : ''} attention.`}
          </p>
        </div>
        <div className="flex gap-2">
          {can(me.role, 'indents.create') && (
            <Link to="/indents/new" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              <ClipboardList className="size-4" aria-hidden="true" />
              New indent
            </Link>
          )}
          {can(me.role, 'purchase.manage') && (
            <Link to="/purchase-orders/new" className={buttonClass({ size: 'sm' })}>
              <ShoppingCart className="size-4" aria-hidden="true" />
              New order
            </Link>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-6">
        {kpis}
        {accountant ? (
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <AttentionCard items={items} loading={loading} />
            <PayablesCard s={s} loading={loading} />
          </div>
        ) : (
          <AttentionCard items={items} loading={loading} />
        )}
        <PipelineStrip p={p} loading={loading} />
        <ModuleTilesCard summaries={modules.data} loading={modules.loading} />
        <div className={cn('grid items-start gap-6', accountant ? 'lg:grid-cols-2' : 'lg:grid-cols-2 xl:grid-cols-3')}>
          <PoValueCard p={p} loading={loading} />
          <DeliveriesCard p={p} loading={loading} />
          {!accountant && <PayablesCard s={s} loading={loading} />}
        </div>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <VendorsCard p={p} loading={loading} />
          <StockCard p={p} loading={loading} />
        </div>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <RecentGrnsCard p={p} loading={loading} />
          {approver ? (
            <Card title="Needs your approval" description="Oldest first, across vouchers, bills and orders" actions={viewAll('/approvals', 'View all')} flush aria-label="Needs your approval">
              <ActionList
                items={(inbox.data ?? []).slice(0, 5)}
                loading={inbox.isPending}
                projectCode={(id) => (id ? (projects.get(id) ?? '') : '')}
                emptyText="Nothing is waiting for your approval."
              />
            </Card>
          ) : (
            <Card title="Your documents in progress" description="Drafts and documents waiting for approval" actions={viewAll('/vouchers', 'Vouchers')} flush aria-label="Your documents in progress">
              <ActionList items={s?.open ?? []} loading={loading} projectCode={(id) => (id ? (projects.get(id) ?? '') : '')} emptyText="No drafts or documents awaiting approval." />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

/** Site supervisor: deliveries to receive at their sites, low stock there, and their indents. */
function SiteView({ me }: { me: SessionUser }) {
  const today = todayIst();
  const orders = useQuery({ queryKey: [...PO_LISTS_KEY, {}], queryFn: () => api<PoSummary[]>('/api/purchase-orders') });
  const stock = useQuery({ queryKey: [...STOCK_KEY, 'balances'], queryFn: () => api<StockBalance[]>('/api/stock/balances') });
  const indents = useQuery({ queryKey: [...INDENT_LISTS_KEY, {}], queryFn: () => api<IndentSummary[]>('/api/indents') });
  const pending = (orders.data ?? [])
    .filter((o) => o.status === 'posted' && (o.receiptStatus === 'open' || o.receiptStatus === 'partial'))
    .sort((a, b) => (a.expectedDate ?? '9999').localeCompare(b.expectedDate ?? '9999'));
  const overdue = pending.filter((o) => o.expectedDate && o.expectedDate < today);
  const low = (stock.data ?? []).filter((b) => b.low);
  const waiting = (indents.data ?? []).filter((i) => i.status === 'submitted' || (i.status === 'posted' && i.orderStatus !== 'ordered'));

  return (
    <div>
      <Greeting me={me} sub={`${partOfDay()}. ${pending.length ? `${plural(pending.length, 'delivery', 'deliveries')} to receive at your sites.` : 'No deliveries are pending at your sites.'}`} />
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 gap-3">
          <Link to="/deliveries/new" className={buttonClass({ size: 'lg', className: 'w-full' })}>
            <PackageCheck className="size-5 shrink-0" aria-hidden="true" />
            Record delivery
          </Link>
          <Link to={LABOUR_PATH} className={buttonClass({ size: 'lg', variant: 'secondary', className: 'w-full' })}>
            <HardHat className="size-5 shrink-0" aria-hidden="true" />
            Attendance
          </Link>
        </div>
        <dl className="grid grid-cols-3 divide-x divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-card">
          {[
            { label: 'To receive', value: pending.length, icon: Truck, tone: 'text-blue-600', loading: orders.isPending },
            { label: 'Overdue', value: overdue.length, icon: AlarmClock, tone: overdue.length ? 'text-red-600' : 'text-slate-400', loading: orders.isPending },
            { label: 'Low stock', value: low.length, icon: PackageOpen, tone: low.length ? 'text-amber-600' : 'text-slate-400', loading: stock.isPending },
          ].map((f) => (
            <div key={f.label} className="px-3 py-3 md:px-5 md:py-4">
              <dt className="flex items-center gap-1.5 text-label font-medium text-slate-500">
                <f.icon className={cn('size-4 shrink-0', f.tone)} aria-hidden="true" />
                {f.label}
              </dt>
              <dd className={cn('mt-1 text-2xl leading-8 font-semibold tabular-nums', f.label === 'Overdue' && f.value > 0 ? 'text-red-700' : 'text-slate-900')}>
                {f.loading ? <Skeleton className="h-7 w-8" /> : f.value}
              </dd>
            </div>
          ))}
        </dl>
        <Card title="Pending receipts" description="Issued orders for your sites, by expected date" flush aria-label="Pending receipts">
          {orders.isPending ? (
            <ListSkeleton rows={3} />
          ) : pending.length === 0 ? (
            <EmptyState compact icon={BadgeCheck} title="Nothing to receive" description="Issued orders for your sites will appear here." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {pending.map((o) => {
                const late = !!o.expectedDate && o.expectedDate < today;
                return (
                  <li key={o.id}>
                    <Link to="/deliveries/new" search={{ poId: o.id }} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 md:px-5">
                      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', late ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600')}>
                        <Truck className="size-[18px]" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">{o.vendorName}</span>
                        <span className="block truncate text-label text-slate-500">
                          {o.docNo} · {o.projectCode}
                          {o.receiptStatus === 'partial' && ` · ${o.receivedPct ?? 0}% received`}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        {o.expectedDate ? (
                          <Badge tone={late ? 'red' : 'slate'} size="sm">
                            {late ? 'Overdue' : 'Due'} {formatDateShort(o.expectedDate)}
                          </Badge>
                        ) : (
                          <span className="text-label text-slate-400">No date</span>
                        )}
                        <span className="text-label font-medium text-blue-600">Receive</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Low stock at your sites" actions={viewAll('/stock', 'Site stock')} flush aria-label="Low stock at your sites">
            {stock.isPending ? (
              <ListSkeleton rows={3} />
            ) : low.length === 0 ? (
              <p className="px-4 py-4 text-sm text-slate-500 md:px-5">Nothing is below its reorder level.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {low.map((b) => (
                  <li key={`${b.projectId}:${b.itemId}`} className="flex items-center justify-between gap-3 px-4 py-2.5 md:px-5">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-slate-900">{b.itemName}</span>
                      <span className="block text-label text-slate-500">{b.projectCode}</span>
                    </span>
                    <span className="text-label text-slate-600 tabular-nums">
                      <span className="font-semibold text-amber-700">{Number(b.qty).toLocaleString('en-IN')}</span> / {Number(b.reorderLevel ?? 0).toLocaleString('en-IN')} {b.uom}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Your indents" description="Waiting for approval or an order" actions={viewAll('/indents', 'Indents')} flush aria-label="Your indents">
            {indents.isPending ? (
              <ListSkeleton rows={3} />
            ) : waiting.length === 0 ? (
              <p className="px-4 py-4 text-sm text-slate-500 md:px-5">No indents are waiting.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {waiting.map((i) => (
                  <li key={i.id}>
                    <Link to="/indents/$id" params={{ id: i.id }} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-slate-50 md:px-5">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-slate-900">{i.itemsSummary ?? `${plural(i.lineCount, 'item')}`}</span>
                        <span className="block text-label text-slate-500">
                          {i.docNo ?? 'Draft'} · {i.projectCode} · needed {formatDateShort(i.requiredBy)}
                        </span>
                      </span>
                      <Badge tone={i.status === 'submitted' ? 'amber' : 'blue'} size="sm">
                        {i.status === 'submitted' ? 'Awaiting approval' : 'Approved'}
                      </Badge>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Design 1: procurement control, role-aware. */
export function Pass01Dashboard() {
  const me = useMe().data;
  if (!me) return null;
  return can(me.role, 'reports.view') ? <OfficeView me={me} /> : <SiteView me={me} />;
}
