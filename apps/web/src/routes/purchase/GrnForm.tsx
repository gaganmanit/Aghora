import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCheck, Minus, PackageCheck, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { api } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, cn, EmptyState, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { cleanQty, pctOf, ProgressBar } from './parts';
import { GRN_LISTS_KEY, grnKey, PO_LISTS_KEY, poKey, qtyUnit, type GrnDetail, type PoDetail, type PoLine, type PoSummary } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const REASONS = ['Damaged', 'Short in count or weight', 'Below spec / wrong grade', 'Wet or spoilt'];

interface LineState {
  received: string;
  rejected: string;
  reason: string;
  showReject: boolean;
}

const due = (l: PoLine) => Math.max(0, Number(l.qty) - Number(l.receivedQty));

/**
 * Record a delivery at site from a phone: pick the issued order, then for each item the
 * quantity that came (big boxes with − / + steps), anything refused and why, photos of the
 * challan and the material, and post it. A failed post keeps the draft and retries it.
 */
export function GrnForm({ poId: initialPoId, onDone }: { poId?: string; onDone: (g: GrnDetail) => void }) {
  const orders = useQuery({ queryKey: [...PO_LISTS_KEY, { open: true }], queryFn: () => api<PoSummary[]>('/api/purchase-orders?status=posted') });
  const [poId, setPoId] = useState(initialPoId ?? '');
  const po = useQuery({ queryKey: poKey(poId), queryFn: () => api<PoDetail>(`/api/purchase-orders/${poId}`), enabled: !!poId });
  const open = (orders.data ?? []).filter((p) => p.receiptStatus === 'open' || p.receiptStatus === 'partial');

  if (orders.error) return <ErrorBanner error={orders.error} />;
  if (!orders.data) return <LoadingState />;
  if (open.length === 0 && !initialPoId)
    return (
      <Card>
        <EmptyState icon={PackageCheck} title="No orders waiting for delivery" description="A delivery is recorded against an issued purchase order. Ask the office to issue one." />
      </Card>
    );
  return (
    <div className="space-y-5">
      <Card title="Which order?" description="The purchase order this material came against.">
        <Field label="Purchase order">
          <Select value={poId} onChange={(e) => setPoId(e.target.value)}>
            <option value="">Choose the order</option>
            {open.map((p) => (
              <option key={p.id} value={p.id}>
                {p.docNo} · {p.vendorName} · {p.projectCode}
              </option>
            ))}
          </Select>
        </Field>
      </Card>
      {po.error && <ErrorBanner error={po.error} />}
      {poId && !po.data && !po.error && <LoadingState />}
      {po.data && <Lines key={po.data.id} po={po.data} onDone={onDone} />}
    </div>
  );
}

