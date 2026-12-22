import { can, type DocStatus } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileMinus, Plus, ReceiptIndianRupee } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocStatusTabs, matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  buttonClass,
  DataTable,
  formatDate,
  Money,
  PageHeader,
  SearchInput,
  Select,
  StatusBadge,
  TableToolbar,
  Tabs,
  type Column,
} from '../../components/ui';
import { BillsToPay } from './BillsToPay';
import { PayStatusBadge } from './PayBillDialog';
import { byId, useParties, useProjects } from '../../masterData';
import { BILL_LISTS_KEY, type BillSummary } from './types';

/** Purchase bills, newest first, with status tabs, project / supplier filters and search. */
export function BillsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [status, setStatus] = useState<DocStatus | ''>('');
  const [projectId, setProjectId] = useState('');
  const [partyId, setPartyId] = useState('');
  const [q, setQ] = useState('');
  const [view, setView] = useState<'all' | 'to_pay'>('all');
  const list = useQuery({ queryKey: [...BILL_LISTS_KEY, {}], queryFn: () => api<BillSummary[]>('/api/purchase-bills') });
  const projectRows = useProjects().data ?? [];
  const projects = byId(projectRows);
  const suppliers = (useParties().data ?? []).filter((p) => p.type === 'vendor' || p.type === 'contractor');
  const canCreate = !!me && can(me.role, 'bills.create');

  const filtered = (list.data ?? []).filter(
    (b) => (!projectId || b.projectId === projectId) && (!partyId || b.partyId === partyId) && matches(q, b.billNo, b.docNo, b.partyName),
  );
  const rows = filtered.filter((b) => !status || b.status === status);
  const filtering = !!(status || projectId || partyId || q);

  const columns: Column<BillSummary>[] = [
    { header: 'Bill date', cell: (b) => <span className="whitespace-nowrap tabular-nums">{formatDate(b.billDate)}</span>, width: '120px' },
    {
      header: 'Bill no.',
      cell: (b) => (
        <Link to="/bills/$id" params={{ id: b.id }} className="font-medium whitespace-nowrap text-slate-900 hover:text-blue-700 hover:underline">
          {b.billNo}
        </Link>
      ),
    },
    { header: 'Supplier', cell: (b) => <span className="line-clamp-1 max-w-[16rem] font-medium text-slate-900">{b.partyName}</span> },
    {
      header: 'Project',
      hideOnSmall: true,
      cell: (b) => {
        const p = b.projectId ? projects.get(b.projectId) : undefined;
        return p ? <span title={p.name} className="font-medium text-slate-700">{p.code}</span> : <span className="text-slate-300">—</span>;
      },
    },
    { header: 'Entry', hideOnSmall: true, cell: (b) => (b.docNo ? <span className="whitespace-nowrap text-slate-500 tabular-nums">{b.docNo}</span> : <span className="text-slate-300">—</span>) },
    { header: 'Total', numeric: true, cell: (b) => <Money paise={b.totalPaise} className="font-medium" /> },
    { header: 'Payable', numeric: true, cell: (b) => <Money paise={b.payablePaise} className="text-slate-600" /> },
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

  return (
    <div>
      <PageHeader
        title="Purchase bills"
        description="Bills from suppliers and contractors, with GST and TDS."
        actions={
          <>
            <Link to="/debit-notes" className={buttonClass({ variant: 'secondary' })}>
              <FileMinus className="size-4" aria-hidden="true" />
              Debit notes
            </Link>
            {canCreate && (
              <Link to="/bills/new" className={buttonClass()}>
                <Plus className="size-4" aria-hidden="true" />
                New bill
              </Link>
            )}
          </>
        }
      />
      {me && me.role !== 'supervisor' && (
        <Tabs
          label="Bills"
          tabs={[
            { id: 'all', label: 'All bills' },
            { id: 'to_pay', label: 'Bills to pay' },
          ]}
          value={view}
          onChange={setView}
          className="mb-4"
        />
      )}
      {view === 'to_pay' ? (
        <BillsToPay />
      ) : (
        <>
          <DocStatusTabs value={status} onChange={setStatus} rows={list.data ? filtered : undefined} />
          <ErrorBanner error={list.error} />
          <DataTable
            label="Purchase bills"
            columns={columns}
            rows={rows}
            rowKey={(b) => b.id}
            loading={list.isPending}
            onRowClick={(b) => void navigate({ to: '/bills/$id', params: { id: b.id } })}
            pageSize={25}
            toolbar={
              <TableToolbar>
                <SearchInput value={q} onChange={setQ} placeholder="Search bill no., entry or supplier" label="Search bills" />
                <Select aria-label="Project" wrapperClassName="min-w-0 flex-1 sm:w-52 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  <option value="">All projects</option>
                  {projectRows.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} · {p.name}
                    </option>
                  ))}
                </Select>
                <Select aria-label="Supplier" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={partyId} onChange={(e) => setPartyId(e.target.value)}>
                  <option value="">All suppliers</option>
                  {suppliers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </TableToolbar>
            }
            empty={
              filtering
                ? { icon: ReceiptIndianRupee, title: 'No bills match', description: 'Try a different status, filter or search.' }
                : {
                    icon: ReceiptIndianRupee,
                    title: 'No purchase bills yet',
                    description: 'Enter supplier and contractor bills to track costs and input GST.',
                    action: canCreate && (
                      <Link to="/bills/new" className={buttonClass()}>
                        <Plus className="size-4" aria-hidden="true" />
                        New bill
                      </Link>
                    ),
                  }
            }
            mobileCard={(b) => (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-medium text-slate-900">{b.partyName}</p>
                  <p className="mt-0.5 truncate text-label text-slate-500">
                    {b.billNo} · {formatDate(b.billDate)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <Money paise={b.totalPaise} className="text-[15px] font-semibold text-slate-900" />
                  <StatusBadge status={b.status} size="sm" />
                  {b.payStatus && <PayStatusBadge status={b.payStatus.status} openPaise={b.payStatus.openPaise} size="sm" />}
                </div>
              </div>
            )}
          />
        </>
      )}
    </div>
  );
}
