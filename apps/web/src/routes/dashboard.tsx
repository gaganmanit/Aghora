import { can, DOC_TYPES, type DocStatus, type DocType, type Role } from '@aghora/shared';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  CircleCheckBig,
  ClipboardCheck,
  FileText,
  HardHat,
  History,
  Landmark,
  ReceiptIndianRupee,
  ReceiptText,
  Undo2,
  UserCheck,
  UserMinus,
  UserRound,
  UserX,
  Wallet,
} from 'lucide-react';
import { api } from '../api';
import { useMe, type SessionUser } from '../auth';
import { DocIcon, DOC_TONE } from '../components/DocIcon';
import { whatsappHref } from '../components/share';
import { inboxAmountPaise, inboxQuery, type InboxItem } from '../components/WorkflowActions';
import { Badge } from '../components/ui/Badge';
import { buttonClass } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { cn } from '../components/ui/cn';
import { EmptyState } from '../components/ui/EmptyState';
import { formatDateShort, formatRupees } from '../components/ui/format';
import { Skeleton } from '../components/ui/Skeleton';
import { StatCard } from '../components/ui/StatCard';
import { StatusBadge } from '../components/ui/StatusBadge';
import { byId, useProjects } from '../masterData';
import { DOC_DETAIL_ROUTE, DOC_LABEL, showsAmount, todayIst } from '../workflow';
import { designStateQuery, gettingStartedQuery } from '../dashboards/setup';
import { LABOUR_PATH, type AttendanceGrid } from './labour/types';
import type { Party } from './masters/types';

/** GET /api/dashboard/summary */
interface Summary {
  asOf: string;
  fy: string;
  fyFrom: string;
  cashBankPaise: number;
  receivablesPaise: number;
  payablesPaise: number;
  recent: Array<{
    entryId: string;
    entryNo: string;
    date: string;
    narration: string;
    sourceType: string;
    sourceId: string | null;
    amountPaise: number;
    reversal: boolean;
  }>;
  openCounts: { draft: number; submitted: number; verified: number };
  open: Array<{ docType: DocType; id: string; status: DocStatus; date: string; amountPaise: number; narration: string; projectId: string | null }>;
  projects: Array<{ projectId: string; projectCode: string; projectName: string; costPaise: number; revenuePaise: number }>;
}

/** Journal source type → the document type it came from. */
function sourceDoc(sourceType: string): DocType | null {
  if (sourceType.endsWith('_voucher')) return 'voucher';
  return (DOC_TYPES as readonly string[]).includes(sourceType) ? (sourceType as DocType) : null;
}

const VOUCHER_KIND: Record<string, string> = {
  payment_voucher: 'Payment',
  receipt_voucher: 'Receipt',
  contra_voucher: 'Contra',
  journal_voucher: 'Journal',
};

function greetingDate(): string {
  return new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function partOfDay(): string {
  const h = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function Greeting({ me, sub }: { me: SessionUser; sub?: string }) {
  return (
    <div className="mb-6 md:mb-7">
      <p className="text-label font-medium text-slate-500">{greetingDate()}</p>
      <h1 className="mt-1 text-[22px] leading-8 font-semibold tracking-tight text-slate-900 md:text-2xl">Welcome, {me.name}</h1>
      <p className="mt-0.5 text-sm text-slate-500 md:text-[15px]">{sub ?? `${partOfDay()}. Here is where things stand today.`}</p>
    </div>
  );
}

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <ul className="divide-y divide-slate-100">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3.5 md:px-5">
          <Skeleton className="size-9 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
          <Skeleton className="h-4 w-20" />
        </li>
      ))}
    </ul>
  );
}

export const viewAll = (to: string, label: string) => (
  <Link to={to} className="inline-flex items-center gap-1 rounded-md text-sm font-medium text-blue-600 hover:text-blue-700">
    {label}
    <ArrowRight className="size-3.5" aria-hidden="true" />
  </Link>
);

export type ActionRow = {
  docType: DocType;
  id: string;
  status: DocStatus;
  date: string;
  amountPaise: number;
  narration: string;
  projectId: string | null;
  /** A change waiting on an issued order: its status is still "posted", so it shows "Change waiting" instead. */
  pendingChange?: boolean;
};

