import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeftRight, ArrowRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { buttonClass, DataTable, formatDate, Money, PageHeader, SearchInput, StatusBadge, TableToolbar, Tabs, type Column } from '../../components/ui';
import { StockControlTabs, StockFigures } from './StockControlTabs';
import { listKey, type TransferRow } from './types';

type Tab = '' | 'draft' | 'submitted' | 'posted';

/** Material sent from one site to another, valued at the sending site's average cost. */
export function TransfersPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: listKey('stock_transfer'), queryFn: () => api<TransferRow[]>('/api/stock-transfers') });
  const canMove = !!me && can(me.role, 'stock.transfer');
  const office = me?.role !== 'supervisor';
  const filtered = (list.data ?? []).filter((t) => matches(q, t.docNo, t.fromProjectCode, t.toProjectCode, t.itemsSummary, t.vehicleNo));
  const rows = filtered.filter((t) => !tab || t.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((x) => x.status === t).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    { id: 'submitted' as Tab, label: 'Awaiting approval', count: count('submitted') },
    { id: 'posted' as Tab, label: 'Moved', count: count('posted') },
  ];

  const route = (t: TransferRow) => (
    <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap text-slate-800">
      {t.fromProjectCode}
      <ArrowRight className="size-3.5 text-slate-400" aria-label="to" />
      {t.toProjectCode}
    </span>
  );
  const columns: Column<TransferRow>[] = [
    { header: 'Date', cell: (t) => <span className="whitespace-nowrap tabular-nums">{formatDate(t.transferDate)}</span>, width: '112px' },
    {
      header: 'Transfer',
      cell: (t) => (
        <Link to="/stock-control/transfers/$id" params={{ id: t.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {t.docNo ?? 'Draft'}
        </Link>
      ),
    },
    { header: 'From → to', cell: route },
    { header: 'Items', cell: (t) => <span className="line-clamp-1 max-w-[20rem] text-slate-700">{t.itemsSummary ?? '—'}</span> },
    { header: 'Vehicle', hideOnSmall: true, cell: (t) => (t.vehicleNo ? <span className="text-slate-600">{t.vehicleNo}</span> : <span className="text-slate-300">—</span>) },
    ...(office ? [{ header: 'Value', numeric: true, cell: (t: TransferRow) => (t.status === 'posted' ? <Money paise={t.valuePaise ?? 0} className="font-medium" /> : <span className="text-slate-300">—</span>) }] : []),
    { header: 'Status', cell: (t) => <StatusBadge status={t.status === 'posted' ? 'received' : t.status} /> },
  ];
  const newButton = canMove && (
    <Link to="/stock-control/transfers/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      New transfer
    </Link>
  );

  return (
    <div>
      <PageHeader title="Stock control" description="Send surplus material to another site. Approval moves the stock at average cost." actions={newButton} tabs={<StockControlTabs />} />
      <StockFigures />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Transfers"
        columns={columns}
        rows={rows}
        rowKey={(t) => t.id}
        loading={list.isPending}
        onRowClick={(t) => void navigate({ to: '/stock-control/transfers/$id', params: { id: t.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search number, site, item or vehicle" label="Search transfers" />
          </TableToolbar>
        }
        empty={
          q || tab
            ? { icon: ArrowLeftRight, title: 'Nothing matches', description: 'Try another tab or search.' }
            : { icon: ArrowLeftRight, title: 'No transfers yet', description: 'Move surplus material to a site that needs it instead of buying more.', action: newButton }
        }
        mobileCard={(t) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{t.itemsSummary ?? 'Transfer'}</p>
              <p className="mt-0.5 flex items-center gap-1 truncate text-label text-slate-500">
                {t.fromProjectCode} <ArrowRight className="size-3" aria-label="to" /> {t.toProjectCode} · {formatDate(t.transferDate)}
              </p>
            </div>
            <StatusBadge status={t.status === 'posted' ? 'received' : t.status} size="sm" />
          </div>
        )}
      />
    </div>
  );
}
