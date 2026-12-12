import { WASTAGE_REASON_LABEL } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Camera, PackageX, Plus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, buttonClass, DataTable, formatDate, Money, PageHeader, SearchInput, StatusBadge, TableToolbar, Tabs, type Column } from '../../components/ui';
import { can } from '@aghora/shared';
import { StockControlTabs, StockFigures } from './StockControlTabs';
import { listKey, qtyUnit, STOCK_CONTROL_PATH, type WastageRow } from './types';

type Tab = '' | 'draft' | 'submitted' | 'posted';

/** Material lost at site (damage, theft, expiry): logged with a photo, approved by a manager, posted at average cost. */
export function WastagePage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: listKey('wastage'), queryFn: () => api<WastageRow[]>('/api/wastage') });
  const canLog = !!me && can(me.role, 'wastage.log');
  const office = me?.role !== 'supervisor';

  const filtered = (list.data ?? []).filter((w) => w.status !== 'cancelled' || tab === '').filter((w) => matches(q, w.docNo, w.itemName, w.projectCode, w.contractorName, w.note));
  const rows = filtered.filter((w) => !tab || w.status === tab);
  const count = (t: Tab) => (list.data ? filtered.filter((w) => w.status === t).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    { id: 'submitted' as Tab, label: 'Awaiting approval', count: count('submitted') },
    { id: 'posted' as Tab, label: 'Approved', count: count('posted') },
  ];

  const columns: Column<WastageRow>[] = [
    { header: 'Date', cell: (w) => <span className="whitespace-nowrap tabular-nums">{formatDate(w.wastageDate)}</span>, width: '112px' },
    {
      header: 'Item',
      cell: (w) => (
        <Link to="/stock-control/wastage/$id" params={{ id: w.id }} className="font-medium text-slate-900 hover:text-blue-700 hover:underline">
          {w.itemName}
        </Link>
      ),
    },
    { header: 'Qty', numeric: true, cell: (w) => <span className="whitespace-nowrap">{qtyUnit(w.qty, w.uom)}</span> },
    { header: 'Reason', cell: (w) => <span className="whitespace-nowrap text-slate-700">{WASTAGE_REASON_LABEL[w.reason]}</span> },
    { header: 'Site', hideOnSmall: true, cell: (w) => <span className="font-medium whitespace-nowrap text-slate-700">{w.projectCode}</span> },
    { header: 'Contractor', hideOnSmall: true, cell: (w) => (w.contractorName ? <span className="text-slate-700">{w.contractorName}</span> : <span className="text-slate-300">—</span>) },
    ...(office
      ? [
          {
            header: 'Value',
            numeric: true,
            cell: (w: WastageRow) => (
              <span className="whitespace-nowrap">
                <Money paise={w.valuePaise} className="font-medium" />
                {w.valueIsEstimate && w.status !== 'cancelled' && <span className="ml-1 text-label text-slate-400">est.</span>}
              </span>
            ),
          },
        ]
      : []),
    { header: 'No.', hideOnSmall: true, cell: (w) => <span className="whitespace-nowrap text-slate-600 tabular-nums">{w.docNo ?? '—'}</span> },
    { header: 'Status', cell: (w) => <StatusBadge status={w.status} /> },
  ];

  const newButton = canLog && (
    <Link to="/stock-control/wastage/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      Log wastage
    </Link>
  );

  return (
    <div>
      <PageHeader title="Stock control" description="Wastage, physical stock audits, transfers between sites and the stock reconciliation." actions={newButton} tabs={<StockControlTabs />} />
      <StockFigures />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Wastage"
        columns={columns}
        rows={rows}
        rowKey={(w) => w.id}
        loading={list.isPending}
        onRowClick={(w) => void navigate({ to: '/stock-control/wastage/$id', params: { id: w.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search item, site, contractor or number" label="Search wastage" />
          </TableToolbar>
        }
        empty={
          q || tab
            ? { icon: PackageX, title: 'Nothing matches', description: 'Try another tab or search.' }
            : { icon: PackageX, title: 'No wastage logged', description: 'Log material that is damaged, stolen or spoilt, with a photo, so the books match the site.', action: newButton }
        }
        mobileCard={(w) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">
                {qtyUnit(w.qty, w.uom)} {w.itemName}
              </p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {WASTAGE_REASON_LABEL[w.reason]} · {w.projectCode} · {formatDate(w.wastageDate)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <StatusBadge status={w.status} size="sm" />
              {w.status === 'draft' && !w.photoCount && (
                <Badge tone="amber" size="sm">
                  <Camera className="size-3" aria-hidden="true" /> Photo needed
                </Badge>
              )}
            </div>
          </div>
        )}
      />
    </div>
  );
}

export const WASTAGE_HOME = STOCK_CONTROL_PATH;
