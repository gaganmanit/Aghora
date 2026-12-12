import { qtyToMilli } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCheck, Minus, PackageCheck, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { uploadAttachment } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Card, cn, EmptyState, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { cleanQty, pctOf, ProgressBar } from './parts';
import { refreshProcurement } from './refresh';
import { grnKey, PO_LISTS_KEY, poKey, qtyUnit, type GrnDetail, type PoDetail, type PoLine, type PoSummary } from './types';

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const REASONS = ['Damaged', 'Short in count or weight', 'Below spec / wrong grade', 'Wet or spoilt'];

interface LineState {
  received: string;
  rejected: string;
  reason: string;
  showReject: boolean;
}

interface DeliveryIntent {
  grnDate: string;
  challanNo: string | null;
  vehicleNo: string | null;
  notes: string | null;
  lines: Array<{ poLineId: string; receivedQty: string; rejectedQty: string; rejectReason: string | null }>;
}
interface DeliveryRecovery {
  id: string;
  expected: DeliveryIntent;
  outcome: 'checking' | 'unknown' | 'draft';
}

// A readback must describe the submitted delivery, rather than merely a posted document.
function matchesDelivery(saved: GrnDetail, id: string, poId: string, expected: DeliveryIntent): boolean {
  if (saved.id !== id || saved.purchaseOrderId !== poId || saved.grnDate !== expected.grnDate ||
    saved.challanNo !== expected.challanNo || saved.vehicleNo !== expected.vehicleNo || saved.notes !== expected.notes ||
    !Array.isArray(saved.lines) || saved.lines.length !== expected.lines.length) return false;
  const actual = new Map(saved.lines.map(line => [line.poLineId, line]));
  if (actual.size !== expected.lines.length) return false;
  try {
    return expected.lines.every(line => {
      const found = actual.get(line.poLineId);
      return !!found && qtyToMilli(found.receivedQty) === qtyToMilli(line.receivedQty) &&
        qtyToMilli(found.rejectedQty) === qtyToMilli(line.rejectedQty) && found.rejectReason === line.rejectReason;
    });
  } catch { return false; }
}

const knownClosed = (po: Pick<PoDetail, 'status' | 'receiptStatus'>) =>
  (po.status != null && po.status !== 'posted') || (po.receiptStatus != null && !['open', 'partial'].includes(po.receiptStatus));
const definitelyOpen = (po: PoDetail) => po.status === 'posted' && ['open', 'partial'].includes(po.receiptStatus);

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
  const [openedOrder, setOpenedOrder] = useState<PoDetail | null>(null);
  const opened = openedOrder?.id === poId ? openedOrder : null;
  useEffect(() => { if (!opened && po.data?.id === poId) setOpenedOrder(po.data); }, [opened, po.data, poId]);
  const open = (orders.data ?? []).filter(p => !knownClosed(p) && ['open', 'partial'].includes(p.receiptStatus));
  const selected = po.data?.id === poId ? po.data : opened;
  const choices = selected && !open.some(order => order.id === poId) ? [...open, selected] : open;

  if (orders.error && !orders.data && !opened) return <ErrorBanner error={orders.error} />;
  if (!orders.data && !opened) return <LoadingState />;
  if (open.length === 0 && !poId)
    return (
      <Card>
        <EmptyState icon={PackageCheck} title="No orders waiting for delivery" description="A delivery is recorded against an issued purchase order. Ask the office to issue one." />
      </Card>
    );
  return (
    <div className="space-y-5">
      {orders.error && orders.data && <Callout tone="warning" title="Could not refresh the order list"
        action={<Button variant="secondary" loading={orders.isFetching} onClick={() => void orders.refetch()}>Check order list again</Button>}>
        Your selected order and delivery entries are kept.
      </Callout>}
      <Card title="Which order?" description="The purchase order this material came against.">
        <Field label="Purchase order">
          <Select value={poId} onChange={(e) => setPoId(e.target.value)}>
            <option value="">Choose the order</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.docNo} · {p.vendorName} · {p.projectCode}
              </option>
            ))}
          </Select>
        </Field>
      </Card>
      {po.error && !opened && <ErrorBanner error={po.error} />}
      {poId && !opened && !po.error && <LoadingState />}
      {opened && <Lines key={opened.id} po={opened} current={po.data} readError={po.error} onDone={onDone} />}
    </div>
  );
}

