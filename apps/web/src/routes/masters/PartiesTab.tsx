import { formatINR, gstinPanMismatch, PARTY_TYPES, type PartyType } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Contact, Plus } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Avatar, Button, ConfirmDialog, DataTable, Drawer, SearchInput, SegmentedTabs, StatusBadge, TableToolbar, toast, type Column } from '../../components/ui';
import { PartyForm } from './PartyForm';
import { PartyExportButton, PartyImportButton } from './PartyImport';
import type { Party } from './types';

const LABELS: Record<PartyType, string> = { client: 'Client', vendor: 'Vendor', contractor: 'Contractor', labour: 'Labour', partner: 'Partner' };
const PLURAL: Record<PartyType, string> = { client: 'Clients', vendor: 'Vendors', contractor: 'Contractors', labour: 'Labour', partner: 'Partners' };
const TABS = PARTY_TYPES.map((t) => ({ id: t, label: PLURAL[t] }));

export function PartiesTab() {
  const qc = useQueryClient();
  const [type, setType] = useState<PartyType>('client');
  const [editing, setEditing] = useState<Party | 'new' | null>(null);
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['parties', type], queryFn: () => api<Party[]>(`/api/parties?type=${type}`) });

  // Review: a labourer who is still owed wages is made inactive only after a second, confirmed step.
  const [owed, setOwed] = useState<{ party: Party; message: string } | null>(null);
  const setActive = useMutation({
    mutationFn: ({ p, confirm }: { p: Party; confirm?: boolean }) =>
      api<Party>(`/api/parties/${p.id}`, { method: 'PATCH', body: confirm ? { active: !p.active, confirmBalanceDue: true } : { active: !p.active } }),
    onSuccess: (_r, { p }) => {
      setOwed(null);
      toast.success(p.active ? `${p.name} deactivated` : `${p.name} activated`);
      return qc.invalidateQueries({ queryKey: ['parties'] });
    },
    onError: (e, { p, confirm }) => {
      if (!confirm && e instanceof ApiError && e.code === 'LABOUR_BALANCE_DUE') setOwed({ party: p, message: e.message });
    },
  });
  const activeError = setActive.error instanceof ApiError && setActive.error.code === 'LABOUR_BALANCE_DUE' && owed ? null : setActive.error;

  const needle = q.trim().toLowerCase();
  const rows = (list.data ?? []).filter((p) => !needle || [p.name, p.gstin, p.phone, p.trade].some((t) => t?.toLowerCase().includes(needle)));
  const label = LABELS[type].toLowerCase();

  const columns: Column<Party>[] = [
    {
      header: 'Name',
      cell: (p) => (
        <div className="flex items-center gap-3">
          <Avatar name={p.name} size="sm" />
          <div className="min-w-0">
            <p className="truncate font-medium text-slate-900">{p.name}</p>
            {p.address && <p className="max-w-xs truncate text-label text-slate-500">{p.address}</p>}
          </div>
        </div>
      ),
    },
    {
      header: type === 'labour' ? 'Trade' : 'GSTIN',
      cell: (p) =>
        type === 'labour' ? (
          (p.trade ?? <span className="text-slate-300">—</span>)
        ) : p.gstin ? (
          <span className="tabular-nums tracking-wide">
            {p.gstin}
            {/* Review I-3: saved before the PAN rule. */}
            {gstinPanMismatch(p) && <span className="block text-xs font-medium tracking-normal text-amber-800">PAN does not match the GSTIN</span>}
          </span>
        ) : (
          <span className="text-slate-300">—</span>
        ),
    },
    { header: 'Phone', cell: (p) => (p.phone ? <span className="tabular-nums">{p.phone}</span> : <span className="text-slate-300">—</span>) },
    ...(type === 'labour' ? [{ header: 'Daily rate', numeric: true, cell: (p: Party) => (p.dailyRatePaise == null ? '' : formatINR(p.dailyRatePaise)) }] : []),
    ...(type === 'partner' ? [{ header: 'Profit share', numeric: true, cell: (p: Party) => (p.profitShareBps == null ? '' : `${p.profitShareBps / 100}%`) }] : []),
    { header: 'Status', cell: (p) => <StatusBadge status={p.active ? 'active' : 'inactive'} /> },
    {
      header: 'Actions',
      srOnlyHeader: true,
      width: '1px',
      cell: (p) => (
        <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => setEditing(p)}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" disabled={setActive.isPending} onClick={() => setActive.mutate({ p })}>
            {p.active ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <SegmentedTabs label="Party type" tabs={TABS} value={type} onChange={(t) => (setType(t), setQ(''))} />
      <ErrorBanner error={list.error ?? activeError} />
      <DataTable
        label={PLURAL[type]}
        columns={columns}
        rows={rows}
        rowKey={(p) => p.id}
        loading={list.isPending}
        toolbar={
          <TableToolbar className="justify-between">
            <SearchInput value={q} onChange={setQ} placeholder={`Search ${PLURAL[type].toLowerCase()}`} label={`Search ${PLURAL[type].toLowerCase()}`} className="sm:max-w-sm" />
            <div className="flex flex-wrap gap-2">
              {type !== 'labour' && type !== 'partner' && <PartyExportButton type={type} />}
              {type !== 'labour' && type !== 'partner' && <PartyImportButton />}
              <Button icon={Plus} onClick={() => setEditing('new')}>
                Add {label}
              </Button>
            </div>
          </TableToolbar>
        }
        empty={{
          icon: Contact,
          title: q ? `No ${label} parties match` : `No ${label} parties yet`,
          description: q ? 'Try a different search.' : undefined,
        }}
      />
      {owed && (
        <ConfirmDialog
          title={`Make ${owed.party.name} inactive?`}
          description={owed.message}
          confirmLabel="Make inactive anyway"
          danger
          pending={setActive.isPending}
          onConfirm={() => setActive.mutate({ p: owed.party, confirm: true })}
          onClose={() => setOwed(null)}
        />
      )}
      {editing && (
        <Drawer title={editing === 'new' ? `New ${label}` : `Edit ${editing.name}`} onClose={() => setEditing(null)}>
          <PartyForm key={editing === 'new' ? `new-${type}` : editing.id} type={type} party={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />
        </Drawer>
      )}
    </div>
  );
}
