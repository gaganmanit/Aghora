import { can, type VerificationStatus } from '@aghora/shared';
import { useNavigate } from '@tanstack/react-router';
import { Plus, Store } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Avatar, Button, DataTable, Drawer, formatDate, Money, PageHeader, SearchInput, TableToolbar, Tabs, type Column } from '../../components/ui';
import { stateLabel } from '../../states';
import { PartyForm } from '../masters/PartyForm';
import { useVendors, VerificationBadge } from './parts';
import type { VendorRow } from './types';

type Tab = VerificationStatus | '';

/** Vendors with their verification state, mapped items and open orders. */
export function VendorsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const list = useVendors();
  const canAdd = !!me && can(me.role, 'masters.write');

  const all = (list.data ?? []).filter((v) => matches(q, v.name, v.tradeName, v.gstin, v.phone));
  const rows = all.filter((v) => !tab || v.verificationStatus === tab);
  const count = (s: VerificationStatus) => (list.data ? all.filter((v) => v.verificationStatus === s).length : undefined);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? all.length : undefined },
    { id: 'verified' as Tab, label: 'Verified', count: count('verified') },
    { id: 'unverified' as Tab, label: 'Not verified', count: count('unverified') },
    { id: 'rejected' as Tab, label: 'Rejected', count: count('rejected') },
  ];

  const columns: Column<VendorRow>[] = [
    {
      header: 'Vendor',
      cell: (v) => (
        <div className="flex items-center gap-3">
          <Avatar name={v.name} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-900">{v.name}</p>
            <p className="truncate text-label text-slate-500">{[v.tradeName, v.phone].filter(Boolean).join(' · ') || '—'}</p>
          </div>
        </div>
      ),
    },
    {
      header: 'GSTIN',
      hideOnSmall: true,
      cell: (v) => (
        <div className="min-w-0">
          <p className="font-mono text-[13px] text-slate-700">{v.gstin ?? <span className="font-sans text-slate-400">Unregistered</span>}</p>
          <p className="text-label text-slate-500">{v.stateCode ? stateLabel(v.stateCode) : 'State not set'}</p>
        </div>
      ),
    },
    { header: 'Items', numeric: true, hideOnSmall: true, cell: (v) => (v.itemCount ? v.itemCount : <span className="text-slate-300">—</span>) },
    { header: 'Credit', numeric: true, hideOnSmall: true, cell: (v) => (v.creditDays != null ? `${v.creditDays} days` : <span className="text-slate-300">—</span>) },
    {
      header: 'Open orders',
      numeric: true,
      cell: (v) =>
        v.openOrders ? (
          <span className="inline-flex flex-col items-end">
            <Money paise={v.openValuePaise} className="font-medium" />
            <span className="text-label text-slate-500">
              {v.openOrders} {v.openOrders === 1 ? 'order' : 'orders'}
            </span>
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    {
      header: 'Verification',
      cell: (v) => (
        <span className="inline-flex flex-col items-start gap-0.5">
          <VerificationBadge status={v.verificationStatus} />
          {v.verifiedAt && <span className="text-label text-slate-500 tabular-nums">{formatDate(v.verifiedAt.slice(0, 10))}</span>}
        </span>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Vendors"
        description="Suppliers of material, their site-verified status and agreed rates."
        actions={
          canAdd && (
            <Button icon={Plus} onClick={() => setAdding(true)}>
              Add vendor
            </Button>
          )
        }
      />
      <Tabs label="Verification" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Vendors"
        columns={columns}
        rows={rows}
        rowKey={(v) => v.id}
        loading={list.isPending}
        onRowClick={(v) => void navigate({ to: '/vendors/$id', params: { id: v.id } })}
        pageSize={25}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search name, GSTIN or phone" label="Search vendors" />
          </TableToolbar>
        }
        empty={
          q || tab
            ? { icon: Store, title: 'No vendors match', description: 'Try another tab or search.' }
            : { icon: Store, title: 'No vendors yet', description: 'Add the shops and yards you buy material from.' }
        }
        mobileCard={(v) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{v.name}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {[v.gstin ?? 'Unregistered', v.itemCount ? `${v.itemCount} items` : null].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <VerificationBadge status={v.verificationStatus} size="sm" />
              {v.openOrders > 0 && <Money paise={v.openValuePaise} className="text-label font-medium text-slate-700" />}
            </div>
          </div>
        )}
      />
      {adding && (
        <Drawer title="Add vendor" description="It starts as not verified until someone visits the shop or yard." onClose={() => setAdding(false)}>
          <PartyForm type="vendor" onDone={() => setAdding(false)} />
        </Drawer>
      )}
    </div>
  );
}
