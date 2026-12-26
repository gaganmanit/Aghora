import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Calculator, Clock3, IndianRupee, Plus, ShieldCheck, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocStatusTabs, matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, buttonClass, DataTable, formatDate, Money, PageHeader, SearchInput, Select, StatCard, StatusBadge, TableToolbar, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import type { DocStatus } from '@aghora/shared';
import { formatINR } from '@aghora/shared';
import { raBillName, useContractsSummary } from './parts';
import { RaBillForm } from './RaBillForm';
import { PayStatusBadge } from '../bills/PayBillDialog';
import { RA_BILLS_PATH, RA_LISTS_KEY, type RaSummary } from './types';

/** Running-account bills of contractors: drafts, those in approval, posted and cancelled, with the money position on top. */
export function RaBillsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const list = useQuery({
    queryKey: [...RA_LISTS_KEY, {}],
    queryFn: () => api<RaSummary[]>('/api/ra-bills'),
  });
  const summary = useContractsSummary();
  const projects = useProjects().data ?? [];
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const canCreate = !!me && can(me.role, 'ra_bills.create');
  const filtered = (list.data ?? []).filter((b) => (!projectId || b.projectId === projectId) && matches(q, b.docNo, b.woNo, b.woTitle, b.contractorName, b.projectCode));
  const rows = filtered.filter((b) => !status || b.status === status);
  const s = summary.data;

  const columns: Column<RaSummary>[] = [
    {
      header: 'Date',
      width: '112px',
      cell: (b) => <span className="whitespace-nowrap tabular-nums">{formatDate(b.billDate)}</span>,
    },
    {
      header: 'Bill',
      cell: (b) => (
        <div className="min-w-40">
          <Link to="/ra-bills/$id" params={{ id: b.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
            {raBillName(b)}
          </Link>
          <p className="mt-0.5 text-label text-slate-500">Running bill {b.raSeq}</p>
        </div>
      ),
    },
    {
      header: 'Contractor and order',
      cell: (b) => (
        <div className="max-w-[18rem] min-w-44">
          <p className="truncate font-medium text-slate-700">{b.contractorName}</p>
          <p className="truncate text-label text-slate-500 tabular-nums" title={b.woTitle}>
            {b.woNo} · {b.projectCode}
          </p>
        </div>
      ),
    },
    {
      header: 'Gross',
      numeric: true,
      hideOnSmall: true,
      cell: (b) => <Money paise={b.grossPaise} />,
    },
    {
      header: 'Retention',
      numeric: true,
      hideOnSmall: true,
      cell: (b) => <Money paise={b.retentionPaise} muted={!b.retentionPaise} />,
    },
    {
      header: 'Net payable',
      numeric: true,
      cell: (b) => <Money paise={b.netPayablePaise} className="font-semibold" />,
    },
    {
      header: 'Status',
      cell: (b) => (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <StatusBadge status={b.status} />
          {b.payStatus && <PayStatusBadge status={b.payStatus.status} openPaise={b.payStatus.openPaise} size="sm" />}
        </span>
      ),
    },
  ];

  const newButton = canCreate && (
    <Link to="/ra-bills/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      New RA bill
    </Link>
  );

  return (
    <div>
      <PageHeader title="RA bills" description="Contractors' running-account bills from verified measurements, less retention, TDS, advance and recoveries." actions={newButton} />
      <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
        <StatCard
          label="In approval"
          icon={Clock3}
          tone="amber"
          loading={summary.isPending}
          value={s ? formatINR(s.raBills.pendingNetPaise) : '—'}
          sub={s ? `${s.raBills.pending} ${s.raBills.pending === 1 ? 'bill' : 'bills'} net payable` : undefined}
        />
        <StatCard
          label={`Approved ${s?.fy ?? 'this year'}`}
          icon={Calculator}
          tone="blue"
          loading={summary.isPending}
          value={s ? formatINR(s.raBills.approvedFyGrossPaise) : '—'}
          sub={s ? `${s.raBills.approvedFy} bills gross` : undefined}
        />
        <StatCard label="Owed to contractors" icon={Wallet} tone="red" loading={summary.isPending} value={s ? formatINR(s.contractorPayablePaise) : '—'} sub="On the books, after payments" />
        <StatCard
          label="Retention held"
          icon={ShieldCheck}
          tone="violet"
          loading={summary.isPending}
          value={s ? formatINR(s.retentionHeldPaise) : '—'}
          sub={s?.advanceOutstandingPaise ? `${formatINR(s.advanceOutstandingPaise)} advance to recover` : 'No advance outstanding'}
        />
      </div>
      <DocStatusTabs value={status} onChange={setStatus} rows={filtered} />
      <ErrorBanner error={list.error} />
      <DataTable
        label="RA bills"
        columns={columns}
        rows={rows}
        rowKey={(b) => b.id}
        loading={list.isPending}
        onRowClick={(b) => void navigate({ to: '/ra-bills/$id', params: { id: b.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search bill, order or contractor" label="Search RA bills" />
            <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-52 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All sites</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          q || status || projectId
            ? {
                icon: IndianRupee,
                title: 'No bills match',
                description: 'Try another status, site or search.',
              }
            : {
                icon: IndianRupee,
                title: 'No RA bills yet',
                description: 'Bill a work order once its measurements are verified.',
                action: newButton,
              }
        }
        mobileCard={(b) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{b.contractorName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500 tabular-nums">
                {raBillName(b)} · {formatDate(b.billDate)} · {b.projectCode}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <Money paise={b.netPayablePaise} className="text-[15px] font-semibold text-slate-900" />
              <StatusBadge status={b.status} size="sm" />
            </div>
          </div>
        )}
      />
    </div>
  );
}

/** /ra-bills/new, optionally ?workOrderId= from the work order's page. */
export function NewRaBillPage({ workOrderId }: { workOrderId?: string }) {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={RA_BILLS_PATH}>All RA bills</BackLink>}
        title="New RA bill"
        description="Takes every verified measurement of the order not billed yet, at the order's rates."
      />
      <RaBillForm workOrderId={workOrderId} onSaved={(r) => void navigate({ to: '/ra-bills/$id', params: { id: r.id } })} onCancel={() => void navigate({ to: RA_BILLS_PATH })} />
    </div>
  );
}
