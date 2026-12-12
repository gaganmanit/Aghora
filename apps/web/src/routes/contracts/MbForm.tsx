import { measuredQty, MEASURE_TYPE_LABEL, qtyToMilli, milliToQty, type MeasureType } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyPlus, MinusCircle, Plus, Ruler, Send, Trash2, TriangleAlert } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { AttachmentList, uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { PhotoPicker } from '../../components/PhotoPicker';
import { Badge, Button, Callout, Card, cn, EmptyState, Field, IconButton, Input, LoadingState, SegmentedTabs, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { fmtQty, qtyUnit, SignedQty } from './parts';
import { CONTRACT_KEYS, mbKey, woKey, type MbDetail, type WoDetail, type WoItem, type WoSummary } from './types';

const QTY_RE = /^\d{1,8}(\.\d{1,3})?$/;
type AreaKind = 'floor' | 'wall';
interface Row {
  key: string;
  woItemId: string;
  location: string;
  description: string;
  nos: string;
  length: string;
  breadth: string;
  height: string;
  qty: string;
  deduction: boolean;
  areaKind: AreaKind;
}

let seq = 0;
const newKey = () => `r${++seq}`;
const blankRow = (woItemId = '', location = '', deduction = false): Row => ({
  key: newKey(),
  woItemId,
  location,
  description: '',
  nos: '1',
  length: '',
  breadth: '',
  height: '',
  qty: '',
  deduction,
  areaKind: 'floor',
});

/** The row as the API takes it: only the dimensions its measure type uses. */
function rowInput(r: Row, type: MeasureType) {
  const t = (s: string) => s.trim() || null;
  const dims =
    type === 'area'
      ? {
          length: t(r.length),
          breadth: r.areaKind === 'floor' ? t(r.breadth) : null,
          height: r.areaKind === 'wall' ? t(r.height) : null,
        }
      : type === 'volume'
        ? { length: t(r.length), breadth: t(r.breadth), height: t(r.height) }
        : type === 'length'
          ? { length: t(r.length) }
          : {};
  return {
    woItemId: r.woItemId,
    location: t(r.location),
    description: t(r.description),
    nos: r.nos.trim() || '1',
    ...dims,
    ...(type === 'direct' ? { qty: t(r.qty) } : {}),
    deduction: r.deduction,
  };
}

/** The row's quantity, or why it cannot be worked out yet. */
function rowQty(r: Row, item: WoItem | undefined): { qty?: string; error?: string } {
  if (!item) return { error: 'Choose the item of work' };
  const input = rowInput(r, item.measureType);
  for (const [k, v] of Object.entries(input)) {
    if ((k === 'nos' || k === 'length' || k === 'breadth' || k === 'height' || k === 'qty') && typeof v === 'string' && !QTY_RE.test(v)) return { error: 'Numbers only, up to 3 decimals' };
  }
  try {
    return { qty: measuredQty(item.measureType, input) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

/**
 * Record a measurement sheet from a phone: the issued work order, then rows of nos × L × B × H
 * against its scope lines with the quantity worked out as you type, deductions as negative
 * rows, where on site each was taken, site photos and the abstract (previous, this sheet,
 * cumulative against the contract). Submitting sends it for an owner's or manager's
 * verification; a draft can be saved and finished later.
 */
export function MbForm({ mb, workOrderId: initialWo, onSaved, onCancel }: { mb?: MbDetail; workOrderId?: string; onSaved: (m: MbDetail) => void; onCancel?: () => void }) {
  const orders = useQuery({
    queryKey: ['docs', 'work_order', { open: true }],
    queryFn: () => api<WoSummary[]>('/api/work-orders?status=posted'),
    enabled: !mb,
  });
  const [woId, setWoId] = useState(mb?.workOrderId ?? initialWo ?? '');
  const wo = useQuery({
    queryKey: woKey(woId),
    queryFn: () => api<WoDetail>(`/api/work-orders/${woId}`),
    enabled: !!woId,
  });
  const open = (orders.data ?? []).filter((w) => w.status === 'posted' && w.workStatus === 'open');

  if (orders.error) return <ErrorBanner error={orders.error} />;
  if (!mb && !orders.data) return <LoadingState />;
  if (!mb && open.length === 0 && !initialWo)
    return (
      <Card>
        <EmptyState icon={Ruler} title="No open work orders" description="Measurements are recorded against an issued work order. Ask the office to issue one for your site." />
      </Card>
    );
  return (
    <div className="space-y-5">
      {!mb && (
        <Card title="Which work order?" description="The contractor's order the work was done under.">
          <Field label="Work order">
            <Select className="min-h-11 md:text-[15px]" value={woId} onChange={(e) => setWoId(e.target.value)}>
              <option value="">Choose the order</option>
              {open.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.docNo} · {w.contractorName} · {w.title}
                </option>
              ))}
            </Select>
          </Field>
        </Card>
      )}
      {wo.error && <ErrorBanner error={wo.error} />}
      {woId && !wo.data && !wo.error && <LoadingState />}
      {wo.data && <Sheet key={wo.data.id} wo={wo.data} mb={mb} onSaved={onSaved} onCancel={onCancel} />}
    </div>
  );
}

function Sheet({ wo, mb, onSaved, onCancel }: { wo: WoDetail; mb?: MbDetail; onSaved: (m: MbDetail) => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const items = wo.items;
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const [mbDate, setMbDate] = useState(mb?.mbDate ?? todayIst());
  const [notes, setNotes] = useState(mb?.notes ?? '');
  const [rows, setRows] = useState<Row[]>(() =>
    mb
      ? mb.lines.map((l) => ({
          key: newKey(),
          woItemId: l.woItemId,
          location: l.location ?? '',
          description: l.description ?? '',
          nos: fmtQty(l.nos).replace(/,/g, ''),
          length: l.length ?? '',
          breadth: l.breadth ?? '',
          height: l.height ?? '',
          qty: l.measureType === 'direct' ? String(Math.abs(Number(l.qty))) : '',
          deduction: l.deduction,
          areaKind: l.height && !l.breadth ? 'wall' : 'floor',
        }))
      : [blankRow(items.length === 1 ? items[0]!.id : '')],
  );
  const [photos, setPhotos] = useState<File[]>([]);
  const [tried, setTried] = useState(false);
  const [draft, setDraft] = useState<{ id: string; uploaded: number } | null>(mb ? { id: mb.id, uploaded: 0 } : null);
  const lastAdded = useRef<string | null>(null);
  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const computed = rows.map((r) => ({
    row: r,
    item: byId.get(r.woItemId),
    ...rowQty(r, byId.get(r.woItemId)),
  }));
  const errors = computed.filter((c) => c.error);
  // Abstract: per scope line, previous verified + this sheet against the contract quantity.
  const abstract = items
    .map((i) => {
      const mine = computed.filter((c) => c.item?.id === i.id && c.qty);
      if (mine.length === 0) return null;
      const thisMilli = mine.reduce((s, c) => s + qtyToMilli(c.qty!), 0n);
      const prev = qtyToMilli(i.verifiedQty);
      const cum = prev + thisMilli;
      return {
        item: i,
        prev: milliToQty(prev),
        now: milliToQty(thisMilli),
        cum: milliToQty(cum),
        negative: thisMilli <= 0n,
        exceeds: cum > qtyToMilli(i.qty),
      };
    })
    .filter((a) => a !== null);
  const negative = abstract.filter((a) => a.negative);
  const hasPhoto = photos.length > 0 || (mb?.attachments.length ?? 0) > 0;
  const locations = [...new Set(rows.map((r) => r.location.trim()).filter(Boolean))];

  const addRow = (deduction = false) => {
    const last = rows[rows.length - 1];
    const r = blankRow(last?.woItemId ?? '', last?.location ?? '', deduction);
    if (last && byId.get(last.woItemId)?.measureType === 'area') r.areaKind = last.areaKind;
    lastAdded.current = r.key;
    setRows((rs) => [...rs, r]);
  };

  const save = useMutation({
    mutationFn: async (submit: boolean) => {
      const body = {
        mbDate,
        notes: notes.trim() || null,
        lines: computed.map((c) => rowInput(c.row, c.item!.measureType)),
      };
      let id = draft?.id;
      let uploaded = draft?.uploaded ?? 0;
      if (id)
        await api<MbDetail>(`/api/measurements/${id}`, {
          method: 'PATCH',
          body,
        });
      else
        id = (
          await api<MbDetail>('/api/measurements', {
            method: 'POST',
            body: { workOrderId: wo.id, ...body },
          })
        ).id;
      setDraft({ id, uploaded });
      for (const f of photos.slice(uploaded)) {
        await uploadAttachment('measurement', id, f);
        uploaded += 1;
        setDraft({ id, uploaded });
      }
      const saved = submit
        ? await api<MbDetail>(`/api/measurements/${id}/submit`, {
            method: 'POST',
            body: {},
          })
        : await api<MbDetail>(`/api/measurements/${id}`);
      return { saved, submit };
    },
    onSuccess: async ({ saved, submit }) => {
      qc.setQueryData(mbKey(saved.id), saved);
      await Promise.all([...CONTRACT_KEYS.map((k) => qc.invalidateQueries({ queryKey: k })), qc.invalidateQueries({ queryKey: woKey(wo.id) })]);
      toast.success(submit ? 'Measurement sent for verification' : 'Draft saved');
      onSaved(saved);
    },
  });
  const go = (submit: boolean) => {
    setTried(true);
    if (rows.length === 0 || errors.length > 0 || negative.length > 0) return;
    if (submit && !hasPhoto) return;
    save.mutate(submit);
  };

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      <Card title={mb ? `Sheet against ${wo.docNo}` : 'Sheet'} description={`${wo.contractorName} · ${wo.site.code} ${wo.site.name} · ${wo.title}`}>
        <div className="grid gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
          <Field label="Date measured">
            <Input type="date" inputSize="lg" value={mbDate} min={wo.woDate} max={todayIst()} onChange={(e) => setMbDate(e.target.value)} />
          </Field>
          <Field label="Note (optional)">
            <Input inputSize="lg" value={notes} maxLength={1000} placeholder="e.g. Measured jointly with the contractor's foreman" onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
      </Card>

      <section aria-labelledby="mb-rows-h" className="space-y-3">
        <div className="flex items-baseline justify-between px-1">
          <h2 id="mb-rows-h" className="text-base font-semibold text-slate-900">
            Measurements
          </h2>
          <span className="text-label text-slate-500">Metres; nos for counts</span>
        </div>
        <datalist id="mb-locations">
          {locations.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
        {computed.map((c, n) => (
          <RowCard
            key={c.row.key}
            n={n}
            row={c.row}
            item={c.item}
            items={items}
            qty={c.qty}
            error={tried ? c.error : undefined}
            autoFocus={lastAdded.current === c.row.key}
            onChange={(p) => set(c.row.key, p)}
            onRemove={rows.length > 1 ? () => setRows((rs) => rs.filter((r) => r.key !== c.row.key)) : undefined}
          />
        ))}
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button variant="secondary" icon={CopyPlus} className="min-h-11" onClick={() => addRow(false)}>
            Add a row
          </Button>
          <Button variant="secondary" icon={MinusCircle} className="min-h-11 text-red-700" onClick={() => addRow(true)}>
            Add a deduction
          </Button>
        </div>
      </section>

      {abstract.length > 0 && (
        <Card title="Abstract" description="Verified on earlier sheets, this sheet and the running total against the order." bodyClassName="p-0">
          <ul className="divide-y divide-slate-100">
            {abstract.map((a) => (
              <li key={a.item.id} className="px-4 py-3 md:px-5">
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 text-sm font-medium text-slate-900">{a.item.description}</p>
                  {a.exceeds && (
                    <Badge tone="amber" size="sm">
                      Beyond contract
                    </Badge>
                  )}
                </div>
                <dl className="mt-2 grid grid-cols-4 gap-2 text-label">
                  <AbsFact label="Contract">{qtyUnit(a.item.qty, a.item.uom)}</AbsFact>
                  <AbsFact label="Previous">{qtyUnit(a.prev, a.item.uom)}</AbsFact>
                  <AbsFact label="This sheet">
                    <SignedQty qty={a.now} unit={a.item.uom} className="font-semibold" />
                  </AbsFact>
                  <AbsFact label="Cumulative" tone={a.exceeds ? 'text-amber-800' : undefined}>
                    {qtyUnit(a.cum, a.item.uom)}
                  </AbsFact>
                </dl>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {tried && negative.length > 0 && (
        <Callout tone="danger" title="Deductions are more than the work">
          <p>{negative.map((a) => a.item.description).join(', ')}: the sheet would measure below zero.</p>
        </Callout>
      )}

      <Card title="Site photos" description="At least one photo of the measured work is needed to submit the sheet.">
        {mb && mb.attachments.length > 0 && (
          <div className="mb-4">
            <AttachmentList files={mb.attachments} />
          </div>
        )}
        <PhotoPicker photos={photos} onChange={setPhotos} uploaded={draft?.uploaded ?? 0} invalid={tried && !hasPhoto} />
        {tried && !hasPhoto && (
          <p role="alert" className="mt-2 flex items-center gap-1.5 text-label font-medium text-red-700">
            <TriangleAlert className="size-4" aria-hidden="true" /> Take a photo of the work before submitting (a draft can be saved without one).
          </p>
        )}
      </Card>

      <ErrorBanner error={save.error} />
      <StickyBar>
        <div className="flex items-center gap-2 sm:gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{rows.length}</span> {rows.length === 1 ? 'row' : 'rows'}
            {tried && errors.length > 0 && <span className="ml-2 font-medium text-red-700">· {errors.length} to fix</span>}
          </p>
          {onCancel && (
            <Button variant="ghost" className="hidden sm:inline-flex" disabled={save.isPending} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Submit
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}

function AbsFact({ label, children, tone }: { label: string; children: React.ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-micro font-medium tracking-wide text-slate-500 uppercase">{label}</dt>
      <dd className={cn('mt-0.5 text-sm text-slate-900 tabular-nums', tone)}>{children}</dd>
    </div>
  );
}

const DIM_LABEL = {
  length: 'Length (m)',
  breadth: 'Breadth (m)',
  height: 'Height (m)',
} as const;

function RowCard({
  n,
  row: r,
  item,
  items,
  qty,
  error,
  autoFocus,
  onChange,
  onRemove,
}: {
  n: number;
  row: Row;
  item: WoItem | undefined;
  items: WoItem[];
  qty?: string;
  error?: string;
  autoFocus: boolean;
  onChange: (p: Partial<Row>) => void;
  onRemove?: () => void;
}) {
  const type = item?.measureType;
  const dims: Array<'length' | 'breadth' | 'height'> =
    type === 'area' ? (r.areaKind === 'floor' ? ['length', 'breadth'] : ['length', 'height']) : type === 'volume' ? ['length', 'breadth', 'height'] : type === 'length' ? ['length'] : [];
  const big = 'h-12 text-right text-lg font-semibold tabular-nums';
  const shown = qty;
  return (
    <Card className={cn(r.deduction && 'bg-red-50/30 ring-1 ring-red-200')}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <span className="flex size-6 items-center justify-center rounded-full bg-slate-100 text-label text-slate-600 tabular-nums">{n + 1}</span>
          {r.deduction ? <span className="text-red-700">Deduction</span> : 'Measurement'}
        </p>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" className={r.deduction ? 'text-slate-700' : 'text-red-700'} onClick={() => onChange({ deduction: !r.deduction })}>
            {r.deduction ? 'Make it a measurement' : 'Make it a deduction'}
          </Button>
          {onRemove && <IconButton icon={Trash2} label={`Remove row ${n + 1}`} onClick={onRemove} />}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Item of work" className="sm:col-span-2">
          <Select className="min-h-11 md:text-[15px]" value={r.woItemId} autoFocus={autoFocus} onChange={(e) => onChange({ woItemId: e.target.value })}>
            <option value="">Choose the item</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.description} ({i.uom})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Location">
          <Input inputSize="lg" list="mb-locations" value={r.location} maxLength={150} placeholder="e.g. Block A, 2nd floor, Bedroom 1" onChange={(e) => onChange({ location: e.target.value })} />
        </Field>
        <Field label={r.deduction ? 'What is deducted' : 'Description (optional)'}>
          <Input
            inputSize="lg"
            value={r.description}
            maxLength={300}
            placeholder={r.deduction ? 'e.g. Door opening D1' : 'e.g. North wall'}
            onChange={(e) => onChange({ description: e.target.value })}
          />
        </Field>
      </div>
      {item && (
        <div className="mt-4 space-y-3 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200/70">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-label font-medium text-slate-500">{type === 'area' ? 'Area' : MEASURE_TYPE_LABEL[item.measureType]}</span>
            {type === 'area' && (
              <SegmentedTabs
                label={`Row ${n + 1} area of`}
                value={r.areaKind}
                onChange={(k) => onChange({ areaKind: k })}
                tabs={[
                  { id: 'floor', label: 'Floor · L × B' },
                  { id: 'wall', label: 'Wall · L × H' },
                ]}
              />
            )}
          </div>
          <div className={cn('grid gap-2', type === 'direct' ? 'grid-cols-1' : dims.length === 3 ? 'grid-cols-2 sm:grid-cols-4' : dims.length === 2 ? 'grid-cols-3' : 'grid-cols-2')}>
            {type !== 'direct' && (
              <Field compact label={type === 'count' ? `Count (${item.uom})` : 'Nos'}>
                <Input inputMode="decimal" className={big} value={r.nos} onChange={(e) => onChange({ nos: e.target.value })} />
              </Field>
            )}
            {dims.map((d) => (
              <Field compact key={d} label={DIM_LABEL[d]}>
                <Input inputMode="decimal" className={big} placeholder="0.00" value={r[d]} onChange={(e) => onChange({ [d]: e.target.value })} />
              </Field>
            ))}
            {type === 'direct' && (
              <Field compact label={`Quantity (${item.uom})`}>
                <Input inputMode="decimal" className={big} placeholder="0" value={r.qty} onChange={(e) => onChange({ qty: e.target.value })} />
              </Field>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-slate-200 pt-2.5">
            <span className="text-sm text-slate-600">Quantity</span>
            {shown !== undefined ? <SignedQty qty={shown} unit={item.uom} className="text-lg font-semibold" /> : <span className="text-sm text-slate-400">—</span>}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 flex items-center gap-1.5 text-label font-medium text-red-700">
          <TriangleAlert className="size-4 shrink-0" aria-hidden="true" /> {error}
        </p>
      )}
      {!item && !error && (
        <p className="mt-3 flex items-center gap-1.5 text-label text-slate-500">
          <Plus className="size-3.5" aria-hidden="true" /> Choose the item to enter its dimensions.
        </p>
      )}
    </Card>
  );
}
