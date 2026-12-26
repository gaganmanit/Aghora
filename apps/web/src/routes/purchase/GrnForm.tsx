import { qtyToMilli, RECOVERY } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera, CheckCheck, Minus, PackageCheck, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { forgetGrnRequest, keepGrnRequest, readGrnRequest } from './grnRequest';
import { uploadAttachment } from '../../components/Attachments';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Card, cn, EmptyState, Field, IconButton, Input, LoadingState, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { cleanQty, pctOf, ProgressBar } from './parts';
import { EMPTY_QUALITY, LineQualityFields, qualityProblem, saveLineQuality, type LineQuality } from './GrnLineQuality';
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
interface CreationRequest {
  key: string;
  original: DeliveryIntent | null;
  post: boolean;
  restored: boolean;
  phase: 'sending' | 'checking' | 'uncertain' | 'changed' | 'missing' | 'resume' | 'review' | 'known' | 'invalid';
  found: GrnDetail | null;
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
export function GrnForm({ poId: initialPoId, onSelectOrder, onDone }: { poId?: string; onSelectOrder?: (id: string) => void; onDone: (g: GrnDetail) => void }) {
  const me = useMe();
  const [locked, setLocked] = useState(false);
  const orders = useQuery({ queryKey: [...PO_LISTS_KEY, { open: true }], queryFn: () => api<PoSummary[]>('/api/purchase-orders?status=posted') });
  const [poId, setPoId] = useState(initialPoId ?? '');
  const po = useQuery({ queryKey: poKey(poId), queryFn: () => api<PoDetail>(`/api/purchase-orders/${poId}`), enabled: !!poId });
  const [openedOrder, setOpenedOrder] = useState<PoDetail | null>(null);
  const opened = openedOrder?.id === poId ? openedOrder : null;
  useEffect(() => { if (!opened && po.data?.id === poId) setOpenedOrder(po.data); }, [opened, po.data, poId]);
  const open = (orders.data ?? []).filter(p => !knownClosed(p) && ['open', 'partial'].includes(p.receiptStatus));
  const selected = po.data?.id === poId ? po.data : opened;
  const choices = selected && !open.some(order => order.id === poId) ? [...open, selected] : open;

  if (!me.data && me.error) return <ErrorBanner error={me.error} />;
  if (!me.data) return <LoadingState />;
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
          <Select value={poId} disabled={locked || !!readGrnRequest(me.data.id, poId)} onChange={(e) => {
            if (locked) return;
            if (onSelectOrder) onSelectOrder(e.target.value);
            else setPoId(e.target.value);
          }}>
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
      {opened && <Lines key={`${me.data.id}.${opened.id}`} ownerId={me.data.id} onLock={setLocked} po={opened} current={po.data} readError={po.error} onDone={onDone} />}
    </div>
  );
}

