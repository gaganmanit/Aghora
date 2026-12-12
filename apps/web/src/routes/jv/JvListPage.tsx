import { bpsPct, can, JV_STATUS_LABEL, JV_STATUSES, type JvStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CalendarClock, FileWarning, LandPlot, Plus, ShieldCheck, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, cn, DataTable, formatDate, PageHeader, SearchInput, StatCard, TableToolbar, Tabs, type Column } from '../../components/ui';
import { compactINR } from '../sales/types';
import { Meter } from '../sales/parts';
import { JvForm } from './JvForm';
import { JvStatusBadge } from './parts';
import { acres, JV_LIST_KEY, JV_SUMMARY_KEY, type JvRow, type JvSummary } from './types';

type Tab = 'live' | JvStatus | 'all';

/** JV land parcels: share, money to landowners, and how far the approvals have got. */
export function JvListPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('live');
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: JV_LIST_KEY, queryFn: () => api<JvRow[]>('/api/jv') });
  const summary = useQuery({ queryKey: JV_SUMMARY_KEY, queryFn: () => api<JvSummary>('/api/jv/summary') });
  const s = summary.data;
  const inTab = (r: JvRow, t: Tab) => (t === 'all' ? true : t === 'live' ? r.status === 'negotiation' || r.status === 'active' : r.status === t);
  const filtered = (list.data ?? []).filter((r) => matches(q, r.code, r.name, r.village, r.district, r.khasraNos, ...r.landowners));
  const rows = filtered.filter((r) => inTab(r, tab));
  const count = (t: Tab) => (list.data ? filtered.filter((r) => inTab(r, t)).length : undefined);

  const columns: Column<JvRow>[] = [
    {
      header: 'Parcel',
      cell: (r) => (
        <div className="min-w-48">
          <Link to="/jv/$id" params={{ id: r.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
            {r.name}
          </Link>
          <p className="mt-0.5 text-label text-slate-500">
            {r.code} · {r.village}, {r.district}
          </p>
        </div>
      ),
    },
    {
      header: 'Land',
      hideOnSmall: true,
      cell: (r) => (
        <div className="min-w-32">
          <p className="text-slate-800">{acres(r.areaSqft)}</p>
          <p className="text-label text-slate-500">Khasra {r.khasraNos}</p>
        </div>
      ),
    },
    {
      header: 'Landowners',
      hideOnSmall: true,
      cell: (r) => (
        <div className="max-w-52">
          <p className="truncate text-slate-800" title={r.landowners.join(', ')}>
            {r.landowners.join(', ')}
          </p>
          <p className="text-label text-slate-500">
            {bpsPct(r.ownerShareBps)} of {r.shareModel === 'area' ? 'built area' : 'revenue'}
          </p>
        </div>
      ),
    },
    {
      header: 'Paid to owners',
      width: '180px',
      cell: (r) => (
        <div className="w-44">
          <div className="flex justify-between text-label tabular-nums">
            <span className="text-slate-800">{compactINR(r.paidPaise)}</span>
            <span className="text-slate-400">of {compactINR(r.scheduledPaise)}</span>
          </div>
          <div className="mt-1">
            <Meter value={r.paidPaise} total={r.scheduledPaise} tone="green" label={`Paid for ${r.code}`} />
          </div>
          {r.overdueTranches > 0 ? (
            <p className="mt-1 text-label font-medium text-red-700">{r.overdueTranches} tranche overdue</p>
          ) : r.nextDue?.dueDate ? (
            <p className="mt-1 text-label text-slate-500">
              Next {formatDate(r.nextDue.dueDate)} · {compactINR(r.nextDue.amountPaise - r.nextDue.paidPaise)}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      header: 'Approvals',
      width: '150px',
      cell: (r) => (
        <div className="w-36">
          <p className="text-label text-slate-700 tabular-nums">
            {r.approvalsSigned} of {r.approvalsTotal} signed off
          </p>
          <div className="mt-1">
            <Meter value={r.approvalsSigned} total={r.approvalsTotal} label={`Approvals signed for ${r.code}`} />
          </div>
          {(r.approvalsExpired > 0 || r.approvalsExpiring > 0) && (
            <p className={cn('mt-1 text-label font-medium', r.approvalsExpired ? 'text-red-700' : 'text-amber-700')}>
              {r.approvalsExpired ? `${r.approvalsExpired} expired` : `${r.approvalsExpiring} expiring`}
            </p>
          )}
        </div>
      ),
    },
    { header: 'Status', cell: (r) => <JvStatusBadge status={r.status} /> },
  ];

  return (
    <div>
      <PageHeader
        title="JV land"
        description="Joint-development parcels: the landowners’ share, payouts in tranches, and approvals from title to building permission."
        actions={
          me && can(me.role, 'jv.manage') ? (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              New parcel
            </Button>
          ) : undefined
        }
      />
      <ErrorBanner error={summary.error} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Live parcels" icon={LandPlot} tone="blue" loading={!s} value={s ? s.parcels.active + s.parcels.negotiation : 0} sub={s ? `${acres(s.parcels.areaSqft)} · ${s.parcels.negotiation} in negotiation` : undefined} />
        <StatCard label="Paid to landowners" icon={Wallet} tone="green" loading={!s} value={s ? compactINR(s.money.paidPaise) : ''} sub={s ? `of ${compactINR(s.money.scheduledPaise)} scheduled` : undefined} />
        <StatCard
          label="Tranches due"
          icon={CalendarClock}
          tone={s && s.tranchesOverdue.count > 0 ? 'red' : 'amber'}
          loading={!s}
          value={s ? s.tranchesOverdue.count + s.tranchesDue30.count : 0}
          sub={s ? (s.tranchesOverdue.count ? `${s.tranchesOverdue.count} overdue · ${compactINR(s.tranchesOverdue.amountPaise)}` : `${compactINR(s.tranchesDue30.amountPaise)} in the next 30 days`) : undefined}
        />
        <StatCard
          label="Approvals pending"
          icon={s && (s.approvals.expired || s.approvals.expiring) ? FileWarning : ShieldCheck}
          tone={s && s.approvals.expired ? 'red' : s && s.approvals.expiring ? 'amber' : 'violet'}
          loading={!s}
          value={s?.approvals.pending ?? 0}
          sub={s ? [`${s.approvals.awaitingSignOff} awaiting sign-off`, s.approvals.expiring && `${s.approvals.expiring} expiring`, s.approvals.expired && `${s.approvals.expired} expired`].filter(Boolean).join(' · ') : undefined}
        />
      </div>
      <Tabs
        label="Status"
        className="mb-4"
        value={tab}
        onChange={setTab}
        tabs={[{ id: 'live' as Tab, label: 'Live', count: count('live') }, ...JV_STATUSES.map((st) => ({ id: st as Tab, label: JV_STATUS_LABEL[st], count: count(st) })), { id: 'all' as Tab, label: 'All', count: count('all') }]}
      />
      <ErrorBanner error={list.error} />
      <DataTable
        label="JV parcels"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        loading={list.isPending}
        onRowClick={(r) => void navigate({ to: '/jv/$id', params: { id: r.id } })}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search parcel, village, khasra or landowner" label="Search JV parcels" />
          </TableToolbar>
        }
        empty={{ icon: LandPlot, title: q || tab !== 'live' ? 'No parcels match' : 'No JV parcels yet', description: q ? 'Try another search.' : 'Record a parcel with its landowners, share and tranche schedule.' }}
        mobileCard={(r) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium text-slate-900">{r.name}</p>
                <p className="text-label text-slate-500">
                  {r.code} · {acres(r.areaSqft)} · {r.village}
                </p>
              </div>
              <JvStatusBadge status={r.status} size="sm" />
            </div>
            <div className="flex justify-between text-label tabular-nums">
              <span className="text-slate-700">
                Paid {compactINR(r.paidPaise)} of {compactINR(r.scheduledPaise)}
              </span>
              <span className={r.overdueTranches ? 'font-medium text-red-700' : 'text-slate-500'}>
                {r.overdueTranches ? `${r.overdueTranches} overdue` : `${r.approvalsSigned}/${r.approvalsTotal} approvals`}
              </span>
            </div>
            <Meter value={r.paidPaise} total={r.scheduledPaise} tone="green" label={`Paid for ${r.code}`} />
          </div>
        )}
      />
      {creating && <JvForm onClose={() => setCreating(false)} onSaved={(id) => void navigate({ to: '/jv/$id', params: { id } })} />}
    </div>
  );
}
