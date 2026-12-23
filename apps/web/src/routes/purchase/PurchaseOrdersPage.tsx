import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ClipboardPlus, Plus, ShoppingCart, Truck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useTabParam } from '../../components/charts';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, buttonClass, Card, cn, DataTable, formatDate, LoadingState, Money, PageHeader, SearchInput, Select, TableToolbar, Tabs, type Column } from '../../components/ui';
import { useProjects } from '../../masterData';
import { todayIst } from '../../workflow';
import { PoForm } from './PoForm';
import { PoStatusBadge, ProgressBar } from './parts';
import { GRN_LISTS_KEY, grnKey, PO_LISTS_KEY, poDisplayStatus, PURCHASE_ORDERS_PATH, type GrnDetail, type GrnSummary, type PoSummary } from './types';

type Tab = '' | 'draft' | 'awaiting' | 'issued' | 'partial' | 'overdue' | 'received' | 'closed';

const TAB_OF = (p: PoSummary): Tab => {
  const s = poDisplayStatus(p);
  if (s === 'submitted' || s === 'verified') return 'awaiting';
  if (s === 'short_closed' || s === 'cancelled') return 'closed';
  return s as Tab;
};

/** An issued order still waiting for goods past its expected date. */
export const isOverdue = (p: Pick<PoSummary, 'status' | 'receiptStatus' | 'expectedDate'>, today = todayIst()) =>
  p.status === 'posted' && (p.receiptStatus === 'open' || p.receiptStatus === 'partial') && !!p.expectedDate && p.expectedDate < today;

