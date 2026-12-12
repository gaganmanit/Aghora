import { can } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Scale } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Checkbox, DataTable, Drawer, Field, Input, PageHeader, SearchInput, Select, StatusBadge, TableToolbar, toast, type Column } from '../../components/ui';
import { useItems } from '../purchase/parts';
import { ContractorTabs } from './ContractorsPage';
import { fmtQty, useNorms } from './parts';
import { NORMS_KEY, type Norm } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;

/**
 * Material norms: how much of a material one unit of work should use (e.g. 0.045 bag of
 * cement per sq ft of 12 mm plaster). The daily report checks what was issued to each
 * contractor against the work they reported, with the tolerance set here.
 */
export function NormsPage() {
  const me = useMe().data;
  const norms = useNorms();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Norm | 'new' | null>(null);
  const canManage = !!me && can(me.role, 'norms.manage');
  const rows = (norms.data ?? []).filter((n) => matches(q, n.name, n.itemName, n.activityUom));

  const columns: Column<Norm>[] = [
    {
      header: 'Norm',
      cell: (n) => <span className="block min-w-52 font-medium text-slate-900">{n.name}</span>,
    },
    {
      header: 'Material',
      cell: (n) => <span className="text-slate-700">{n.itemName}</span>,
    },
    {
      header: 'Per unit of work',
      numeric: true,
      cell: (n) => (
        <span className="whitespace-nowrap">
          <span className="font-semibold text-slate-900">{fmtQty(n.qtyPerUnit)}</span> {n.itemUom} <span className="text-slate-500">per {n.activityUom}</span>
        </span>
      ),
    },
    { header: 'Tolerance', numeric: true, cell: (n) => `± ${n.tolerancePct}%` },
    {
      header: 'Status',
      cell: (n) => <StatusBadge status={n.active ? 'active' : 'inactive'} size="sm" />,
    },
  ];
  const newButton = canManage && (
    <Button icon={Plus} onClick={() => setEditing('new')}>
      New norm
    </Button>
  );
  return (
    <div>
      <PageHeader title="Contractors" description="Sub-contractors and labour contractors, their rates, orders and running balances." actions={newButton} />
      <ContractorTabs />
      <ErrorBanner error={norms.error} />
      <DataTable
        label="Material norms"
        columns={columns}
        rows={rows}
        rowKey={(n) => n.id}
        loading={norms.isPending}
        onRowClick={canManage ? (n) => setEditing(n) : undefined}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search norm or material" label="Search norms" />
            <p className="hidden text-label text-slate-500 lg:block">Daily reports flag a contractor whose material use is outside the tolerance.</p>
          </TableToolbar>
        }
        empty={{
          icon: Scale,
          title: q ? 'No norms match' : 'No material norms yet',
          description: 'Add how much material a unit of work should take, e.g. cement per sq ft of plaster.',
          action: q ? undefined : newButton,
        }}
        mobileCard={(n) => (
          <div className="space-y-1">
            <p className="text-[15px] font-medium text-slate-900">{n.name}</p>
            <p className="text-label text-slate-500">
              {fmtQty(n.qtyPerUnit)} {n.itemUom} of {n.itemName} per {n.activityUom} · ± {n.tolerancePct}%
            </p>
          </div>
        )}
      />
      {editing && <NormDrawer norm={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function NormDrawer({ norm, onClose }: { norm?: Norm; onClose: () => void }) {
  const qc = useQueryClient();
  const items = useItems().data ?? [];
  const [name, setName] = useState(norm?.name ?? '');
  const [itemId, setItemId] = useState(norm?.itemId ?? '');
  const [activityUom, setActivityUom] = useState(norm?.activityUom ?? '');
  const [qty, setQty] = useState(norm ? fmtQty(norm.qtyPerUnit) : '');
  const [tol, setTol] = useState(String(norm?.tolerancePct ?? 10));
  const [active, setActive] = useState(norm?.active ?? true);
  const [tried, setTried] = useState(false);
  const item = items.find((i) => i.id === itemId);
  const err = {
    name: !name.trim() ? 'Name the norm' : undefined,
    itemId: !itemId ? 'Choose the material' : undefined,
    activityUom: !activityUom.trim() ? 'e.g. sqft' : undefined,
    qty: !QTY_RE.test(qty.trim()) || Number(qty) <= 0 ? 'A quantity above zero, up to 3 decimals' : undefined,
    tol: !/^\d{1,3}(\.\d{1,2})?$/.test(tol.trim()) || Number(tol) > 100 ? '0 to 100' : undefined,
  };
  const invalid = Object.values(err).some(Boolean);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        itemId,
        activityUom: activityUom.trim(),
        qtyPerUnit: qty.trim(),
        tolerancePct: Number(tol),
        active,
      };
      return norm ? api<Norm>(`/api/norms/${norm.id}`, { method: 'PATCH', body }) : api<Norm>('/api/norms', { method: 'POST', body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: NORMS_KEY });
      toast.success(norm ? 'Norm saved' : 'Norm added');
      onClose();
    },
  });
  return (
    <Drawer
      title={norm ? 'Edit material norm' : 'New material norm'}
      description="Material per one unit of work. Used to check each contractor's material use on the daily report."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (!invalid) save.mutate();
            }}
          >
            Save norm
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} />
        <Field label="Name" error={tried ? err.name : undefined}>
          <Input value={name} maxLength={150} placeholder="e.g. Internal plaster 12 mm, CM 1:6" onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Material" error={tried ? err.itemId : undefined}>
          <Select value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">Choose the material</option>
            {items
              .filter((i) => i.active || i.id === itemId)
              .map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} ({i.uom})
                </option>
              ))}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={`Quantity${item ? ` (${item.uom})` : ''}`} error={tried ? err.qty : undefined}>
            <Input inputMode="decimal" className="text-right tabular-nums" value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          <Field label="Per unit of work" error={tried ? err.activityUom : undefined}>
            <Input value={activityUom} maxLength={20} placeholder="sqft" onChange={(e) => setActivityUom(e.target.value)} />
          </Field>
          <Field label="Tolerance (%)" error={tried ? err.tol : undefined}>
            <Input inputMode="decimal" className="text-right tabular-nums" value={tol} onChange={(e) => setTol(e.target.value)} />
          </Field>
        </div>
        {item && activityUom.trim() && QTY_RE.test(qty.trim()) && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600 ring-1 ring-slate-200">
            100 {activityUom.trim()} of work should use{' '}
            <span className="font-semibold text-slate-900 tabular-nums">
              {(Number(qty) * 100).toLocaleString('en-IN', {
                maximumFractionDigits: 3,
              })}{' '}
              {item.uom}
            </span>{' '}
            of {item.name}.
          </p>
        )}
        {norm && <Checkbox label="Active" description="Inactive norms are not offered on new rate items." checked={active} onChange={(e) => setActive(e.target.checked)} />}
      </div>
    </Drawer>
  );
}
