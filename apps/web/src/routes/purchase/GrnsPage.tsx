import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { PackageCheck, Plus, Truck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useTabParam } from '../../components/charts';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Badge, buttonClass, DataTable, formatDate, Money, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import { GrnForm } from './GrnForm';
import { DELIVERIES_PATH, GRN_LISTS_KEY, type GrnSummary } from './types';

type Tab = '' | 'draft' | 'posted' | 'rejection';

/** A delivery's status in words: a posted GRN is "Received". */
export const grnStatus = (s: string) => (s === 'posted' ? 'received' : s);

/** Deliveries received at site (GRNs) with tabs, a site filter and search. */
export function GrnsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>(useTabParam<Tab>(['draft', 'posted', 'rejection']));
  const [projectId, setProjectId] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: [...GRN_LISTS_KEY, {}], queryFn: () => api<GrnSummary[]>('/api/grns') });
  const projects = useProjects().data ?? [];
  const canCreate = !!me && can(me.role, 'grn.create');
  const office = me?.role !== 'supervisor';

  const filtered = (list.data ?? []).filter(
    (g) => (!projectId || g.projectId === projectId) && matches(q, g.docNo, g.poNo, g.vendorName, g.challanNo, g.vehicleNo, g.itemsSummary),
  );
  const inTab = (g: GrnSummary, t: Tab) => (t === 'rejection' ? g.hasRejection : g.status === t);
  const rows = filtered.filter((g) => !tab || inTab(g, tab));
  const count = (t: Tab) => (list.data ? filtered.filter((g) => inTab(g, t)).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
    { id: 'posted' as Tab, label: 'Received', count: count('posted') },
    { id: 'rejection' as Tab, label: 'With rejections', count: count('rejection') },
  ];

  const columns: Column<GrnSummary>[] = [
    { header: 'Date', cell: (g) => <span className="whitespace-nowrap tabular-nums">{formatDate(g.grnDate)}</span>, width: '112px' },
    {
      header: 'Delivery',
      cell: (g) => (
        <Link to="/deliveries/$id" params={{ id: g.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {g.docNo ?? 'Draft'}
        </Link>
      ),
    },
    {
      header: 'Against',
      hideOnSmall: true,
      cell: (g) =>
        g.purchaseOrderId ? (
          <Link to="/purchase-orders/$id" params={{ id: g.purchaseOrderId }} className="whitespace-nowrap text-slate-600 tabular-nums hover:text-blue-700 hover:underline">
            {g.poNo}
          </Link>
        ) : (
          <Badge tone="amber" size="sm">Waiting for an order</Badge>
        ),
    },
    { header: 'Vendor', cell: (g) => <span className="line-clamp-1 max-w-[14rem] font-medium text-slate-900">{g.vendorName}</span> },
    { header: 'Site', hideOnSmall: true, cell: (g) => <span className="font-medium whitespace-nowrap text-slate-700">{g.projectCode}</span> },
    {
      header: 'Items',
      cell: (g) => (
        <span className="flex items-center gap-2">
          <span className="line-clamp-1 max-w-[18rem] text-slate-700">{g.itemsSummary ?? '—'}</span>
          {g.hasRejection && <Badge tone="amber" size="sm">Rejection</Badge>}
        </span>
      ),
    },
    { header: 'Challan', hideOnSmall: true, cell: (g) => (g.challanNo ? <span className="text-slate-600">{g.challanNo}</span> : <span className="text-slate-300">—</span>) },
    ...(office ? [{ header: 'Accepted value', numeric: true, cell: (g: GrnSummary) => (g.status === 'posted' ? <Money paise={g.acceptedValuePaise ?? 0} className="font-medium" /> : <span className="text-slate-300">—</span>) }] : []),
    { header: 'Status', cell: (g) => <StatusBadge status={grnStatus(g.status)} /> },
  ];

  const newButton = canCreate && (
    <>
      {/* Pass 9, 1.5: sand or bricks that came on a phone call, before the office made the order. */}
      <Link to="/deliveries/without-order" className={buttonClass({ variant: 'secondary' })}>
        <Truck className="size-4" aria-hidden="true" />
        Delivery without an order
      </Link>
      <Link to="/deliveries/new" className={buttonClass()}>
        <Plus className="size-4" aria-hidden="true" />
        Record delivery
      </Link>
    </>
  );

  return (
    <div>
      <PageHeader title="Deliveries" description="Material received at site against purchase orders (GRN)." actions={newButton} />
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Deliveries"
        columns={columns}
        rows={rows}
        rowKey={(g) => g.id}
        loading={list.isPending}
        onRowClick={(g) => void navigate({ to: '/deliveries/$id', params: { id: g.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search GRN, PO, vendor, challan or vehicle" label="Search deliveries" />
            {projects.length > 1 && (
              <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">All sites</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              </Select>
            )}
          </TableToolbar>
        }
        empty={
          q || tab || projectId
            ? { icon: PackageCheck, title: 'No deliveries match', description: 'Try another tab, site or search.' }
            : { icon: PackageCheck, title: 'No deliveries yet', description: 'Record material as it arrives at site, against its purchase order.', action: newButton }
        }
        mobileCard={(g) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{g.itemsSummary ?? g.vendorName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {g.docNo ?? 'Draft'} · {g.vendorName} · {formatDate(g.grnDate)}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <StatusBadge status={grnStatus(g.status)} size="sm" />
              {g.hasRejection && <Badge tone="amber" size="sm">Rejection</Badge>}
            </div>
          </div>
        )}
      />
    </div>
  );
}

/** /deliveries/new, optionally ?poId= from the order's page. */
export function NewGrnPage({ poId }: { poId?: string }) {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={DELIVERIES_PATH}>All deliveries</BackLink>} title="Record delivery" description="Count what came, note anything refused, and photograph the challan." />
      <GrnForm
        poId={poId}
        onSelectOrder={id => void navigate({ to: '/deliveries/new', search: { poId: id || undefined }, replace: true })}
        onDone={(g) => void navigate({ to: '/deliveries/$id', params: { id: g.id } })}
      />
    </div>
  );
}
