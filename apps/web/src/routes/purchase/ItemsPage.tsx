import { can, ITEM_CATEGORIES, type ItemCategory } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Boxes, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Checkbox, DataTable, Drawer, Field, Input, PageHeader, SearchInput, Select, TableToolbar, Tabs, toast, type Column } from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { useItems } from './parts';
import { CATEGORY_LABEL, fmtQty, itemKey, ITEMS_KEY, type Item, type ItemDetail } from './types';

type Tab = ItemCategory | '';

/** The item master: what the company buys, with unit, HSN/SAC and GST rate. */
export function ItemsPage() {
  const me = useMe().data;
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('');
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const list = useItems();
  const canAdd = !!me && can(me.role, 'purchase.manage');

  const all = (list.data ?? []).filter((i) => matches(q, i.name, i.code, i.hsnSac));
  const rows = all.filter((i) => !tab || i.category === tab);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? all.length : undefined },
    ...ITEM_CATEGORIES.map((c) => ({ id: c as Tab, label: CATEGORY_LABEL[c], count: list.data ? all.filter((i) => i.category === c).length : undefined })),
  ];

  const columns: Column<Item>[] = [
    {
      header: 'Item',
      cell: (i) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-slate-900">{i.name}</p>
          <p className="truncate font-mono text-[12px] text-slate-500">{i.code}</p>
        </div>
      ),
    },
    { header: 'Category', hideOnSmall: true, cell: (i) => <span className="text-slate-600">{CATEGORY_LABEL[i.category]}</span> },
    { header: 'Unit', cell: (i) => <span className="text-slate-700">{i.uom}</span> },
    { header: 'HSN/SAC', hideOnSmall: true, cell: (i) => (i.hsnSac ? <span className="tabular-nums">{i.hsnSac}</span> : <span className="text-amber-700">Not set</span>) },
    { header: 'GST', numeric: true, cell: (i) => bpsLabel(i.gstBps) },
    { header: 'Reorder at', numeric: true, hideOnSmall: true, cell: (i) => (i.reorderLevel ? `${fmtQty(i.reorderLevel)} ${i.uom}` : <span className="text-slate-300">—</span>) },
    { header: 'Status', cell: (i) => (i.active ? <Badge tone="green" dot>Active</Badge> : <Badge tone="slate">Inactive</Badge>) },
  ];

  return (
    <div>
      <PageHeader
        title="Items"
        description="Materials, tools and machinery the sites buy, with unit and GST."
        actions={
          canAdd && (
            <Button icon={Plus} onClick={() => setAdding(true)}>
              New item
            </Button>
          )
        }
      />
      <Tabs label="Category" tabs={tabs} value={tab} onChange={setTab} className="mb-4" />
      <ErrorBanner error={list.error} />
      <DataTable
        label="Items"
        columns={columns}
        rows={rows}
        rowKey={(i) => i.id}
        loading={list.isPending}
        onRowClick={(i) => void navigate({ to: '/items/$id', params: { id: i.id } })}
        pageSize={50}
        toolbar={
          <TableToolbar>
            <SearchInput value={q} onChange={setQ} placeholder="Search name, code or HSN" label="Search items" />
          </TableToolbar>
        }
        empty={
          q || tab
            ? { icon: Boxes, title: 'No items match', description: 'Try another category or search.' }
            : {
                icon: Boxes,
                title: 'No items yet',
                description: 'Add the materials you buy, or load the starter list with the seed-items command.',
                action: canAdd && (
                  <Button icon={Plus} onClick={() => setAdding(true)}>
                    New item
                  </Button>
                ),
              }
        }
        mobileCard={(i) => (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{i.name}</p>
              <p className="mt-0.5 truncate text-label text-slate-500">
                {i.code} · {CATEGORY_LABEL[i.category]} · per {i.uom}
              </p>
            </div>
            <span className="shrink-0 text-label font-medium text-slate-700">{bpsLabel(i.gstBps)} GST</span>
          </div>
        )}
      />
      {adding && <ItemDrawer onClose={() => setAdding(false)} onSaved={(i) => void navigate({ to: '/items/$id', params: { id: i.id } })} />}
    </div>
  );
}

