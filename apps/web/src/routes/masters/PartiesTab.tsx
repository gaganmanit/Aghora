import { formatINR, PARTY_TYPES, type PartyType } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { DataTable, type Column } from '../../components/DataTable';
import { Drawer } from '../../components/Drawer';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { Tabs } from '../../components/Tabs';
import { btnPrimary, btnSmall } from '../../components/ui';
import { PartyForm } from './PartyForm';
import type { Party } from './types';

const LABELS: Record<PartyType, string> = { client: 'Client', vendor: 'Vendor', contractor: 'Contractor', labour: 'Labour', partner: 'Partner' };
const TABS = PARTY_TYPES.map((t) => ({ id: t, label: LABELS[t] }));

export function PartiesTab() {
  const qc = useQueryClient();
  const [type, setType] = useState<PartyType>('client');
  const [editing, setEditing] = useState<Party | 'new' | null>(null);
  const list = useQuery({ queryKey: ['parties', type], queryFn: () => api<Party[]>(`/api/parties?type=${type}`) });

  const setActive = useMutation({
    mutationFn: (p: Party) => api<Party>(`/api/parties/${p.id}`, { method: 'PATCH', body: { active: !p.active } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['parties'] }),
  });

  const columns: Column<Party>[] = [
    { header: 'Name', cell: (p) => p.name },
    { header: type === 'labour' ? 'Trade' : 'GSTIN', cell: (p) => (type === 'labour' ? (p.trade ?? '') : (p.gstin ?? '')) },
    { header: 'Phone', cell: (p) => p.phone ?? '' },
    ...(type === 'labour' ? [{ header: 'Daily rate', numeric: true, cell: (p: Party) => (p.dailyRatePaise == null ? '' : formatINR(p.dailyRatePaise)) }] : []),
    ...(type === 'partner' ? [{ header: 'Profit share', numeric: true, cell: (p: Party) => (p.profitShareBps == null ? '' : `${p.profitShareBps / 100}%`) }] : []),
    { header: 'Status', cell: (p) => <StatusBadge status={p.active ? 'active' : 'inactive'} /> },
    {
      header: 'Actions',
      cell: (p) => (
        <div className="flex gap-2">
          <button className={btnSmall} onClick={() => setEditing(p)}>Edit</button>
          <button className={btnSmall} disabled={setActive.isPending} onClick={() => setActive.mutate(p)}>
            {p.active ? 'Deactivate' : 'Activate'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <Tabs label="Party type" tabs={TABS} value={type} onChange={setType} />
      <div className="flex justify-end">
        <button className={btnPrimary} onClick={() => setEditing('new')}>Add {LABELS[type].toLowerCase()}</button>
      </div>
      <ErrorBanner error={list.error ?? setActive.error} />
      {list.isPending ? <p>Loading…</p> : <DataTable columns={columns} rows={list.data ?? []} rowKey={(p) => p.id} empty={`No ${LABELS[type].toLowerCase()} parties yet.`} />}
      {editing && (
        <Drawer title={editing === 'new' ? `New ${LABELS[type].toLowerCase()}` : `Edit ${editing.name}`} onClose={() => setEditing(null)}>
          <PartyForm key={editing === 'new' ? `new-${type}` : editing.id} type={type} party={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />
        </Drawer>
      )}
    </div>
  );
}
