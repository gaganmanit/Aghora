import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Boxes, CircleCheck, FileBadge, Layers, Pencil, Percent, Receipt, Ruler, ShieldCheck, Store, TriangleAlert, Warehouse } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { DocLoadError } from '../../components/DocLoadError';
import { Badge, BackLink, Button, Card, DataTable, DetailList, DocPageSkeleton, formatDate, PageHeader, toast, type Column } from '../../components/ui';
import { ErrorBanner } from '../../components/ErrorBanner';
import { bpsLabel, byId, useProjects } from '../../masterData';
import { ItemDrawer } from './ItemsPage';
import { VerificationBadge } from './parts';
import { usePurchaseHistory, type PurchaseHistoryRow } from './lastRate';
import { CATEGORY_LABEL, fmtQty, itemKey, ITEMS_PATH, qtyUnit, type ItemDetail } from './types';

/** One item: its master data, the vendors that supply it at what rate, and stock per site. */
export function ItemDetailPage({ id }: { id: string }) {
  const q = useQuery({ queryKey: itemKey(id), queryFn: () => api<ItemDetail>(`/api/items/${id}`) });
  const me = useMe().data;
  const projects = byId(useProjects().data);
  const [editing, setEditing] = useState(false);
  if (q.error) return <DocLoadError error={q.error} backTo={ITEMS_PATH} backLabel="All items" />;
  if (!q.data || !me) return <DocPageSkeleton />;
  const item = q.data;
  const office = me.role !== 'supervisor';
  const reorder = item.reorderLevel ? Number(item.reorderLevel) : null;

  const vendorCols: Column<ItemDetail['vendors'][number]>[] = [
    {
      header: 'Vendor',
      cell: (v) => (
        <Link to="/vendors/$id" params={{ id: v.vendorId }} className="block min-w-40 font-medium text-slate-900 hover:text-blue-700 hover:underline">
          {v.vendorName}
        </Link>
      ),
    },
    { header: 'Verification', hideOnSmall: true, cell: (v) => <VerificationBadge status={v.verificationStatus} size="sm" /> },
    { header: 'Rate', numeric: true, cell: (v) => <span className="font-medium text-slate-900">{formatINR(v.ratePaise)}</span> },
    { header: 'GST', numeric: true, cell: (v) => bpsLabel(v.gstBps) },
    {
      header: 'Preference',
      cell: (v) =>
        !v.active ? (
          <span className="text-label text-slate-400">Not in use</span>
        ) : v.preferredRank === 1 ? (
          <span className="inline-flex items-center gap-1 text-label font-medium text-emerald-700">
            <CircleCheck className="size-3.5" aria-hidden="true" /> Preferred
          </span>
        ) : (
          <span className="text-label text-slate-500">Choice {v.preferredRank}</span>
        ),
    },
    { header: 'Valid from', hideOnSmall: true, cell: (v) => <span className="whitespace-nowrap text-slate-600 tabular-nums">{formatDate(v.validFrom)}</span> },
  ];

  const stockCols: Column<ItemDetail['stock'][number]>[] = [
    {
      header: 'Project',
      cell: (s) => {
        const p = projects.get(s.projectId);
        return p ? (
          <span>
            <span className="font-medium text-slate-900">{p.code}</span> <span className="text-slate-500">{p.name}</span>
          </span>
        ) : (
          '—'
        );
      },
    },
    {
      header: 'On hand',
      numeric: true,
      cell: (s) => (
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-900">
          {reorder !== null && Number(s.qty) <= reorder && <TriangleAlert className="size-3.5 text-amber-600" aria-label="Low stock" />}
          {qtyUnit(s.qty, item.uom)}
        </span>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={ITEMS_PATH}>All items</BackLink>}
        title={item.name}
        badge={item.active ? <Badge tone="green" dot>Active</Badge> : <Badge tone="slate">Inactive</Badge>}
        meta={
          <>
            <span className="font-mono text-[13px]">{item.code}</span>
            <span aria-hidden="true">·</span>
            <span>{CATEGORY_LABEL[item.category]}</span>
          </>
        }
        actions={
          can(me.role, 'purchase.manage') && (
            <Button variant="secondary" icon={Pencil} onClick={() => setEditing(true)}>
              Edit item
            </Button>
          )
        }
      />
      <div className="space-y-5">
        <Card flush>
          <DetailList
            columns={4}
            items={[
              { label: 'Unit', icon: Ruler, value: item.uom },
              { label: 'HSN/SAC', icon: FileBadge, value: item.hsnSac ?? <span className="text-amber-700">Not set</span> },
              { label: 'GST rate', icon: Percent, value: bpsLabel(item.gstBps) },
              { label: 'Reorder level', icon: Layers, value: item.reorderLevel ? `${fmtQty(item.reorderLevel)} ${item.uom}` : <span className="text-slate-400">Not set</span> },
              // Pass 13, 1.6: the office marks the items whose deliveries need a test certificate.
              { label: 'Test certificate', icon: ShieldCheck, value: <CertificateFlag id={item.id} on={!!item.needsCertificate} canChange={can(me.role, 'purchase.manage')} /> },
            ]}
          />
        </Card>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start">
          {office && (
            <Card flush title={<span id="iv-h">Vendors and rates</span>} description="Preferred first; the rate is prefilled on purchase orders." aria-labelledby="iv-h">
              <DataTable
                bare
                label="Vendors and rates"
                columns={vendorCols}
                rows={item.vendors}
                rowKey={(v) => v.id}
                empty={{ icon: Store, title: 'No vendor rates', description: 'Add a rate from a vendor’s page.' }}
              />
            </Card>
          )}
          <Card flush title={<span id="is-h">Stock at sites</span>} description="Accepted deliveries less issues to work." aria-labelledby="is-h">
            <DataTable
              bare
              label="Stock at sites"
              columns={stockCols}
              rows={item.stock}
              rowKey={(s) => s.projectId}
              empty={{ icon: item.stock.length ? Boxes : Warehouse, title: 'No stock at any site', description: 'Deliveries of this item will show here.' }}
            />
          </Card>
        </div>
      </div>
      {office && <LastOrders itemId={item.id} uom={item.uom} />}
      {editing && <ItemDrawer item={item} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** Pass 8, 1.7: the last 10 issued orders for the item and what we paid (office only). */
function LastOrders({ itemId, uom }: { itemId: string; uom: string }) {
  const history = usePurchaseHistory(itemId, 10);
  const cols: Column<PurchaseHistoryRow>[] = [
    {
      header: 'Order',
      cell: (r) => (
        <Link to="/purchase-orders/$id" params={{ id: r.poId }} className="font-medium whitespace-nowrap text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
          {r.poNo ?? 'Order'}
        </Link>
      ),
    },
    { header: 'Date', cell: (r) => <span className="whitespace-nowrap text-slate-600 tabular-nums">{formatDate(r.date)}</span> },
    { header: 'Vendor', cell: (r) => r.vendorName },
    { header: 'Site', hideOnSmall: true, cell: (r) => r.projectCode },
    { header: 'Quantity', numeric: true, hideOnSmall: true, cell: (r) => qtyUnit(r.qty, uom) },
    { header: 'Rate', numeric: true, cell: (r) => <span className="font-medium text-slate-900">{formatINR(r.ratePaise)}</span> },
  ];
  return (
    <Card flush className="mt-5" title={<span id="ih-h">Last 10 orders</span>} description="Issued orders, newest first, at the rate approved." aria-labelledby="ih-h">
      <DataTable
        bare
        label="Last 10 orders"
        columns={cols}
        rows={history.data?.rows ?? []}
        rowKey={(r) => `${r.poId}-${r.date}-${r.ratePaise}-${r.qty}`}
        loading={history.isLoading}
        empty={{ icon: Receipt, title: 'No orders yet', description: 'Issued purchase orders for this item will show here.' }}
      />
    </Card>
  );
}

/** Pass 13, 1.6: whether deliveries of the item ask for brand, batch and a certificate, with the office's switch. */
function CertificateFlag({ id, on, canChange }: { id: string; on: boolean; canChange: boolean }) {
  const qc = useQueryClient();
  const flip = useMutation({
    mutationFn: () => api(`/api/items/${id}`, { method: 'PATCH', body: { needsCertificate: !on } }),
    onSuccess: async () => {
      toast.success(on ? 'Deliveries no longer ask for a certificate' : 'Deliveries now ask for brand, batch and a certificate');
      await qc.invalidateQueries({ queryKey: itemKey(id) });
    },
  });
  return (
    <span className="flex flex-col items-start gap-1">
      <span>{on ? 'Needs a certificate' : 'Not asked'}</span>
      {canChange && (
        <Button size="sm" variant="secondary" loading={flip.isPending} onClick={() => flip.mutate()}>
          {on ? 'Stop asking' : 'Ask on deliveries'}
        </Button>
      )}
      <ErrorBanner error={flip.error} />
    </span>
  );
}