/** Purchase orders with status tabs (draft to received), site and vendor filters and search. */
export function PurchaseOrdersPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>(useTabParam<Tab>(['draft', 'awaiting', 'issued', 'partial', 'overdue', 'received', 'closed']));
  const [projectId, setProjectId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: [...PO_LISTS_KEY, {}], queryFn: () => api<PoSummary[]>('/api/purchase-orders') });
  const projects = useProjects().data ?? [];
  const canCreate = !!me && can(me.role, 'purchase.manage');
  const office = me?.role !== 'supervisor';
  const vendors = [...new Map((list.data ?? []).map((p) => [p.vendorId, p.vendorName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));

  const filtered = (list.data ?? []).filter(
    (p) => (!projectId || p.projectId === projectId) && (!vendorId || p.vendorId === vendorId) && matches(q, p.docNo, p.vendorName, p.projectCode),
  );
  const inTab = (p: PoSummary, t: Tab) => (t === 'overdue' ? isOverdue(p) : TAB_OF(p) === t);
  const rows = filtered.filter((p) => !tab || inTab(p, tab));
  const count = (t: Tab) => (list.data ? filtered.filter((p) => inTab(p, t)).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? filtered.length : undefined },
    ...(office
      ? [
          { id: 'draft' as Tab, label: 'Draft', count: count('draft') },
          { id: 'awaiting' as Tab, label: 'Awaiting approval', count: count('awaiting') },
        ]
      : []),
    { id: 'issued' as Tab, label: 'Issued', count: count('issued') },
    { id: 'partial' as Tab, label: 'Partly received', count: count('partial') },
    { id: 'overdue' as Tab, label: 'Overdue', count: count('overdue') },
    { id: 'received' as Tab, label: 'Received', count: count('received') },
    { id: 'closed' as Tab, label: 'Closed', count: count('closed') },
  ];

  const columns: Column<PoSummary>[] = [
    { header: 'Date', cell: (p) => <span className="whitespace-nowrap tabular-nums">{formatDate(p.poDate)}</span>, width: '112px' },
    {
      header: 'Order',
      cell: (p) => (
        <Link to="/purchase-orders/$id" params={{ id: p.id }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {p.docNo ?? <span className="font-normal text-slate-400">Not issued</span>}
        </Link>
      ),
    },
    { header: 'Vendor', cell: (p) => <span title={p.vendorName} className="block max-w-[16rem] min-w-[11rem] truncate font-medium text-slate-900">{p.vendorName}</span> },
    { header: 'Site', hideOnSmall: true, cell: (p) => <span title={p.projectName} className="font-medium whitespace-nowrap text-slate-700">{p.projectCode}</span> },
    {
      header: 'Expected',
      hideOnSmall: true,
      cell: (p) =>
        p.expectedDate ? (
          <span className={cn('block whitespace-nowrap tabular-nums', isOverdue(p) ? 'font-medium text-red-700' : 'text-slate-600')}>
            {formatDate(p.expectedDate)}
            {isOverdue(p) && <span className="block text-label font-normal">Overdue</span>}
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    {
      header: 'Received',
      cell: (p) =>
        p.status === 'posted' ? (
          <div className="flex w-28 items-center gap-2">
            <ProgressBar pct={p.receivedPct ?? 0} label={`${p.docNo} received`} />
            <span className="w-9 shrink-0 text-right text-label text-slate-500 tabular-nums">{p.receivedPct ?? 0}%</span>
          </div>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    ...(office ? [{ header: 'Total', numeric: true, cell: (p: PoSummary) => <Money paise={p.totalPaise ?? 0} className="font-medium" /> }] : []),
    { header: 'Status', cell: (p) => <PoStatusBadge po={p} /> },
  ];

  const newButton = canCreate && (
    <Link to="/purchase-orders/new" className={buttonClass()}>
      <Plus className="size-4" aria-hidden="true" />
      New order
    </Link>
  );

  return (
    <div>
      <PageHeader title="Purchase orders" description="Orders to vendors, from approval to delivery at site." actions={newButton} />
      {canCreate && <WaitingDeliveries />}
      <Tabs label="Status" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Purchase orders"
        columns={columns}
        rows={rows}
        rowKey={(p) => p.id}
        loading={list.isPending}
        onRowClick={(p) => void navigate({ to: '/purchase-orders/$id', params: { id: p.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search order no., vendor or site" label="Search orders" />
            <Select aria-label="Site" wrapperClassName="min-w-0 flex-1 sm:w-52 sm:flex-none" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All sites</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.name}
                </option>
              ))}
            </Select>
            <Select aria-label="Vendor" wrapperClassName="min-w-0 flex-1 sm:w-56 sm:flex-none" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
              <option value="">All vendors</option>
              {vendors.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </TableToolbar>
        }
        empty={
          q || tab || projectId || vendorId
            ? { icon: ShoppingCart, title: 'No orders match', description: 'Try another tab, filter or search.' }
            : { icon: ShoppingCart, title: 'No purchase orders yet', description: 'Turn an approved indent into an order, or start one here.', action: newButton }
        }
        mobileCard={(p) => (
          <div className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium text-slate-900">{p.vendorName}</p>
                <p className={cn('mt-0.5 truncate text-label', isOverdue(p) ? 'text-red-700' : 'text-slate-500')}>
                  {p.docNo ?? 'Not issued'} · {p.projectCode}
                  {p.expectedDate ? ` · due ${formatDate(p.expectedDate)}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                {office && <Money paise={p.totalPaise ?? 0} className="text-[15px] font-semibold text-slate-900" />}
                <PoStatusBadge po={p} size="sm" />
              </div>
            </div>
            {p.status === 'posted' && <ProgressBar pct={p.receivedPct ?? 0} label={`${p.docNo} received`} />}
          </div>
        )}
      />
    </div>
  );
}

/** /purchase-orders/new, optionally ?indentId= to start from an approved indent. */
export function NewPoPage({ indentId }: { indentId?: string }) {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={PURCHASE_ORDERS_PATH}>All orders</BackLink>}
        title="New purchase order"
        description="Rates come from the vendor's agreed list; GST is worked out from the vendor's and the site's states."
      />
      <PoForm indentId={indentId} onSaved={(p) => void navigate({ to: '/purchase-orders/$id', params: { id: p.id } })} onCancel={() => void navigate({ to: PURCHASE_ORDERS_PATH })} />
    </div>
  );
}

/**
 * Pass 9, 1.5: deliveries the site recorded without an order. Each waits for the office to
 * make its order; once that order is approved the delivery can be recorded into stock.
 */
function WaitingDeliveries() {
  const waiting = useQuery({ queryKey: [...GRN_LISTS_KEY, { waitingForOrder: true }], queryFn: () => api<GrnSummary[]>('/api/grns?waitingForOrder=true') });
  if (waiting.error) return <ErrorBanner error={waiting.error} />;
  if (!waiting.data?.length) return null;
  return (
    <Card title="Deliveries waiting for an order" titleId="waiting-deliveries" aria-labelledby="waiting-deliveries" className="mb-5" flush>
      <ul className="divide-y divide-slate-100">
        {waiting.data.map((g) => (
          <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-medium text-slate-900">{g.vendorName}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                <Link to="/deliveries/$id" params={{ id: g.id }} className="hover:text-blue-700 hover:underline">
                  {formatDate(g.grnDate)} · {g.projectCode}
                  {g.challanNo ? ` · challan ${g.challanNo}` : ''}
                </Link>
                {g.itemsSummary ? ` · ${g.itemsSummary}` : ''}
              </p>
            </div>
            {g.orderId ? (
              <Link to="/purchase-orders/$id" params={{ id: g.orderId }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                <Truck className="size-4" aria-hidden="true" />
                Open its order
              </Link>
            ) : (
              <Link to="/purchase-orders/from-delivery/$grnId" params={{ grnId: g.id }} className={buttonClass({ size: 'sm' })}>
                <ClipboardPlus className="size-4" aria-hidden="true" />
                Make the order from this delivery
              </Link>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** /purchase-orders/from-delivery/$grnId: the order for a delivery that came without one. */
export function NewPoFromDeliveryPage({ grnId }: { grnId: string }) {
  const navigate = useNavigate();
  const grn = useQuery({ queryKey: grnKey(grnId), queryFn: () => api<GrnDetail>(`/api/grns/${grnId}`) });
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={PURCHASE_ORDERS_PATH}>All orders</BackLink>}
        title="Order for a delivery"
        description="The supplier, site, items and quantities come from the delivery. Add the rates and send it for approval."
      />
      <ErrorBanner error={grn.error} />
      {grn.data ? (
        grn.data.waitingForOrder ? (
          <PoForm fromGrn={grn.data} onSaved={(p) => void navigate({ to: '/purchase-orders/$id', params: { id: p.id } })} onCancel={() => void navigate({ to: PURCHASE_ORDERS_PATH })} />
        ) : (
          <p className="text-sm text-slate-600">
            This delivery no longer waits for an order.{' '}
            <Link to="/deliveries/$id" params={{ id: grnId }} className="font-medium text-blue-700 underline">Open the delivery</Link>
          </p>
        )
      ) : (
        !grn.error && <LoadingState />
      )}
    </div>
  );
}