function Lines({ po, current, readError, onDone, ownerId, onLock }: { ownerId: string; onLock: (locked: boolean) => void; po: PoDetail; current?: PoDetail; readError: unknown; onDone: (g: GrnDetail) => void }) {
  const qc = useQueryClient();
  const photoId = useId();
  const [restored] = useState(() => readGrnRequest(ownerId, po.id));
  const [creation, setCreation] = useState<CreationRequest | null>(() => restored ? { key: restored.requestId, original: null, post: false, restored: true, phase: 'uncertain', found: null } : null);
  const activeKey = useRef(restored?.requestId ?? null);
  const busy = useRef(false);
  const [storageFailed, setStorageFailed] = useState(!!restored && !restored.stored);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const forget = (key: string) => { forgetGrnRequest(ownerId, po.id, key); if (activeKey.current === key) activeKey.current = null; };
  const requestBlocked = !!creation && creation.phase !== 'known';
  const creationNotice = useRef<HTMLDivElement>(null);
  const showRequest = requestBlocked && creation.phase !== 'sending';
  useEffect(() => {
    if (!showRequest || creation?.phase === 'checking') return;
    creationNotice.current?.focus({ preventScroll: true });
    creationNotice.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [showRequest, creation?.phase]);
  const [grnDate, setGrnDate] = useState(todayIst());
  const [challanNo, setChallanNo] = useState('');
  const [vehicleNo, setVehicleNo] = useState('');
  const [notes, setNotes] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [lines, setLines] = useState<Record<string, LineState>>(() =>
    Object.fromEntries(po.lines.map((l) => [l.id, { received: '', rejected: '', reason: '', showReject: false }])),
  );
  const [tried, setTried] = useState(false);
  // Pass 13, 1.6: brand, batch and certificate on lines of items that need one (asked when recording).
  const [quality, setQuality] = useState<Record<string, LineQuality>>({});
  const [postTried, setPostTried] = useState(false);
  const certUploads = useRef(new Map<File, string>());
  // A draft that was saved but failed to post: retries update it instead of making another.
  const [draft, setDraft] = useState<{ id: string; uploaded: number; date: string; revision: string } | null>(null);
  const [changedDraft, setChangedDraft] = useState<string | null>(null);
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
      if (definitelyOpen(fresh)) { save.reset(); retryRequest.reset(); }
    },
    onError: () => setRequiresCheck(true),
  });
  const blocked = !!changedDraft || closed || requiresCheck || check.isPending || deliveryUnconfirmed || requestBlocked;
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
  const certProblems: Record<string, string> = {};
  for (const l of filled) {
    const problem = l.needsCertificate ? qualityProblem(quality[l.id] ?? EMPTY_QUALITY, l.description) : undefined;
    if (problem) certProblems[l.id] = problem;
  }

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
    if (activeKey.current) forget(activeKey.current);
    qc.setQueryData(grnKey(saved.id), saved);
    await refreshProcurement(qc);
    toast.success(post ? `Delivery ${saved.docNo ?? ''} recorded` : 'Draft saved');
    if (mounted.current) onDone(saved);
  };
  const beginRequest = (intent: DeliveryIntent, post: boolean, previous?: CreationRequest) => {
    const request: CreationRequest = previous
      ? { ...previous, original: previous.original ?? intent, phase: 'sending', found: null }
      : { key: activeKey.current ?? crypto.randomUUID(), original: intent, post, restored: false, phase: 'sending', found: null };
    requestCheck.reset();
    activeKey.current = request.key;
    setStorageFailed(!keepGrnRequest(ownerId, po.id, request.key));
    setCreation(request);
    return request;
  };
  const createDelivery = async (request: CreationRequest) => {
    try { return await api<GrnDetail & { replayed?: boolean }>('/api/grns', { method: 'POST', body: { purchaseOrderId: po.id, ...request.original!, requestId: request.key } }); }
    catch (error) {
      const definitive = error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status) && error.code !== 'GRN_REQUEST_CHANGED';
      if (definitive) { forget(request.key); if (mounted.current) setCreation(null); throw error; }
      if (mounted.current) setCreation({ ...request, phase: error instanceof ApiError && error.code === 'GRN_REQUEST_CHANGED' ? 'changed' : 'uncertain' });
      return null;
    }
  };
  const foundRequest = (request: CreationRequest, found: GrnDetail, freshOrder?: PoDetail) => {
    if (!mounted.current) return;
    if (!found || typeof found.id !== 'string' || found.purchaseOrderId !== po.id || found.createdBy !== ownerId) {
      setCreation({ ...request, phase: 'invalid', found: null }); return;
    }
    const eligible = !!freshOrder && freshOrder.id === po.id && definitelyOpen(freshOrder);
    const resume = !request.restored && !!request.original && found.status === 'draft' &&
      matchesDelivery(found, found.id, po.id, request.original) && Array.isArray(found.attachments) && found.attachments.length === 0 && eligible;
    qc.setQueryData(grnKey(found.id), found);
    setCreation({ ...request, phase: resume ? 'resume' : 'review', found });
  };
  const requestCheck = useMutation({
    networkMode: 'always',
    mutationFn: async (request: CreationRequest) => {
      const [lookup, order] = await Promise.allSettled([
        api<{ delivery: GrnDetail | null }>(`/api/grns/requests/${request.key}?purchaseOrderId=${encodeURIComponent(po.id)}`),
        api<PoDetail>(`/api/purchase-orders/${po.id}`),
      ]);
      if (lookup.status === 'rejected') throw lookup.reason;
      if (!lookup.value || !('delivery' in lookup.value)) throw new Error(RECOVERY.unexpectedReply('delivery'));
      return { delivery: lookup.value.delivery, order: order.status === 'fulfilled' && order.value.id === po.id ? order.value : null };
    },
    onMutate: request => setCreation({ ...request, phase: 'checking' }),
    onError: (_error, request) => { if (mounted.current) setCreation({ ...request, phase: 'uncertain' }); },
    onSuccess: (result, request) => {
      if (!mounted.current) return;
      if (result.order) qc.setQueryData(poKey(po.id), result.order);
      setRequiresCheck(!result.order || !definitelyOpen(result.order));
      if (result.delivery === null) setCreation({ ...request, phase: 'missing', found: null });
      else foundRequest(request, result.delivery, result.order ?? undefined);
    },
    onSettled: () => { busy.current = false; },
  });
  const retryRequest = useMutation({
    networkMode: 'always',
    mutationFn: async (request: CreationRequest) => {
      const next = beginRequest(request.original ?? body(), request.post, request);
      const delivery = await createDelivery(next);
      return { request: next, delivery };
    },
    onError: error => { if (error instanceof ApiError && error.code === 'PO_NOT_OPEN') setRequiresCheck(true); },
    onSuccess: result => {
      if (result.delivery) foundRequest({ ...result.request, restored: result.request.restored && !!result.delivery.replayed }, result.delivery, current ?? po);
    },
    onSettled: () => { busy.current = false; },
  });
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
      let savedDraft: GrnDetail;
      let uploaded = draft?.uploaded ?? 0;
      if (draft) {
        try {
          savedDraft = await api<GrnDetail>(`/api/grns/${draft.id}`, {
            method: 'PATCH', headers: { 'if-match': JSON.stringify(draft.revision) },
            body: { ...intent, expectedGrnDate: draft.date },
          });
        } catch (error) {
          if (postedConflict(error)) return recoverKnownDelivery(draft.id, intent, post);
          throw error;
        }
      } else {
        const request = beginRequest(intent, post);
        const created = await createDelivery(request);
        if (!created || !mounted.current) return { saved: null, post };
        if (created.replayed || (created.status != null && created.status !== 'draft')) {
          foundRequest(request, created, current ?? po); return { saved: null, post };
        }
        savedDraft = created;
        setCreation({ ...request, phase: 'known', found: created });
      }
      const { id, updatedAt: revision } = savedDraft;
      const date = intent.grnDate;
      setDraft({ id, uploaded, date, revision });
      for (const f of photos.slice(uploaded)) {
        if (!mounted.current) return { saved: null, post };
        // A phone photo goes up smaller; the form keeps the original for a retry.
        await uploadAttachment('grn', id, await shrinkPhoto(f));
        uploaded += 1;
        setDraft({ id, uploaded, date, revision });
      }
      if (!mounted.current) return { saved: null, post };
      // Pass 13, 1.6: each line's brand, batch and certificate, saved on the draft before it is recorded.
      for (const [i, l] of filled.entries()) {
        if (l.needsCertificate && quality[l.id]) await saveLineQuality(id, i + 1, quality[l.id]!, certUploads.current);
      }
      if (!post) return { saved: await api<GrnDetail>(`/api/grns/${id}`), post };
      try {
        return { saved: await api<GrnDetail>(`/api/grns/${id}/submit`, {
          method: 'POST', headers: { 'if-match': JSON.stringify(revision) }, body: { expectedGrnDate: date },
        }), post };
      } catch (error) {
        // Only submission of this known draft can be recovered by its exact ID. A failed
        // creation without a returned ID never becomes a guessed draft or readback.
        if (error instanceof ApiError && error.status < 500 && error.status !== 408 && !postedConflict(error)) throw error;
        return recoverKnownDelivery(id, intent, post);
      }
    },
    onError: error => {
      if (error instanceof ApiError && error.code === 'PO_NOT_OPEN') setRequiresCheck(true);
      if (error instanceof ApiError && ['GRN_CHANGED', 'GRN_DATE_CHANGED'].includes(error.code)) {
        const id = draft?.id ?? creation?.found?.id;
        if (id) setChangedDraft(id);
      }
    },
    onSuccess: async ({ saved, post }) => {
      if (saved) await complete(saved, post);
    },
    onSettled: () => { busy.current = false; },
  });
  const fieldsFrozen = !!changedDraft || save.isPending || retryRequest.isPending || deliveryUnconfirmed ||
    (!!creation && creation.phase !== 'known' && !(creation.restored && creation.phase === 'missing'));
  useEffect(() => {
    onLock(!!creation || !!draft || save.isPending || deliveryUnconfirmed);
    return () => onLock(false);
  }, [creation, draft, save.isPending, deliveryUnconfirmed, onLock]);
  const dateProblem = !grnDate ? 'Enter the date received.' : grnDate > todayIst() ? 'Enter today or an earlier date.' : undefined;
  const go = (post: boolean) => {
    setTried(true);
    if (dateProblem) {
      document.getElementById('delivery-date')?.focus();
      return;
    }
    if (post) setPostTried(true);
    if (post && Object.keys(certProblems).length > 0) return;
    if (busy.current || blocked || save.isPending || nothing || Object.keys(errors).length > 0) return;
    busy.current = true;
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
      {showRequest && <div ref={creationNotice} role="region" aria-label="Delivery request recovery" tabIndex={-1} className="outline-none">
        <Callout role="alert" tone="warning"
          title={requestCheck.isError ? 'Could not check this delivery request' : creation.phase === 'changed' ? 'Delivery request changed' : creation.phase === 'missing' ? 'No delivery found for this request' : creation.found ? 'Saved delivery found' : 'Delivery request not confirmed'}
          action={<div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={requestCheck.isPending} disabled={save.isPending || retryRequest.isPending} onClick={() => { if (!busy.current) { busy.current = true; requestCheck.mutate(creation); } }}>Check delivery request</Button>
            {creation.phase === 'missing' && !closed && !requiresCheck && !readError && definitelyOpen(current ?? po) && <Button loading={retryRequest.isPending} onClick={() => {
              setTried(true); if (!busy.current && !nothing && Object.keys(errors).length === 0 && !retryRequest.isPending) { busy.current = true; retryRequest.mutate(creation); }
            }}>Retry delivery request</Button>}
            {creation.phase === 'resume' && !closed && !requiresCheck && !readError && <Button onClick={() => {
              if (!creation.found || !definitelyOpen(current ?? po)) return;
              setDraft({ id: creation.found.id, uploaded: 0, date: creation.found.grnDate, revision: creation.found.updatedAt });
              setCreation({ ...creation, phase: 'known' }); save.reset();
            }}>Continue saved delivery</Button>}
            {creation.found && <a href={`/deliveries/${creation.found.id}`} target={photos.length ? '_blank' : undefined} rel={photos.length ? 'noopener noreferrer' : undefined}
              className="inline-flex items-center font-medium text-blue-700 underline" onClick={event => {
                if (photos.length) return;
                event.preventDefault(); forget(creation.key); onDone(creation.found!);
              }}>Open saved delivery</a>}
          </div>}>
          {creation.phase === 'missing' ? 'Retrying uses this same request reference and may create a draft if the first request did not reach the server. Review the order before retrying.'
            : creation.phase === 'resume' ? 'Continue to review your entries before saving or recording this draft.'
            : creation.found ? 'Review this receipt and its current status. This form will not overwrite it or record it automatically.'
            : creation.restored && !creation.original ? 'A pending request reference was restored. Delivery entries and photos are not restored after a reload. Check this request before starting another.'
            : 'Your entered delivery and photos are kept. Check this request before saving or recording again.'}
        </Callout>
      </div>}
      {showRequest && creation.found && photos.length > 0 && <Callout tone="info">
        The saved delivery opens in a new tab. {creation.phase === 'resume'
          ? 'Continue here to upload your photos when you save or record.'
          : 'Save your photos from this form before leaving.'}
      </Callout>}
      {storageFailed && <Callout tone="warning">This browser could not keep the recovery reference in session storage. Keep this form open until the request is confirmed.</Callout>}
      <fieldset disabled={fieldsFrozen} className="space-y-5">
      <Card title="Delivery" description={`${po.vendorName} → ${po.site?.code ?? po.projectCode} ${po.site?.name ?? po.projectName}`}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Date received" error={tried ? dateProblem : undefined}>
            <Input id="delivery-date" type="date" value={grnDate} max={todayIst()} onChange={(e) => setGrnDate(e.target.value)} />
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
              {received > 0 && l.needsCertificate && (
                <LineQualityFields
                  item={l.description}
                  value={quality[l.id] ?? EMPTY_QUALITY}
                  problem={postTried ? certProblems[l.id] : undefined}
                  onChange={(q) => setQuality((qs) => ({ ...qs, [l.id]: q }))}
                />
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
                  {creation?.found && <a href={p} download={photos[i]?.name} className="mt-1 inline-block text-label font-medium text-blue-700 underline">Save photo {i + 1}</a>}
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

      </fieldset>
      {changedDraft && <Callout tone="warning" role="alert" title="Delivery changed in another tab"
        action={<a href={`/deliveries/${changedDraft}`} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-700 underline">Review saved delivery</a>}>
        Your entries and photos are kept here. Open the latest delivery before continuing.
      </Callout>}
      {!changedDraft && !requiresCheck && !closed && !deliveryUnconfirmed && !requestBlocked && <ErrorBanner error={retryRequest.error ?? save.error} />}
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
