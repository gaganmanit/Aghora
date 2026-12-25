import { can, ITEM_CATEGORIES, type ItemCategory, RECOVERY, CONFLICT_MESSAGES } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Boxes, CopyPlus, Plus } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, getTokens, type SessionUser } from '../../api';
import { ME_KEY, useMe } from '../../auth';
import { matches } from '../../components/DocStatusTabs';
import { ErrorBanner } from '../../components/ErrorBanner';
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  DataTable,
  Dialog,
  Drawer,
  Field,
  Input,
  PageHeader,
  SearchInput,
  Select,
  TableToolbar,
  Tabs,
  toast,
  type Column,
} from '../../components/ui';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { useItems } from './parts';
import { ItemImportButton } from './ItemImport';
import { STARTER_EMPTY_TEXT, StarterItemsButton } from './StarterItems';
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
  // Pass 11, 1.4: the starter list is for the owner and the accountant.
  const canLoadStarters = me?.role === 'owner' || me?.role === 'accountant';

  const all = (list.data ?? []).filter((i) => matches(q, i.name, i.code, i.hsnSac));
  const rows = all.filter((i) => !tab || i.category === tab);
  const tabs = [
    { id: '' as Tab, label: 'All', count: list.data ? all.length : undefined },
    ...ITEM_CATEGORIES.map((c) => ({
      id: c as Tab,
      label: CATEGORY_LABEL[c],
      count: list.data ? all.filter((i) => i.category === c).length : undefined,
    })),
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
    {
      header: 'HSN/SAC',
      hideOnSmall: true,
      cell: (i) => (i.hsnSac ? <span className="tabular-nums">{i.hsnSac}</span> : <span className="text-amber-700">Not set</span>),
    },
    { header: 'GST', numeric: true, cell: (i) => bpsLabel(i.gstBps) },
    {
      header: 'Reorder at',
      numeric: true,
      hideOnSmall: true,
      cell: (i) => (i.reorderLevel ? `${fmtQty(i.reorderLevel)} ${i.uom}` : <span className="text-slate-300">—</span>),
    },
    {
      header: 'Status',
      cell: (i) =>
        i.active ? (
          <Badge tone="green" dot>
            Active
          </Badge>
        ) : (
          <Badge tone="slate">Inactive</Badge>
        ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="Items"
        description="Materials, tools and machinery the sites buy, with unit and GST."
        actions={
          canAdd && (
            <>
              <ItemImportButton />
              <Button icon={Plus} onClick={() => setAdding(true)}>
                New item
              </Button>
            </>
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
                title: 'Start the item list',
                description: canLoadStarters ? STARTER_EMPTY_TEXT : 'No items yet. Add the materials you buy.',
                action: (canAdd || canLoadStarters) && (
                  <div className="flex flex-wrap justify-center gap-2">
                    {canLoadStarters && <StarterItemsButton />}
                    {canAdd && (
                      <Button icon={Plus} onClick={() => setAdding(true)}>
                        New item
                      </Button>
                    )}
                  </div>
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

type ReviewedItem = Item & { editRevision?: string; unitLocked?: boolean };
const itemValues = (item?: ReviewedItem) => ({
  code: item?.code ?? '',
  name: item?.name ?? '',
  category: item?.category ?? ('material' as ItemCategory),
  uom: item?.uom ?? '',
  hsnSac: item?.hsnSac ?? '',
  gstBps: String(item?.gstBps ?? 1800),
  reorderLevel: item?.reorderLevel ? fmtQty(item.reorderLevel) : '',
  active: item?.active ?? true,
});
type ItemValues = ReturnType<typeof itemValues>;
const itemFields = ['code', 'name', 'category', 'uom', 'hsnSac', 'gstBps', 'reorderLevel', 'active'] as const;
const itemLabels: Record<keyof ItemValues, string> = {
  code: 'Code',
  name: 'Name',
  category: 'Category',
  uom: 'Unit',
  hsnSac: 'HSN/SAC',
  gstBps: 'GST',
  reorderLevel: 'Reorder level',
  active: 'Status',
};
const sameItemValues = (a: ReviewedItem, b: ReviewedItem) => itemFields.every((key) => itemValues(a)[key] === itemValues(b)[key]);
const validItemRevision = (item: ReviewedItem) => /^sha256-[a-f0-9]{64}$/.test(item.editRevision ?? '');
const itemOperatorChanged = () =>
  new ApiError(409, 'ITEM_OPERATOR_CHANGED', RECOVERY.otherLogin('item'));

/** Keeps an item's reviewed basis separate from local corrections and later reads. */
export function ItemDrawer({ item, onClose, onSaved }: { item?: ReviewedItem; onClose: () => void; onSaved?: (i: Item) => void }) {
  const qc = useQueryClient(),
    identity = useMe(),
    settings = useSettings();
  const gstRates = docSettings(settings.data).gstRates;
  const [original] = useState(item),
    [base, setBase] = useState(item);
  const openingActor = useRef(identity.data?.id ?? null);
  if (!openingActor.current && identity.data) openingActor.current = identity.data.id;
  const eligible = (actor?: SessionUser) =>
    !!actor && actor.id === openingActor.current && actor.active && can(actor.role, 'purchase.manage');
  const sameId = item?.id === original?.id;
  const validContext = sameId && eligible(identity.data);
  const epoch = useRef(0),
    wasValid = useRef(validContext),
    mounted = useRef(true),
    liveId = useRef(item?.id),
    busy = useRef(false);
  liveId.current = item?.id;
  if (wasValid.current !== validContext) {
    epoch.current++;
    wasValid.current = validContext;
  }
  const [unitLocked, setUnitLocked] = useState(item?.unitLocked ?? false);
  const [v, setV] = useState(() => itemValues(item));
  const [needsCheck, setNeedsCheck] = useState(false),
    [privateDraft, setPrivateDraft] = useState(false),
    [reviewed, setReviewed] = useState<ReviewedItem | null>(null);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (original && openingActor.current && !validContext) {
      setNeedsCheck(true);
      setPrivateDraft(true);
      setReviewed(null);
    }
  }, [validContext]);
  const set = <K extends keyof typeof v>(k: K, val: (typeof v)[K]) => setV((o) => ({ ...o, [k]: val }));
  const errs = {
    code: !/^[A-Za-z0-9][A-Za-z0-9-]{0,29}$/.test(v.code.trim()) ? 'Letters, digits and dashes, up to 30' : undefined,
    name: !v.name.trim() ? 'Enter the item name' : undefined,
    uom: !v.uom.trim() ? 'Enter the unit, e.g. bag' : v.uom.trim().length > 20 ? 'Up to 20 characters' : undefined,
    hsnSac: v.hsnSac.trim() && !/^\d{4,8}$/.test(v.hsnSac.trim()) ? 'HSN/SAC is 4 to 8 digits' : undefined,
    reorderLevel:
      v.reorderLevel.trim() && !/^\d{1,11}(\.\d{1,3})?$/.test(v.reorderLevel.trim()) ? 'A quantity, up to 3 decimals' : undefined,
  };
  type Context = { epoch: number; token: string | undefined };
  const current = (ctx: Context) =>
    mounted.current &&
    ctx.epoch === epoch.current &&
    liveId.current === original?.id &&
    eligible(qc.getQueryData<SessionUser>(ME_KEY)) &&
    ctx.token === getTokens()?.accessToken;
  const authorize = async (): Promise<Context> => {
    const ctx = { epoch: epoch.current, token: getTokens()?.accessToken };
    if (liveId.current !== original?.id || !eligible(qc.getQueryData<SessionUser>(ME_KEY))) throw itemOperatorChanged();
    const actor = await api<SessionUser>('/api/me');
    if (!current(ctx) || !eligible(actor)) throw itemOperatorChanged();
    return ctx;
  };
  const readSerial = useRef(0);
  const readSaved = async (serial: number) => {
    const ctx = await authorize();
    const fresh = await api<ReviewedItem>(`/api/items/${original!.id}`);
    if (!current(ctx) || serial !== readSerial.current) throw itemOperatorChanged();
    if (fresh.id !== original!.id || !fresh.uom?.trim()) throw new ApiError(409, 'ITEM_CHANGED', CONFLICT_MESSAGES.ITEM_CHANGED);
    return { fresh, ctx };
  };
  const attempt = useRef<Context | null>(null);
  // A likely duplicate name is a question, not an error: the dialog asks once, then sends confirmDuplicate.
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: async (confirmDuplicate?: boolean) => {
      const ctx = await authorize();
      attempt.current = ctx;
      const body = {
        code: v.code.trim(),
        name: v.name.trim(),
        category: v.category,
        uom: v.uom.trim(),
        hsnSac: v.hsnSac.trim() || null,
        gstBps: Number(v.gstBps),
        reorderLevel: v.reorderLevel.trim() || null,
        ...(original ? { active: v.active } : {}),
        ...(!original && confirmDuplicate ? { confirmDuplicate: true } : {}),
      };
      let basis = base;
      if (basis && !validItemRevision(basis)) {
        const { fresh } = await readSaved(++readSerial.current);
        // A previous API response may lack the token. Adopt one only for identical master content.
        if (validItemRevision(fresh)) {
          if (!sameItemValues(basis, fresh))
            throw new ApiError(409, 'ITEM_CHANGED', CONFLICT_MESSAGES.ITEM_CHANGED);
          basis = fresh;
        }
      }
      if (!current(ctx)) throw itemOperatorChanged();
      let saved: ReviewedItem | null;
      if (!original)
        saved = await api<ReviewedItem>('/api/items', {
          method: 'POST',
          headers: { 'x-expected-operator-id': openingActor.current! },
          body,
        });
      else {
        const before = itemValues(basis);
        const patch = Object.fromEntries(
          Object.entries(body).filter(([key, value]) => {
            if (key === 'uom' && unitLocked) return false;
            const prior =
              key === 'hsnSac' || key === 'reorderLevel'
                ? before[key] || null
                : key === 'gstBps'
                  ? Number(before.gstBps)
                  : before[key as keyof ItemValues];
            return value !== prior;
          }),
        );
        if (!Object.keys(patch).length) return null;
        saved = await api<ReviewedItem>(`/api/items/${original.id}`, {
          method: 'PATCH',
          body: patch,
          headers:
            basis && validItemRevision(basis)
              ? { 'if-match': JSON.stringify(basis.editRevision), 'x-expected-operator-id': openingActor.current! }
              : undefined,
        });
      }
      if (!current(ctx)) throw itemOperatorChanged();
      return saved;
    },
    onError: (error) => {
      if (!original) {
        if (error instanceof ApiError && error.code === 'ITEM_POSSIBLE_DUPLICATE') setDuplicate(error.message);
        return;
      }
      if (
        !(error instanceof ApiError) ||
        error.status >= 500 ||
        ['ITEM_CHANGED', 'ITEM_OPERATOR_CHANGED'].includes(error.code) ||
        [401, 403, 404].includes(error.status)
      ) {
        setNeedsCheck(true);
        setReviewed(null);
        if (error instanceof ApiError && (error.code === 'ITEM_OPERATOR_CHANGED' || [401, 403, 404].includes(error.status)))
          setPrivateDraft(true);
      }
    },
    onSuccess: async (saved) => {
      if (!attempt.current || !current(attempt.current)) return;
      if (saved) {
        await Promise.all([qc.invalidateQueries({ queryKey: ITEMS_KEY }), qc.invalidateQueries({ queryKey: itemKey(saved.id) })]);
        if (!current(attempt.current)) return;
        toast.success(original ? 'Item saved' : 'Item added', saved.name);
        onSaved?.(saved);
      } else if (original) await qc.invalidateQueries({ queryKey: itemKey(original.id) });
      if (current(attempt.current)) onClose();
    },
    onSettled: () => {
      busy.current = false;
    },
  });
  const unitConflict = save.error instanceof ApiError && save.error.code === 'ITEM_UNIT_IN_USE';
  const adopt = (fresh: ReviewedItem, keep: boolean) => {
    if (liveId.current !== original?.id || !eligible(qc.getQueryData<SessionUser>(ME_KEY))) return;
    const prior = itemValues(base),
      next = itemValues(fresh);
    if (keep)
      for (const key of itemFields) {
        if (v[key] !== prior[key]) Object.assign(next, { [key]: v[key] });
      }
    if (!fresh.active && next.active) next.active = false;
    if (fresh.unitLocked || unitConflict) next.uom = fresh.uom;
    setV(next);
    setBase(fresh);
    setUnitLocked(fresh.unitLocked ?? (unitConflict || unitLocked));
    setReviewed(null);
    setNeedsCheck(false);
    setPrivateDraft(false);
    save.reset();
  };
  const review = useMutation({
    mutationFn: (serial: number) => readSaved(serial),
    onMutate: () => {
      setReviewed(null);
    },
    onSuccess: ({ fresh, ctx }, serial) => {
      if (serial !== readSerial.current || !current(ctx)) return;
      setReviewed(fresh);
      setPrivateDraft(false);
    },
    onError: (error, serial) => {
      if (
        serial !== readSerial.current ||
        !mounted.current ||
        liveId.current !== original?.id ||
        !eligible(qc.getQueryData<SessionUser>(ME_KEY))
      )
        return;
      setReviewed(null);
      if (error instanceof ApiError && (error.code === 'ITEM_OPERATOR_CHANGED' || [401, 403, 404].includes(error.status)))
        setPrivateDraft(true);
    },
  });
  const unitReview = useMutation({
    mutationFn: (serial: number) => readSaved(serial),
    onSuccess: ({ fresh, ctx }, serial) => {
      if (serial === readSerial.current && current(ctx)) adopt(fresh, true);
    },
  });
  const formId = useId();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (
      !validContext ||
      privateDraft ||
      needsCheck ||
      unitConflict ||
      review.isPending ||
      unitReview.isPending ||
      busy.current ||
      Object.values(errs).some(Boolean)
    )
      return;
    busy.current = true;
    save.mutate(false);
  };
  const err = (k: keyof typeof errs) => (tried ? errs[k] : undefined);

  return (
    <Drawer
      title={original ? `Edit ${original.name}` : 'New item'}
      onClose={() => {
        if (!save.isPending) onClose();
      }}
      footer={
        <>
          <Button variant="secondary" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={!validContext || privateDraft || needsCheck || unitConflict || review.isPending || unitReview.isPending}
            loading={save.isPending}
          >
            {item ? 'Save changes' : 'Add item'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          {!sameId ? (
            <Callout title="This editor belongs to another item" tone="warning">
              <p>Close it and open the item you want to edit. Your entries are kept here.</p>
            </Callout>
          ) : (
            (!validContext || privateDraft) && (
              <Callout title="Item editor paused" tone="warning">
                <p>{RECOVERY.otherLogin('item')} {RECOVERY.keptHere}</p>
              </Callout>
            )
          )}
          {!needsCheck && <ErrorBanner error={save.error} shownBelow={['ITEM_POSSIBLE_DUPLICATE']} />}
          {needsCheck && original && sameId && (
            <div className="space-y-2">
              <p className="text-sm text-slate-600">Your entries are kept. Check the saved item before saving again.</p>
              <ErrorBanner error={review.error} />
              <Button
                variant="secondary"
                disabled={!validContext || save.isPending}
                loading={review.isPending}
                onClick={() => review.mutate(++readSerial.current)}
              >
                Check saved item
              </Button>
            </div>
          )}
          {unitConflict && !needsCheck && (
            <div className="mt-2">
              <ErrorBanner error={unitReview.error} />
              <Button
                variant="secondary"
                disabled={!validContext}
                loading={unitReview.isPending}
                onClick={() => unitReview.mutate(++readSerial.current)}
              >
                Use saved unit
              </Button>
            </div>
          )}
          {reviewed && validContext && !privateDraft && (
            <section aria-label="Saved item review" className="mt-3 space-y-3 rounded-lg border border-slate-200 p-3">
              <h3 className="font-medium">Review the saved item</h3>
              <table className="w-full table-fixed text-left text-xs">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Saved</th>
                    <th>Your entry</th>
                  </tr>
                </thead>
                <tbody>
                  {itemFields.map((key) => {
                    const fresh = itemValues(reviewed);
                    const display = (value: string | boolean) =>
                      key === 'active'
                        ? value
                          ? 'Active'
                          : 'Inactive'
                        : key === 'gstBps'
                          ? bpsLabel(Number(value))
                          : String(value || '—');
                    return (
                      <tr key={key} className="border-t border-slate-100">
                        <th className="break-words py-2 pr-2 font-normal">{itemLabels[key]}</th>
                        <td className="break-words py-2 pr-2">{display(fresh[key])}</td>
                        <td className="break-words py-2">{display(v[key])}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!reviewed.active && (
                <p className="text-xs text-slate-600">Inactive status is kept. Activate it after review only if intended.</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => adopt(reviewed, false)}>
                  Use saved item
                </Button>
                <Button variant="secondary" onClick={() => adopt(reviewed, true)}>
                  Keep my changes
                </Button>
              </div>
            </section>
          )}
        </div>
        <fieldset
          disabled={save.isPending || review.isPending || unitReview.isPending || !validContext || privateDraft}
          hidden={!validContext || privateDraft}
          className={!validContext || privateDraft ? 'hidden' : 'contents'}
        >
          <Field label="Name" className="sm:col-span-2" error={err('name')}>
            <Input
              value={v.name}
              placeholder="e.g. Cement OPC 53 grade"
              aria-invalid={!!err('name')}
              onChange={(e) => set('name', e.target.value)}
            />
          </Field>
          <Field label="Code" hint="Short and unique, e.g. CEM-OPC53" error={err('code')}>
            <Input
              value={v.code}
              className="font-mono uppercase"
              aria-invalid={!!err('code')}
              onChange={(e) => set('code', e.target.value)}
            />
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
          <Field
            label="Unit"
            hint={unitLocked ? 'Existing records use this unit. Create another item for a different unit.' : 'bag, kg, MT, cft, brass, nos'}
            error={err('uom')}
          >
            <Input
              disabled={unitLocked || unitConflict}
              value={v.uom}
              aria-invalid={!!err('uom')}
              onChange={(e) => set('uom', e.target.value)}
            />
          </Field>
          <Field label="HSN/SAC" hint="Ask the CA if unsure" error={err('hsnSac')}>
            <Input
              value={v.hsnSac}
              inputMode="numeric"
              className="tabular-nums"
              aria-invalid={!!err('hsnSac')}
              onChange={(e) => set('hsnSac', e.target.value)}
            />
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
            <Input
              value={v.reorderLevel}
              inputMode="decimal"
              className="tabular-nums"
              aria-invalid={!!err('reorderLevel')}
              onChange={(e) => set('reorderLevel', e.target.value)}
            />
          </Field>
          {item && (
            <div className="sm:col-span-2">
              <Checkbox
                label="Active"
                description="Inactive items cannot go on new indents or orders."
                checked={v.active}
                onChange={(e) => set('active', e.target.checked)}
              />
            </div>
          )}
        </fieldset>
      </form>
      {duplicate && (
        <Dialog
          title="This may be an item you already have"
          icon={CopyPlus}
          onClose={() => setDuplicate(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setDuplicate(null)}>
                Go back
              </Button>
              <Button
                onClick={() => {
                  setDuplicate(null);
                  if (busy.current) return;
                  busy.current = true;
                  save.mutate(true);
                }}
              >
                Create anyway
              </Button>
            </>
          }
        >
          <Callout tone="warning" role="status">
            {duplicate}
          </Callout>
        </Dialog>
      )}
    </Drawer>
  );
}