function Lines({ po, onDone }: { po: PoDetail; onDone: (g: GrnDetail) => void }) {
  const qc = useQueryClient();
  const photoId = useId();
  const [grnDate, setGrnDate] = useState(todayIst());
  const [challanNo, setChallanNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [lines, setLines] = useState<Record<string, LineState>>(() =>
    Object.fromEntries(po.lines.map((l) => [l.id, { received: '', rejected: '', reason: '', showReject: false }])),
  );
  const [tried, setTried] = useState(false);
  // A draft that was saved but failed to post: retries update it instead of making another.
  const [draft, setDraft] = useState<{ id: string; uploaded: number } | null>(null);
  const previews = usePreviews(photos);
  const set = (id: string, patch: Partial<LineState>) => setLines((ls) => ({ ...ls, [id]: { ...ls[id]!, ...patch } }));

  const errors = useMemo(() => {
    const e: Record<string, { received?: string; rejected?: string; reason?: string }> = {};
    for (const l of po.lines) {
      const s = lines[l.id]!;
      const r = s.received.trim();
      const x = s.rejected.trim();
      const le: (typeof e)[string] = {};
      if (r && !QTY_RE.test(r)) le.received = 'A number, up to 3 decimals';
      if (x && !QTY_RE.test(x)) le.rejected = 'A number, up to 3 decimals';
      else if (x && Number(x) > Number(r || 0)) le.rejected = 'More than what came';
      if (Number(x || 0) > 0 && !s.reason.trim()) le.reason = 'Say why';
      if (Object.keys(le).length) e[l.id] = le;
    }
    return e;
  }, [lines, po.lines]);
  const filled = po.lines.filter((l) => Number(lines[l.id]!.received || 0) > 0);
  const nothing = filled.length === 0;

  const body = () => ({
    grnDate,
    challanNo: challanNo.trim() || null,
    vehicleNo: vehicleNo.trim() || null,
    notes: notes.trim() || null,
    lines: filled.map((l) => {
      const s = lines[l.id]!;
      const rej = Number(s.rejected || 0) > 0 ? s.rejected.trim() : '0';
      return { poLineId: l.id, receivedQty: s.received.trim(), rejectedQty: rej, rejectReason: rej !== '0' ? s.reason.trim() : null };
    }),
  });

  const save = useMutation({
    mutationFn: async (post: boolean) => {
      let id = draft?.id;
      let uploaded = draft?.uploaded ?? 0;
      if (id) await api<GrnDetail>(`/api/grns/${id}`, { method: 'PATCH', body: body() });
      else id = (await api<GrnDetail>('/api/grns', { method: 'POST', body: { purchaseOrderId: po.id, ...body() } })).id;
      setDraft({ id, uploaded });
      for (const f of photos.slice(uploaded)) {
        await uploadAttachment('grn', id, f);
        uploaded += 1;
        setDraft({ id, uploaded });
      }
      const saved = post ? await api<GrnDetail>(`/api/grns/${id}/submit`, { method: 'POST', body: {} }) : await api<GrnDetail>(`/api/grns/${id}`);
      return { saved, post };
    },
    onSuccess: async ({ saved, post }) => {
      qc.setQueryData(grnKey(saved.id), saved);
      await Promise.all([qc.invalidateQueries({ queryKey: GRN_LISTS_KEY }), qc.invalidateQueries({ queryKey: PO_LISTS_KEY }), qc.invalidateQueries({ queryKey: poKey(po.id) }), qc.invalidateQueries({ queryKey: ['stock'] })]);
      toast.success(post ? `Delivery ${saved.docNo ?? ''} recorded` : 'Draft saved');
      onDone(saved);
    },
  });
  const go = (post: boolean) => {
    setTried(true);
    if (nothing || Object.keys(errors).length > 0) return;
    save.mutate(post);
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
      <Card title="Delivery" description={`${po.vendorName} → ${po.site.code} ${po.site.name}`}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Date received">
            <Input type="date" value={grnDate} max={todayIst()} onChange={(e) => setGrnDate(e.target.value)} />
          </Field>
          <Field label="Challan no.">
            <Input value={challanNo} maxLength={50} placeholder="From the vendor's challan" onChange={(e) => setChallanNo(e.target.value)} />
          </Field>
          <Field label="Vehicle no.">
            <Input value={vehicleNo} maxLength={20} className="uppercase placeholder:normal-case" placeholder="e.g. MP 04 HE 3321" onChange={(e) => setVehicleNo(e.target.value)} />
          </Field>
        </div>
      </Card>

      <section aria-labelledby="grn-items-h" className="space-y-3">
        <div className="flex items-baseline justify-between px-1">
          <h2 id="grn-items-h" className="text-base font-semibold text-slate-900">
            What came
          </h2>
          <span className="text-label text-slate-500">Count or weigh before entering</span>
        </div>
        {tried && nothing && (
          <p role="alert" className="flex items-center gap-1.5 px-1 text-sm font-medium text-red-700">
            <TriangleAlert className="size-4" aria-hidden="true" /> Enter the quantity received of at least one item.
          </p>
        )}
        {po.lines.map((l) => {
          const s = lines[l.id]!;
          const e = tried ? (errors[l.id] ?? {}) : {};
          const left = due(l);
          const received = Number(s.received || 0);
          const accepted = Math.max(0, received - Number(s.rejected || 0));
          const over = accepted > left + 1e-9;
          const step = (d: number) => set(l.id, { received: cleanQty(Math.max(0, received + d)) });
          return (
            <Card key={l.id} className={cn(received > 0 && 'ring-1 ring-blue-500/30')}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold text-slate-900">{l.description}</p>
                  <p className="mt-0.5 text-label text-slate-500">
                    Ordered {qtyUnit(l.qty, l.unit)} · received {qtyUnit(l.receivedQty, l.unit)}
                  </p>
                </div>
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-label font-semibold tabular-nums', left > 0 ? 'bg-blue-50 text-blue-700' : 'bg-emerald-50 text-emerald-700')}>
                  {left > 0 ? `${qtyUnit(cleanQty(left), l.unit)} due` : 'Complete'}
                </span>
              </div>
              <ProgressBar className="mt-3" pct={pctOf(l.receivedQty, l.qty)} label={`${l.description} received so far`} />

              <div className="mt-4">
                <span className="mb-1.5 block text-sm font-medium text-slate-700" aria-hidden="true">
                  Received now
                </span>
                <div className="flex items-stretch gap-2">
                  <StepButton icon={Minus} label={`One less ${l.unit}`} disabled={received <= 0} onClick={() => step(-1)} />
                  <div className="relative flex-1">
                    <input
                      aria-label={`${l.description} received now`}
                      inputMode="decimal"
                      placeholder="0"
                      value={s.received}
                      aria-invalid={!!e.received}
                      onChange={(ev) => set(l.id, { received: ev.target.value })}
                      className="block h-14 w-full rounded-xl border border-slate-300 bg-white pr-16 pl-4 text-right text-2xl font-semibold text-slate-900 tabular-nums shadow-xs placeholder:text-slate-300 focus:border-blue-500 focus:ring-3 focus:ring-blue-500/15 focus:outline-none aria-[invalid=true]:border-red-500"
                    />
                    <span className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-sm font-medium text-slate-500">{l.unit}</span>
                  </div>
                  <StepButton icon={Plus} label={`One more ${l.unit}`} onClick={() => step(1)} />
                </div>
                {e.received && <p role="alert" className="mt-1.5 text-label font-medium text-red-700">{e.received}</p>}
                {left > 0 && received === 0 && (
                  <button type="button" className="mt-2 inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-blue-700 hover:text-blue-800" onClick={() => set(l.id, { received: cleanQty(left) })}>
                    <CheckCheck className="size-4" aria-hidden="true" /> All {qtyUnit(cleanQty(left), l.unit)} came
                  </button>
                )}
              </div>

              {received > 0 &&
                (s.showReject ? (
                  <div className="mt-4 grid gap-3 rounded-lg bg-amber-50/60 p-3 ring-1 ring-amber-200 sm:grid-cols-[10rem_minmax(0,1fr)]">
                    <Field label={`Rejected (${l.unit})`} error={e.rejected}>
                      <Input inputMode="decimal" inputSize="lg" className="text-right text-lg font-semibold tabular-nums" value={s.rejected} aria-invalid={!!e.rejected} onChange={(ev) => set(l.id, { rejected: ev.target.value })} />
                    </Field>
                    <Field label="Why?" error={e.reason}>
                      <Input inputSize="lg" list={`${l.id}-reasons`} value={s.reason} aria-invalid={!!e.reason} placeholder="e.g. Damaged" onChange={(ev) => set(l.id, { reason: ev.target.value })} />
                      <datalist id={`${l.id}-reasons`}>
                        {REASONS.map((r) => (
                          <option key={r} value={r} />
                        ))}
                      </datalist>
                    </Field>
                  </div>
                ) : (
                  <button type="button" className="mt-3 inline-flex min-h-9 items-center text-sm font-medium text-amber-800 hover:text-amber-900" onClick={() => set(l.id, { showReject: true })}>
                    Some of it rejected?
                  </button>
                ))}

              {received > 0 && (
                <p className={cn('mt-3 text-sm', over ? 'font-medium text-amber-800' : 'text-slate-600')}>
                  Accepted: <span className="font-semibold tabular-nums">{qtyUnit(cleanQty(accepted), l.unit)}</span>
                  {over && ' — more than is due. The office allows only a small excess.'}
                </p>
              )}
            </Card>
          );
        })}
      </section>

      <Card title="Photos" description="The challan and the material as unloaded.">
        <div className="space-y-3">
          {previews.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {previews.map((p, i) => (
                <li key={p} className="relative">
                  <img src={p} alt={`Photo ${i + 1}`} className="size-24 rounded-lg object-cover ring-1 ring-slate-200" />
                  {i >= (draft?.uploaded ?? 0) && (
                    <IconButton icon={Trash2} size="sm" label={`Remove photo ${i + 1}`} className="absolute top-1 right-1 bg-white/90 shadow-sm ring-1 ring-slate-200 backdrop-blur-sm" onClick={() => setPhotos((ps) => ps.filter((_, j) => j !== i))} />
                  )}
                </li>
              ))}
            </ul>
          )}
          <label
            htmlFor={photoId}
            className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3 transition-colors hover:border-blue-400 hover:bg-blue-50/40 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-blue-500/15"
          >
            <span className="flex size-9 items-center justify-center rounded-lg bg-white text-blue-600 shadow-xs ring-1 ring-slate-200">
              <Camera className="size-4" aria-hidden="true" />
            </span>
            <span className="text-sm">
              <span className="block font-medium text-slate-900">{photos.length ? 'Take another photo' : 'Take a photo'}</span>
              <span className="block text-label text-slate-500">Opens the camera on a phone</span>
            </span>
            <input
              id={photoId}
              type="file"
              accept="image/*"
              capture="environment"
              multiple
              className="sr-only"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                setPhotos((ps) => [...ps, ...files]);
              }}
            />
          </label>
        </div>
      </Card>

      <Card title="Note (optional)">
        <Textarea rows={2} aria-label="Note" maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Unloaded near block B" />
      </Card>

      <ErrorBanner error={save.error} />
      <StickyBar>
        <div className="flex items-center gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{filled.length}</span> of {po.lines.length} {po.lines.length === 1 ? 'item' : 'items'}
          </p>
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" disabled={save.isPending} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={PackageCheck} disabled={save.isPending} loading={save.isPending && save.variables === true}>
            Record delivery
          </Button>
        </div>
      </StickyBar>
    </form>
  );
}

function StepButton({ icon: Icon, label, disabled, onClick }: { icon: typeof Plus; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-14 shrink-0 items-center justify-center rounded-xl bg-white text-slate-700 shadow-xs ring-1 ring-slate-300 transition-colors ring-inset hover:bg-slate-50 active:bg-slate-100 disabled:opacity-40"
    >
      <Icon className="size-5" aria-hidden="true" strokeWidth={2.2} />
    </button>
  );
}

function usePreviews(files: File[]) {
  const [urls, setUrls] = useState<string[]>([]);
  useEffect(() => {
    const made = files.map((f) => URL.createObjectURL(f));
    setUrls(made);
    return () => made.forEach((u) => URL.revokeObjectURL(u));
  }, [files]);
  return urls;
}