export function ActionList({ items, loading, projectCode, emptyText, setupRunning }: { items: ActionRow[]; loading: boolean; projectCode: (id: string | null) => string; emptyText: string; setupRunning?: boolean }) {
  if (loading) return <ListSkeleton />;
  // Pass 11, 4.13 (research AN1): before the first project runs, an empty list is not "all caught up".
  if (items.length === 0 && setupRunning)
    return (
      <EmptyState
        compact
        icon={CircleCheckBig}
        title="Nothing waiting yet."
        description={
          <Link to={'/' as never} search={{ design: 'getting-started' } as never} className="font-medium text-blue-700 hover:underline">
            See Getting started.
          </Link>
        }
      />
    );
  if (items.length === 0)
    return <EmptyState compact icon={CircleCheckBig} title="You're all caught up" description={emptyText} />;
  return (
    <ul className="divide-y divide-slate-100">
      {items.map((d) => (
        <li key={`${d.docType}:${d.id}`}>
          <Link
            to={DOC_DETAIL_ROUTE[d.docType]}
            params={{ id: d.id }}
            className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50 md:px-5"
          >
            <DocIcon type={d.docType} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">{d.narration}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {DOC_LABEL[d.docType]}
                {d.pendingChange ? ' change' : ''} · {formatDateShort(d.date)}
                {projectCode(d.projectId) && ` · ${projectCode(d.projectId)}`}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              {showsAmount(d.docType, d.amountPaise) && <span className="text-sm font-semibold text-slate-900 tabular-nums">{formatRupees(d.amountPaise)}</span>}
              {d.pendingChange ? (
                <Badge tone="amber" size="sm">
                  Change waiting
                </Badge>
              ) : (
                <StatusBadge status={d.status} size="sm" />
              )}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function RecentActivity({ summary, loading }: { summary?: Summary; loading: boolean }) {
  if (loading) return <ListSkeleton rows={6} />;
  const rows = summary?.recent ?? [];
  if (rows.length === 0)
    return <EmptyState compact icon={History} title="No postings yet" description="Approved vouchers, bills and invoices will show up here." />;
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((r) => {
        const doc = sourceDoc(r.sourceType);
        const kind = VOUCHER_KIND[r.sourceType] ?? (doc ? DOC_LABEL[doc] : 'Journal entry');
        const inner = (
          <>
            {doc ? <DocIcon type={doc} className="size-8" /> : <span className="size-8" />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">{r.narration}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                <span className="font-medium text-slate-600 tabular-nums">{r.entryNo}</span>
                <span className="hidden sm:inline"> · {kind}</span> · {formatDateShort(r.date)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <span className="text-sm font-semibold text-slate-900 tabular-nums">{formatRupees(r.amountPaise)}</span>
              {r.reversal && (
                <Badge tone="red" size="sm">
                  <Undo2 className="size-3" aria-hidden="true" /> Reversal
                </Badge>
              )}
            </div>
          </>
        );
        return (
          <li key={r.entryId}>
            {doc && r.sourceId ? (
              <Link to={DOC_DETAIL_ROUTE[doc]} params={{ id: r.sourceId }} className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-slate-50 md:px-5">
                {inner}
              </Link>
            ) : (
              <div className="flex items-center gap-3 px-4 py-2.5 md:px-5">{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ProjectCosts({ summary, loading }: { summary?: Summary; loading: boolean }) {
  if (loading)
    return (
      <div className="space-y-5 p-4 md:p-5">
        {[0, 1, 2].map((i) => (
          <div key={i} className="space-y-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-2 w-full rounded-full" />
          </div>
        ))}
      </div>
    );
  const rows = summary?.projects ?? [];
  if (rows.length === 0)
    return <EmptyState compact icon={Landmark} title="No project costs this year" description="Costs appear once bills, wages and vouchers on a project are approved." />;
  const max = Math.max(...rows.map((p) => Math.max(p.costPaise, p.revenuePaise)), 1);
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map((p) => {
        const margin = p.revenuePaise > 0 ? Math.round(((p.revenuePaise - p.costPaise) / p.revenuePaise) * 100) : null;
        return (
          <li key={p.projectId} className="grid gap-x-6 gap-y-2.5 px-4 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] md:items-center md:px-5">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-900">{p.projectName}</p>
              <p className="text-label text-slate-500">{p.projectCode}</p>
            </div>
            <div className="space-y-1.5" aria-hidden="true">
              <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-blue-500" style={{ width: `${Math.max(1, (p.costPaise / max) * 100)}%` }} />
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-emerald-500" style={{ width: `${p.revenuePaise ? Math.max(1, (p.revenuePaise / max) * 100) : 0}%` }} />
              </div>
            </div>
            <dl className="grid grid-cols-[1fr_1fr_64px] gap-4 text-right text-sm tabular-nums md:w-[340px]">
              <div>
                <dt className="text-label text-slate-500">Cost</dt>
                <dd className="font-semibold text-slate-900">{formatRupees(p.costPaise)}</dd>
              </div>
              <div>
                <dt className="text-label text-slate-500">Billed</dt>
                <dd className="font-semibold text-slate-900">{formatRupees(p.revenuePaise)}</dd>
              </div>
              <div>
                <dt className="text-label text-slate-500">Margin</dt>
                <dd className={cn('font-semibold', margin === null ? 'text-slate-400' : margin >= 0 ? 'text-emerald-700' : 'text-red-700')}>
                  {margin === null ? '—' : `${margin}%`}
                </dd>
              </div>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

interface QuickAction {
  label: string;
  description: string;
  icon: LucideIcon;
  to: string;
  search?: Record<string, string>;
  tone: string;
}

function quickActions(role: Role): QuickAction[] {
  const out: QuickAction[] = [];
  if (can(role, 'vouchers.create')) out.push({ label: 'New voucher', description: 'Payment, receipt or journal', icon: ReceiptText, to: '/vouchers', search: { new: 'payment' }, tone: DOC_TONE.voucher });
  if (can(role, 'bills.create')) {
    out.push({ label: 'New bill', description: 'Record a purchase bill', icon: ReceiptIndianRupee, to: '/bills/new', tone: DOC_TONE.purchase_bill });
    out.push({ label: 'New invoice', description: 'Bill a client', icon: FileText, to: '/invoices/new', tone: DOC_TONE.sales_invoice });
  }
  if (can(role, 'attendance.mark')) out.push({ label: 'Mark attendance', description: "Today's labour at site", icon: HardHat, to: '/labour', tone: DOC_TONE.wage_sheet });
  return out;
}

export function QuickActions({ role, className }: { role: Role; className?: string }) {
  const actions = quickActions(role);
  if (actions.length === 0) return null;
  return (
    <section aria-labelledby="quick-actions" className={className}>
      <h2 id="quick-actions" className="mb-3 text-base font-semibold text-slate-900">
        Quick actions
      </h2>
      <div className={cn('grid grid-cols-2 gap-3', actions.length === 3 ? 'lg:grid-cols-3' : actions.length === 2 ? 'lg:grid-cols-2' : 'lg:grid-cols-4')}>
        {actions.map((a) => (
          <Link
            key={a.label}
            to={a.to}
            search={a.search as never}
            className="group flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-3.5 shadow-card transition-[border-color,box-shadow] hover:border-slate-300 hover:shadow-sm"
          >
            <span className={cn('flex size-10 shrink-0 items-center justify-center rounded-lg', a.tone)}>
              <a.icon className="size-5" aria-hidden="true" strokeWidth={1.9} />
            </span>
            <span className="min-w-0">
              <span className="block text-sm leading-5 font-semibold text-slate-900 group-hover:text-blue-700 sm:truncate">{a.label}</span>
              <span className="hidden truncate text-label text-slate-500 sm:block">{a.description}</span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** Owner, manager and accountant: money position, work waiting, recent postings, project costs. */
/**
 * Pass 11, 4.13 (research AN1): while no posted voucher names a project, a one-line link to
 * design 11 with its count. After a first voucher it goes.
 */
export function useSetupRunning(): boolean {
  const design = useQuery({ ...designStateQuery, retry: false });
  return design.data?.setupRunning === true;
}
export function SetupLink() {
  const running = useSetupRunning();
  const steps = useQuery({ ...gettingStartedQuery, enabled: running, retry: false });
  if (!running) return null;
  return (
    <p className="mb-4 text-sm">
      <Link to={'/' as never} search={{ design: 'getting-started' } as never} className="font-medium text-blue-700 hover:underline">
        Getting started{steps.data ? `: ${steps.data.done} of ${steps.data.total} done` : ''}
      </Link>
    </p>
  );
}

function OfficeDashboard({ me }: { me: SessionUser }) {
  const setupRunning = useSetupRunning();
  const approver = me.role === 'owner' || me.role === 'manager';
  const summary = useQuery({ queryKey: ['dashboard', 'summary'], queryFn: () => api<Summary>('/api/dashboard/summary') });
  const inbox = useQuery({ ...inboxQuery, enabled: approver });
  const projects = byId(useProjects().data);
  const projectCode = (id: string | null) => (id ? (projects.get(id)?.code ?? '') : '');
  const s = summary.data;
  const loading = summary.isPending;

  const pendingItems: InboxItem[] = inbox.data ?? [];
  const pendingCount = approver ? pendingItems.length : s ? s.openCounts.submitted + s.openCounts.verified : 0;
  const pendingAmount = approver ? inboxAmountPaise(pendingItems) : 0;
  const actionItems: ActionRow[] = approver ? pendingItems.slice(0, 5) : (s?.open ?? []);

  return (
    <div>
      <Greeting me={me} />
      <SetupLink />
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
          <StatCard
            label="Cash & bank"
            value={formatRupees(s?.cashBankPaise ?? 0)}
            sub="Across cash and bank ledgers"
            icon={Wallet}
            tone="blue"
            loading={loading}
            to="/reports"
          />
          <StatCard
            label="Receivables"
            value={formatRupees(s?.receivablesPaise ?? 0)}
            sub="Due from clients"
            icon={ArrowDownLeft}
            tone="green"
            loading={loading}
            to="/invoices"
          />
          <StatCard
            label="Payables"
            value={formatRupees(s?.payablesPaise ?? 0)}
            sub="Due to suppliers & contractors"
            icon={ArrowUpRight}
            tone="amber"
            loading={loading}
            to="/bills"
          />
          <StatCard
            label={approver ? 'Pending approvals' : 'Awaiting approval'}
            value={pendingCount}
            sub={
              approver
                ? pendingCount > 0
                  ? `${formatRupees(pendingAmount)} waiting for you`
                  : 'Nothing waiting for you'
                : `${s?.openCounts.draft ?? 0} draft${s?.openCounts.draft === 1 ? '' : 's'} in progress`
            }
            icon={ClipboardCheck}
            tone="violet"
            loading={approver ? inbox.isPending : loading}
            to={approver ? '/approvals' : '/vouchers'}
          />
        </div>

        <QuickActions role={me.role} className="md:order-last" />

        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card
            title="Needs your action"
            description={approver ? 'Documents waiting for your verification or approval' : 'Your documents still in the workflow'}
            actions={approver ? viewAll('/approvals', 'View all') : viewAll('/vouchers', 'Vouchers')}
            flush
          >
            <ActionList
              items={actionItems}
              loading={approver ? inbox.isPending : loading}
              projectCode={projectCode}
              emptyText={approver ? 'Nothing is waiting for your approval.' : 'No drafts or documents awaiting approval.'}
              setupRunning={setupRunning}
            />
          </Card>
          <Card title="Recent activity" description="Latest entries posted to the books" flush actions={can(me.role, 'reports.view') ? viewAll('/reports', 'Day book') : undefined}>
            <RecentActivity summary={s} loading={loading} />
          </Card>
        </div>

        <Card
          title="Project costs this FY"
          description={
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>Since 1 Apr {s ? `20${s.fy.slice(0, 2)}` : ''}</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-blue-500" aria-hidden="true" /> Cost
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" /> Billed
              </span>
            </span>
          }
          actions={viewAll('/reports', 'Full report')}
          flush
        >
          <ProjectCosts summary={s} loading={loading} />
        </Card>
      </div>
    </div>
  );
}

/** Supervisor: today's attendance on each assigned project, and one big action. */
/**
 * Pass 11, 4.2: a supervisor with no site asks the office on WhatsApp. WhatsApp asks whom to
 * send it to; nothing is sent by itself.
 */
export function AskForSite({ name }: { name: string }) {
  return (
    <a
      href={whatsappHref(null, `Please add me to a site in Aghora ERP. – ${name}`)}
      target="_blank"
      rel="noreferrer"
      className={buttonClass({ variant: 'secondary', className: 'w-full sm:w-auto' })}
    >
      Ask the office on WhatsApp
    </a>
  );
}

export function SupervisorDashboard({ me }: { me: SessionUser }) {
  const today = todayIst();
  const projects = useProjects();
  // Only the sites the supervisor is assigned to; no assignment means no site (as /api/dpr/summary).
  const mine = (projects.data ?? []).filter((p) => p.status === 'active' && me.projectIds.includes(p.id));
  const labourers = useQuery({ queryKey: ['parties', 'labour'], queryFn: () => api<Party[]>('/api/parties?type=labour') });
  const grids = useQueries({
    queries: mine.map((p) => ({
      queryKey: ['attendance', p.id, today],
      queryFn: () => api<AttendanceGrid>(`/api/projects/${p.id}/attendance?from=${today}&to=${today}`),
    })),
  });
  const counts = grids.map((g) => {
    const c = { P: 0, H: 0, A: 0 };
    for (const l of g.data?.labourers ?? []) {
      const s = l.days[today]?.status;
      if (s) c[s] += 1;
    }
    return c;
  });
  const total = counts.reduce((t, c) => ({ P: t.P + c.P, H: t.H + c.H, A: t.A + c.A }), { P: 0, H: 0, A: 0 });
  const marked = total.P + total.H + total.A;
  const active = (labourers.data ?? []).filter((l) => l.active).length;
  const loading = projects.isPending || grids.some((g) => g.isPending);

  return (
    <div>
      <Greeting me={me} sub={`${partOfDay()}. ${marked > 0 ? `${marked} marked so far today.` : 'Attendance for today is not marked yet.'}`} />
      <SetupLink />
      <div className="flex flex-col gap-6">
        <div className="relative overflow-hidden rounded-2xl bg-slate-950 p-5 text-white shadow-card md:p-7">
          <div className="pointer-events-none absolute -top-16 -right-16 size-56 rounded-full bg-blue-600/25 blur-3xl" aria-hidden="true" />
          <div className="pointer-events-none absolute -bottom-20 left-1/3 size-56 rounded-full bg-amber-500/10 blur-3xl" aria-hidden="true" />
          <div className="relative flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="text-label font-medium tracking-wide text-amber-400 uppercase">Today at site</p>
              <p className="mt-1 text-xl font-semibold md:text-2xl">Mark today's attendance</p>
              <p className="mt-1 max-w-md text-sm text-slate-300">One tap per labourer: present, half day or absent. Overtime in half hours.</p>
            </div>
            <Link to={LABOUR_PATH} className={buttonClass({ size: 'lg', className: 'w-full md:w-auto' })}>
              <HardHat className="size-5" aria-hidden="true" />
              Mark attendance
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
          <StatCard label="Present" value={total.P} icon={UserCheck} tone="green" loading={loading} />
          <StatCard label="Half day" value={total.H} icon={UserMinus} tone="amber" loading={loading} />
          <StatCard label="Absent" value={total.A} icon={UserX} tone="red" loading={loading} />
          <StatCard label="Labourers" value={active} sub={`${marked} marked today`} icon={UserRound} tone="slate" loading={labourers.isPending} />
        </div>

        <Card title="Your sites" description="Attendance marked today on each project" flush>
          {loading ? (
            <ListSkeleton rows={2} />
          ) : mine.length === 0 ? (
            <EmptyState
              compact
              icon={HardHat}
              title="No sites assigned"
              description="Ask the office to assign you to a project."
              action={<AskForSite name={me.name} />}
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {mine.map((p, i) => {
                const c = counts[i]!;
                const n = c.P + c.H + c.A;
                return (
                  <li key={p.id} className="flex items-center gap-3 px-4 py-3.5 md:px-5">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600">
                      <HardHat className="size-[18px]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">{p.name}</p>
                      <p className="text-label text-slate-500">{p.code}</p>
                    </div>
                    {n > 0 ? (
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <Badge tone="green" size="sm">{c.P} present</Badge>
                        {c.H > 0 && <Badge tone="amber" size="sm">{c.H} half</Badge>}
                        {c.A > 0 && <Badge tone="red" size="sm">{c.A} absent</Badge>}
                      </div>
                    ) : (
                      <Badge tone="slate" size="sm" dot>
                        Not marked
                      </Badge>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

/** Design 0, "Classic": the dashboard as it was before selectable designs. */
export function ClassicDashboard() {
  const { data: me } = useMe();
  if (!me) return null;
  return can(me.role, 'reports.view') ? <OfficeDashboard me={me} /> : <SupervisorDashboard me={me} />;
}