function Lines({ po, current, readError, onDone }: { po: PoDetail; current?: PoDetail; readError: unknown; onDone: (g: GrnDetail) => void }) {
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
  const [requiresCheck, setRequiresCheck] = useState(false);
  const recovery = useRef<HTMLDivElement>(null);
  const [deliveryRecovery, setDeliveryRecovery] = useState<DeliveryRecovery | null>(null);
  const deliveryRecoveryRegion = useRef<HTMLDivElement>(null);
  const deliveryUnconfirmed = !!deliveryRecovery && deliveryRecovery.outcome !== 'draft';
  useEffect(() => {
    if (deliveryRecovery?.outcome !== 'unknown') return;
    deliveryRecoveryRegion.current?.focus({ preventScroll: true });
    deliveryRecoveryRegion.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [deliveryRecovery?.outcome]);
  const closed = !!current && knownClosed(current);
  useEffect(() => { if (closed) setRequiresCheck(true); }, [closed]);
  useEffect(() => {
    if (deliveryUnconfirmed || (!closed && !requiresCheck)) return;
    recovery.current?.focus({ preventScroll: true });
    recovery.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [closed, requiresCheck, deliveryUnconfirmed]);
  const check = useMutation({
    networkMode: 'always',
    mutationFn: () => api<PoDetail>(`/api/purchase-orders/${po.id}`),
    onSuccess: fresh => {
      if (fresh.id !== po.id) { setRequiresCheck(true); return; }
      qc.setQueryData(poKey(po.id), fresh);
      setRequiresCheck(!definitelyOpen(fresh));
      if (definitelyOpen(fresh)) save.reset();
    },
    onError: () => setRequiresCheck(true),
  });
  const blocked = closed || requiresCheck || check.isPending || deliveryUnconfirmed;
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

  const body = (): DeliveryIntent => ({
    grnDate,
    challanNo: challanNo.trim() || null,
    vehicleNo: vehicleNo.trim().toUpperCase() || null,
    notes: notes.trim() || null,
    lines: filled.map((l) => {
      const s = lines[l.id]!;
      const rej = Number(s.rejected || 0) > 0 ? s.rejected.trim() : '0';
      return { poLineId: l.id, receivedQty: s.received.trim(), rejectedQty: rej, rejectReason: rej !== '0' ? s.reason.trim() : null };
    }),
  });

  const complete = async (saved: GrnDetail, post: boolean) => {
    qc.setQueryData(grnKey(saved.id), saved);
    await refreshProcurement(qc);
    toast.success(post ? `Delivery ${saved.docNo ?? ''} recorded` : 'Draft saved');
    onDone(saved);
  };
  const readDelivery = async (request: DeliveryRecovery) => {
    const fresh = await api<GrnDetail>(`/api/grns/${request.id}`);
    return matchesDelivery(fresh, request.id, po.id, request.expected) && ['draft', 'posted'].includes(fresh.status) ? fresh : null;
  };
  const deliveryCheck = useMutation({
    networkMode: 'always',
    mutationFn: readDelivery,
    onMutate: request => setDeliveryRecovery({ ...request, outcome: 'checking' }),
    onError: (_error, request) => setDeliveryRecovery({ ...request, outcome: 'unknown' }),
    onSuccess: async (fresh, request) => {
      if (fresh?.status === 'posted') {
        setDeliveryRecovery(null);
        save.reset();
        await complete(fresh, true);
      } else setDeliveryRecovery({ ...request, outcome: fresh?.status === 'draft' ? 'draft' : 'unknown' });
    },
  });
  const postedConflict = (error: unknown) => error instanceof ApiError && error.status === 409 &&
    ['NOT_EDITABLE', 'INVALID_TRANSITION'].includes(error.code);
  const recoverKnownDelivery = async (id: string, intent: DeliveryIntent, post: boolean) => {
    const request: DeliveryRecovery = { id, expected: intent, outcome: 'checking' };
    setDeliveryRecovery(request);
    try {
      const fresh = await readDelivery(request);
      if (fresh?.status === 'posted') {
        setDeliveryRecovery(null);
        return { saved: fresh, post: true };
      }
      setDeliveryRecovery({ ...request, outcome: fresh?.status === 'draft' ? 'draft' : 'unknown' });
    } catch { setDeliveryRecovery({ ...request, outcome: 'unknown' }); }
    return { saved: null, post };
  };
  const save = useMutation({
    mutationFn: async (post: boolean) => {
      const intent = body();
      let id = draft?.id;
      let uploaded = draft?.uploaded ?? 0;
      if (id) {
        try { await api<GrnDetail>(`/api/grns/${id}`, { method: 'PATCH', body: intent }); }
        catch (error) {
          if (postedConflict(error)) return recoverKnownDelivery(id, intent, post);
          throw error;
        }
      } else id = (await api<GrnDetail>('/api/grns', { method: 'POST', body: { purchaseOrderId: po.id, ...intent } })).id;
      setDraft({ id, uploaded });
      for (const f of photos.slice(uploaded)) {
        await uploadAttachment('grn', id, f);
        uploaded += 1;
        setDraft({ id, uploaded });
      }
      if (!post) return { saved: await api<GrnDetail>(`/api/grns/${id}`), post };
      try {
        return { saved: await api<GrnDetail>(`/api/grns/${id}/submit`, { method: 'POST', body: {} }), post };
      } catch (error) {
        // Only submission of this known draft can be recovered by its exact ID. A failed
        // creation without a returned ID never becomes a guessed draft or readback.
        if (error instanceof ApiError && error.status < 500 && error.status !== 408 && !postedConflict(error)) throw error;
        return recoverKnownDelivery(id, intent, post);
      }
    },
    onError: error => {
      if (error instanceof ApiError && error.code === 'PO_NOT_OPEN') setRequiresCheck(true);
    },
    onSuccess: async ({ saved, post }) => {
      if (saved) await complete(saved, post);
    },
  });
  const go = (post: boolean) => {
    setTried(true);
    if (blocked || save.isPending || nothing || Object.keys(errors).length > 0) return;
    setDeliveryRecovery(null);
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
      {(closed || requiresCheck || check.isPending || readError || check.isError) && <div ref={recovery} tabIndex={-1} role="region" aria-label="Delivery order recovery" className="scroll-mt-24 space-y-3 outline-none">
        <Callout role="alert" tone="warning" title={check.isPending ? 'Checking purchase order' : check.isError || (readError && !closed && !requiresCheck) ? 'Could not check this purchase order' : 'Order no longer open for delivery'}
          action={<Button variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>Check order again</Button>}>
          <p className="font-medium">{po.docNo ?? 'Selected order'} · {po.vendorName} · {po.projectCode}</p>
          <p>Your delivery entries and any saved draft are kept. Check that this order is issued and open before continuing.</p>
        </Callout>
        {check.isPending && <p role="status" className="text-sm text-slate-600">Checking the purchase order…</p>}
      </div>}
      {deliveryRecovery && <div ref={deliveryRecoveryRegion} tabIndex={-1} role="region" aria-label="Delivery recovery" className="scroll-mt-24 outline-none">
        <Callout role={deliveryRecovery.outcome === 'checking' ? 'status' : 'alert'} tone={deliveryRecovery.outcome === 'draft' ? 'info' : 'warning'}
          title={deliveryRecovery.outcome === 'checking' ? 'Checking delivery status' : deliveryRecovery.outcome === 'draft' ? 'Delivery remains a draft' : 'Delivery status not confirmed'}
          action={deliveryRecovery.outcome !== 'draft' && <Button variant="secondary" loading={deliveryRecovery.outcome === 'checking'} onClick={() => deliveryCheck.mutate(deliveryRecovery)}>Check delivery again</Button>}>
          {deliveryRecovery.outcome === 'draft'
            ? 'The saved delivery is still a draft. Your entries and photos are kept. Review them before trying again while the order is open.'
            : 'The recording response was not confirmed. Check this saved delivery before saving or recording again. Your entries and photos are kept.'}
        </Callout>
      </div>}
      <Card title="Delivery" description={`${po.vendorName} → ${po.site?.code ?? po.projectCode} ${po.site?.name ?? po.projectName}`}>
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

      {!requiresCheck && !closed && !deliveryUnconfirmed && <ErrorBanner error={save.error} />}
      <StickyBar>
        <div className="flex items-center gap-3">
          <p className="mr-auto hidden text-sm whitespace-nowrap text-slate-500 sm:block">
            <span className="font-semibold text-slate-900 tabular-nums">{filled.length}</span> of {po.lines.length} {po.lines.length === 1 ? 'item' : 'items'}
          </p>
          <span className="flex-1 sm:hidden" />
          <Button variant="secondary" disabled={save.isPending || blocked} loading={save.isPending && save.variables === false} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={PackageCheck} disabled={save.isPending || blocked} loading={save.isPending && save.variables === true}>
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