/** Creates an item, or edits one. */
export function ItemDrawer({ item, onClose, onSaved }: { item?: Item & { unitLocked?: boolean }; onClose: () => void; onSaved?: (i: Item) => void }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const gstRates = docSettings(settings.data).gstRates;
  const [original] = useState(item);
  const [unitLocked, setUnitLocked] = useState(item?.unitLocked ?? false);
  const [v, setV] = useState({
    code: item?.code ?? '',
    name: item?.name ?? '',
    category: item?.category ?? ('material' as ItemCategory),
    uom: item?.uom ?? '',
    hsnSac: item?.hsnSac ?? '',
    gstBps: String(item?.gstBps ?? 1800),
    reorderLevel: item?.reorderLevel ? fmtQty(item.reorderLevel) : '',
    active: item?.active ?? true,
  });
  const [tried, setTried] = useState(false);
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((o) => ({ ...o, [k]: val }));
  const errs = {
    code: !/^[A-Za-z0-9][A-Za-z0-9-]{0,29}$/.test(v.code.trim()) ? 'Letters, digits and dashes, up to 30' : undefined,
    name: !v.name.trim() ? 'Enter the item name' : undefined,
    uom: !v.uom.trim() ? 'Enter the unit, e.g. bag' : v.uom.trim().length > 20 ? 'Up to 20 characters' : undefined,
    hsnSac: v.hsnSac.trim() && !/^\d{4,8}$/.test(v.hsnSac.trim()) ? 'HSN/SAC is 4 to 8 digits' : undefined,
    reorderLevel: v.reorderLevel.trim() && !/^\d{1,11}(\.\d{1,3})?$/.test(v.reorderLevel.trim()) ? 'A quantity, up to 3 decimals' : undefined,
  };
  const save = useMutation({
    mutationFn: async () => {
      const body = {
        code: v.code.trim(),
        name: v.name.trim(),
        category: v.category,
        uom: v.uom.trim(),
        hsnSac: v.hsnSac.trim() || null,
        gstBps: Number(v.gstBps),
        reorderLevel: v.reorderLevel.trim() || null,
        ...(item ? { active: v.active } : {}),
      };
      if (!original) return api<Item>('/api/items', { method: 'POST', body });
      // A fresh rate or quantity can lock the unit while the drawer is open.
      // Send only fields changed by this editor, even after reading a newer unit.
      const patch = Object.fromEntries(Object.entries(body).filter(([key, value]) => {
        if (key === 'uom' && unitLocked) return false;
        const before = key === 'reorderLevel' && original.reorderLevel
          ? fmtQty(original.reorderLevel) : original[key as keyof Item];
        return value !== before;
      }));
      if (!Object.keys(patch).length) return null;
      return api<Item>(`/api/items/${original.id}`, { method: 'PATCH', body: patch });
    },
    onSuccess: async (saved) => {
      if (!saved) {
        if (original) await qc.invalidateQueries({ queryKey: itemKey(original.id) });
        onClose();
        return;
      }
      await Promise.all([qc.invalidateQueries({ queryKey: ITEMS_KEY }), qc.invalidateQueries({ queryKey: itemKey(saved.id) })]);
      toast.success(item ? 'Item saved' : 'Item added', saved.name);
      onClose();
      onSaved?.(saved);
    },
  });
  const unitConflict = save.error instanceof ApiError && save.error.code === 'ITEM_UNIT_IN_USE';
  const review = useMutation({
    mutationFn: async () => {
      const fresh = await api<ItemDetail>(`/api/items/${original!.id}`);
      if (fresh.id !== original!.id || !fresh.uom?.trim()) {
        throw new ApiError(409, 'ITEM_CHANGED', 'Check the saved item again.');
      }
      return fresh;
    },
    onSuccess: fresh => {
      set('uom', fresh.uom);
      setUnitLocked(fresh.unitLocked ?? true);
      save.reset();
    },
  });
  const formId = useId();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (unitConflict || review.isPending || save.isPending || Object.values(errs).some(Boolean)) return;
    save.mutate();
  };
  const err = (k: keyof typeof errs) => (tried ? errs[k] : undefined);

  return (
    <Drawer
      title={item ? `Edit ${item.name}` : 'New item'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} disabled={unitConflict || review.isPending} loading={save.isPending}>
            {item ? 'Save changes' : 'Add item'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <ErrorBanner error={save.error} />
          {unitConflict && (
            <div className="mt-2">
              <ErrorBanner error={review.error} />
              <Button variant="secondary" loading={review.isPending} onClick={() => review.mutate()}>Use saved unit</Button>
            </div>
          )}
        </div>
        <Field label="Name" className="sm:col-span-2" error={err('name')}>
          <Input value={v.name} placeholder="e.g. Cement OPC 53 grade" aria-invalid={!!err('name')} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label="Code" hint="Short and unique, e.g. CEM-OPC53" error={err('code')}>
          <Input value={v.code} className="font-mono uppercase" aria-invalid={!!err('code')} onChange={(e) => set('code', e.target.value)} />
        </Field>
        <Field label="Category">
          <Select value={v.category} onChange={(e) => set('category', e.target.value as ItemCategory)}>
            {ITEM_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Unit" hint={unitLocked ? 'Existing records use this unit. Create another item for a different unit.' : 'bag, kg, MT, cft, brass, nos'} error={err('uom')}>
          <Input disabled={unitLocked || unitConflict} value={v.uom} aria-invalid={!!err('uom')} onChange={(e) => set('uom', e.target.value)} />
        </Field>
        <Field label="HSN/SAC" hint="Ask the CA if unsure" error={err('hsnSac')}>
          <Input value={v.hsnSac} inputMode="numeric" className="tabular-nums" aria-invalid={!!err('hsnSac')} onChange={(e) => set('hsnSac', e.target.value)} />
        </Field>
        <Field label="GST rate">
          <Select value={v.gstBps} onChange={(e) => set('gstBps', e.target.value)}>
            {gstRates.map((r) => (
              <option key={r} value={String(r)}>
                {bpsLabel(r)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reorder level" hint="Site stock at or below this is flagged low" error={err('reorderLevel')}>
          <Input value={v.reorderLevel} inputMode="decimal" className="tabular-nums" aria-invalid={!!err('reorderLevel')} onChange={(e) => set('reorderLevel', e.target.value)} />
        </Field>
        {item && (
          <div className="sm:col-span-2">
            <Checkbox label="Active" description="Inactive items cannot go on new indents or orders." checked={v.active} onChange={(e) => set('active', e.target.checked)} />
          </div>
        )}
      </form>
    </Drawer>
  );
}
