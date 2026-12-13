import { can, stockTransferCreateSchema } from '@aghora/shared';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRight, Plus, Send, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Select, StickyBar, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import type { StockBalance } from '../purchase/types';
import { archiveTransfer, assertTransferRecord, forgetTransfer, markTransferAccessCheck, readEarlierTransfers, readTransferRef, rememberTransfer, retainTransfer, sameTransferContents, transferIntent, type CheckedTransfer, type TransferInput, type TransferIntent } from './transferRecovery';
import { docKey, listKey, QTY_RE, qtyUnit, STOCK_CONTROL_PATH, type TransferDetail } from './types';

interface Site {
  id: string;
  code: string;
  name: string;
  status?: string;
}
const actorState = (actor?: SessionUser) => JSON.stringify(actor ? { id: actor.id, role: actor.role, active: actor.active, projectIds: actor.projectIds } : null);
const contextChanged = () => new ApiError(409, 'TRANSFER_OPERATOR_CHANGED', 'The account or site access changed. Return with the original account and check this transfer.');
const definitiveReadLoss = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

export function NewTransferPage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader eyebrow={<BackLink to={`${STOCK_CONTROL_PATH}/transfers`}>Transfers</BackLink>} title="New transfer" description="Material leaves one site for another. It moves in the books when a manager approves." />
      <TransferForm onDone={(t) => void navigate({ to: '/stock-control/transfers/$id', params: { id: t.id } })} />
    </div>
  );
}

interface Line {
  key: number;
  itemId: string;
  qty: string;
}

export function TransferForm({ onDone }: { onDone: (t: TransferDetail) => void }) {
  const me = useMe();
  const opening = useRef<SessionUser | null>(null);
  if (!opening.current && me.data) opening.current = me.data;
  if (!opening.current) return <ErrorBanner error={me.error} />;
  return <TransferEditor opening={opening.current} live={me.data} authError={me.error} onDone={onDone} />;
}

function TransferEditor({ opening, live, authError, onDone }: { opening: SessionUser; live?: SessionUser; authError: unknown; onDone: (t: TransferDetail) => void }) {
  const qc = useQueryClient(), actorId = opening.id;
  const [initial] = useState(() => {
    try { const requestId = readTransferRef(actorId); return { requestId, intent: transferIntent(actorId, requestId), earlier: readEarlierTransfers(actorId), error: null as unknown }; }
    catch (error) { return { requestId: null, intent: null, earlier: [] as string[], error }; }
  });
  const [intent, setIntent] = useState<TransferIntent | null>(initial.intent);
  const [requestId, setRequestId] = useState(initial.requestId), [earlier, setEarlier] = useState(initial.earlier);
  const [fromProjectId, setFrom] = useState(initial.intent?.body.fromProjectId ?? '');
  const [toProjectId, setTo] = useState(initial.intent?.body.toProjectId ?? '');
  const [transferDate, setDate] = useState(initial.intent?.body.transferDate ?? todayIst());
  const [vehicleNo, setVehicle] = useState(initial.intent?.body.vehicleNo ?? '');
  const [note, setNote] = useState(initial.intent?.body.note ?? '');
  const [lines, setLines] = useState<Line[]>(initial.intent?.body.lines.map((row, i) => ({ key: i + 1, itemId: row.itemId, qty: String(row.qty) })) ?? [{ key: 1, itemId: '', qty: '' }]);
  const [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [focusChecking, setFocusChecking] = useState(false), [error, setError] = useState<unknown>(initial.error);
  const [checked, setChecked] = useState<CheckedTransfer | null>(null), [absent, setAbsent] = useState(false), [paused, setPaused] = useState(initial.intent?.requiresAccessCheck ?? false);
  const [earlierResult, setEarlierResult] = useState<CheckedTransfer | null>(null);
  const accessLatch = useRef(initial.intent?.requiresAccessCheck ?? false);
  const keepPrivate = () => { accessLatch.current = true; markTransferAccessCheck(actorId, requestId, true); setPaused(true); };
  const busyRef = useRef(false), mounted = useRef(true), epoch = useRef(0), authority = actorState(live), authorityRef = useRef(authority);
  if (authorityRef.current !== authority) { authorityRef.current = authority; epoch.current++; }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++; }; }, []);
  const allowed = !!live && live.id === actorId && live.active && can(live.role, 'stock.transfer') && (live.role !== 'supervisor' || !fromProjectId || live.projectIds.includes(fromProjectId));
  useEffect(() => { setChecked(null); setAbsent(false); setEarlierResult(null); setFocusChecking(false); if (!allowed || authError) keepPrivate(); }, [allowed, authError, authority]);
  const sourceKey = ['stock-transfer', 'sources', actorId], siteKey = ['stock-transfer', 'sites', actorId];
  const sources = useQuery({ queryKey: sourceKey, queryFn: () => api<Site[]>('/api/projects'), enabled: allowed, retry: false, refetchOnWindowFocus: 'always' });
  const sites = useQuery({ queryKey: siteKey, queryFn: () => api<Site[]>('/api/site/sites'), enabled: allowed, retry: false, refetchOnWindowFocus: 'always' });
  const stockKey = ['stock', 'balances', fromProjectId, actorId];
  const stock = useQuery({ queryKey: stockKey, queryFn: () => api<StockBalance[]>(`/api/stock/balances?projectId=${encodeURIComponent(fromProjectId)}`), enabled: allowed && !!fromProjectId, retry: false, refetchOnWindowFocus: 'always' });
  const sourceMissing = !!fromProjectId && !!sources.data && !sources.isFetching && !sources.isError && !sources.data.some(site => site.id === fromProjectId);
  const readLoss = sourceMissing || definitiveReadLoss(sources.error) || definitiveReadLoss(sites.error) || definitiveReadLoss(stock.error);
  useEffect(() => { if (readLoss) { keepPrivate(); setChecked(null); setAbsent(false); } }, [readLoss]);
  const visible = allowed && !authError && !readLoss && !paused;
  const receiverOnly = !!intent && live?.id === actorId && live.active && !authError && live.role === 'supervisor'
    && !live.projectIds.includes(intent.body.fromProjectId) && live.projectIds.includes(intent.body.toProjectId);
  const showChecked = !!checked && (visible || receiverOnly);
  const showEditor = visible && (!requestId || !!intent);
  const onHand = !stock.isError ? (stock.data ?? []).filter(b => Number(b.qty) > 0) : [];
  const bal = (itemId: string) => onHand.find(b => b.itemId === itemId);
  const setLine = (key: number, patch: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l));
  const lineError = (l: Line) => {
    if (!l.itemId) return 'Choose the material';
    if (!QTY_RE.test(l.qty.trim()) || Number(l.qty) <= 0) return 'Enter the quantity';
    const b = bal(l.itemId);
    if (!b) return 'Check current stock before sending';
    if (Number(l.qty) > Number(b.qty)) return `Only ${qtyUnit(b.qty, b.uom)} at the site`;
    return undefined;
  };
  const errors = { from: !fromProjectId ? 'Choose the sending site' : undefined,
    to: !toProjectId ? 'Choose the receiving site' : toProjectId === fromProjectId ? 'Choose another site' : undefined, lines: lines.some(l => lineError(l)) };
  const contextError = sources.error || sites.error || (fromProjectId && stock.error);
  const ready = visible && !focusChecking && !contextError && !sources.isFetching && !sites.isFetching && !stock.isFetching && !!sources.data && !!sites.data && !!stock.data;
  const frozen = busy || focusChecking || !!requestId;
  const observe = () => {
    const started = epoch.current, observed = actorState(qc.getQueryData<SessionUser>(['me']));
    const guard = () => { if (!mounted.current || started !== epoch.current || observed !== actorState(qc.getQueryData<SessionUser>(['me']))) throw contextChanged(); };
    const confirm = async () => {
      guard(); const fresh = await api<SessionUser>('/api/me'); guard();
      if (fresh.id !== actorId || !fresh.active || !can(fresh.role, 'stock.transfer') || actorState(fresh) !== observed) {
        qc.setQueryData(['me'], fresh); throw contextChanged();
      }
      qc.setQueryData(['me'], fresh);
    };
    return { started, guard, confirm };
  };
  const operate = async (action: (guard: () => void, confirm: () => Promise<void>) => Promise<void>, readOnly = false) => {
    if (busyRef.current || (!allowed && !(readOnly && live?.id === actorId))) return;
    busyRef.current = true; setBusy(true); setError(null);
    const { started, guard, confirm } = observe();
    try { await action(guard, confirm); }
    catch (cause) {
      // A later focus/identity check owns visibility; an older reply cannot undo it.
      if (mounted.current && started === epoch.current) {
        setError(cause); setChecked(null); setAbsent(false);
        if (definitiveReadLoss(cause) || cause instanceof ApiError && cause.code === 'TRANSFER_OPERATOR_CHANGED') keepPrivate();
      }
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  const checkScope = async (guard: () => void, confirm: () => Promise<void>, body?: TransferInput, requireActive = false) => {
    await confirm();
    const [projects, receiving] = await Promise.all([api<Site[]>('/api/projects'), api<Site[]>('/api/site/sites')]); guard();
    qc.setQueryData(sourceKey, projects); qc.setQueryData(siteKey, receiving);
    if (body && (!projects.some(p => p.id === body.fromProjectId && (!requireActive || p.status === undefined || p.status === 'active')) || requireActive && !receiving.some(p => p.id === body.toProjectId && (p.status === undefined || p.status === 'active')))) throw new ApiError(403, 'TRANSFER_SITE_UNAVAILABLE', 'The original transfer sites are unavailable. Check site access before continuing.');
    if (body && live?.role === 'supervisor' && !live.projectIds.includes(body.fromProjectId)) throw contextChanged();
    await confirm(); guard();
  };
  const lookup = async (key: string, guard: () => void, confirm: () => Promise<void>) => {
    const original = key === requestId ? intent : null;
    // The receiver may review the server copy. Local edits and all write paths still require the sending site.
    if (receiverOnly && original) await confirm();
    else await checkScope(guard, confirm, original?.body);
    try {
      const record = await api<CheckedTransfer>(`/api/stock-transfers/requests/${encodeURIComponent(key)}?expectedOperatorId=${encodeURIComponent(actorId)}`); guard(); await confirm();
      assertTransferRecord(record, actorId, key, original?.createdId);
      if (receiverOnly && original && record.toProjectId !== original.body.toProjectId) throw contextChanged();
      return record;
    } catch (cause) {
      guard();
      if (cause instanceof ApiError && cause.status === 404 && cause.code === 'TRANSFER_REQUEST_NOT_FOUND') { await confirm(); return null; }
      throw cause;
    }
  };
  const retainKnown = (current: TransferIntent, record: CheckedTransfer) => {
    const next = { ...current, createdId: record.id, requiresAccessCheck: accessLatch.current }; rememberTransfer(actorId, next); setIntent(next); return next;
  };
  const complete = (record: CheckedTransfer, key: string, reviewing = false) => {
    forgetTransfer(actorId, key); setRequestId(null); setIntent(null); setChecked(null);
    qc.setQueryData(docKey('stock_transfer', record.id), record);
    void qc.invalidateQueries({ queryKey: listKey('stock_transfer') }); void qc.invalidateQueries({ queryKey: ['approvals'] });
    if (!reviewing) toast.success(record.status === 'submitted' ? 'Transfer sent for approval' : 'Draft saved');
    onDone(record);
  };
  const submitDraft = async (record: CheckedTransfer, guard: () => void, confirm: () => Promise<void>) => {
    await confirm(); guard();
    const result = await api<CheckedTransfer>(`/api/stock-transfers/${record.id}/submit`, { method: 'POST', body: { expectedUpdatedAt: record.updatedAt, expectedOperatorId: actorId } });
    guard(); await confirm(); assertTransferRecord(result, actorId, undefined, record.id);
    if (result.fromProjectId !== record.fromProjectId || result.toProjectId !== record.toProjectId || result.status !== 'submitted') throw new ApiError(502, 'TRANSFER_RESPONSE_MISMATCH', 'The transfer submission could not be confirmed. Check the saved transfer.');
    return result;
  };
  const create = async (current: TransferIntent, guard: () => void, confirm: () => Promise<void>, recovery: boolean) => {
    await checkScope(guard, confirm, current.body, true); retainTransfer(actorId, current); guard();
    let record: CheckedTransfer;
    try { record = await api<CheckedTransfer>('/api/stock-transfers', { method: 'POST', body: { ...current.body, requestId: current.requestId, expectedOperatorId: actorId } }); }
    catch (cause) {
      guard();
      if (cause instanceof ApiError && [400, 422].includes(cause.status)) { forgetTransfer(actorId, current.requestId); setRequestId(null); setIntent(null); }
      throw cause;
    }
    guard(); assertTransferRecord(record, actorId, current.requestId, current.createdId); retainKnown(current, record); await confirm();
    if (recovery || record.replayed || record.status !== 'draft' || !sameTransferContents(record, current.body)) { setChecked(record); setAbsent(false); setPaused(false); return; }
    if (current.submit) record = await submitDraft(record, guard, confirm);
    guard(); complete(record, current.requestId);
  };
  const go = (submit: boolean) => {
    setTried(true); if (busyRef.current || requestId || !ready || errors.from || errors.to || errors.lines) return;
    const parsed = stockTransferCreateSchema.safeParse({ fromProjectId, toProjectId, transferDate, vehicleNo: vehicleNo.trim() || null, note: note.trim() || null, lines: lines.map(l => ({ itemId: l.itemId, qty: l.qty.trim() })) });
    if (!parsed.success) { setError(new ApiError(422, 'VALIDATION', parsed.error.issues[0]?.message ?? 'Check the transfer details')); return; }
    const current: TransferIntent = { requestId: crypto.randomUUID(), body: parsed.data, submit };
    setIntent(current); setRequestId(current.requestId);
    void operate(async (guard, confirm) => { retainTransfer(actorId, current); await create(current, guard, confirm, false); });
  };
  const check = () => void operate(async (guard, confirm) => {
    const record = requestId ? await lookup(requestId, guard, confirm) : null;
    if (!requestId) await checkScope(guard, confirm, fromProjectId && toProjectId ? { fromProjectId, toProjectId, transferDate, lines: lines.map(l => ({ itemId: l.itemId, qty: l.qty })) } : undefined);
    if (receiverOnly) {
      if (!record) throw new ApiError(404, 'TRANSFER_REQUEST_NOT_FOUND', 'No transfer is available at the receiving site.');
      setChecked(record);
      return;
    }
    if (record && intent) retainKnown(intent, record);
    setChecked(record); setAbsent(!!requestId && !record);
    const reads = await Promise.all([sources.refetch(), sites.refetch(), ...(fromProjectId ? [stock.refetch()] : [])]); guard();
    const failed = reads.find(read => read.error);
    if (failed) throw failed.error;
    accessLatch.current = false; markTransferAccessCheck(actorId, requestId, false); setPaused(false);
  }, true);
  const retry = () => void operate(async (guard, confirm) => {
    if (!requestId || !intent || intent.createdId) return;
    const record = await lookup(requestId, guard, confirm);
    if (record) { retainKnown(intent, record); setChecked(record); setAbsent(false); setPaused(false); return; }
    await create(intent, guard, confirm, true);
  });
  const sendChecked = () => void operate(async (guard, confirm) => {
    if (!requestId || !intent || !checked) return;
    const record = await lookup(requestId, guard, confirm);
    if (!record) { setChecked(null); setAbsent(true); return; }
    retainKnown(intent, record);
    if (record.id !== checked.id || record.updatedAt !== checked.updatedAt || record.status !== 'draft' || !sameTransferContents(record, intent.body)) { setChecked(record); return; }
    const submitted = await submitDraft(record, guard, confirm); guard(); complete(submitted, requestId);
  });
  const startDifferent = () => void operate(async (guard, confirm) => {
    if (!requestId || intent) return;
    const record = await lookup(requestId, guard, confirm);
    if (record) { setChecked(record); setAbsent(false); return; }
    guard(); setEarlier(archiveTransfer(actorId, requestId)); setRequestId(null); setAbsent(false); setChecked(null); setPaused(false);
  });
  const review = () => void operate(async (guard, confirm) => {
    if (!requestId) return;
    const record = await lookup(requestId, guard, confirm);
    if (!record) { setChecked(null); setAbsent(true); return; }
    guard(); complete(record, requestId, true);
  }, receiverOnly);
  useEffect(() => focusManager.subscribe(focused => {
    if (!focused || live?.id !== actorId) return;
    epoch.current++; setChecked(null); setAbsent(false); setEarlierResult(null); setFocusChecking(true);
    const { started, guard, confirm } = observe();
    const route = intent?.body ?? (fromProjectId && toProjectId ? { fromProjectId, toProjectId, transferDate, lines: lines.map(l => ({ itemId: l.itemId, qty: l.qty })) } : undefined);
    void checkScope(guard, confirm, route).then(() => { guard(); if (!accessLatch.current) setPaused(false); setError(null); }).catch(cause => {
      if (!mounted.current || started !== epoch.current) return;
      setError(cause);
      if (definitiveReadLoss(cause) || cause instanceof ApiError && cause.code === 'TRANSFER_OPERATOR_CHANGED') keepPrivate();
    }).finally(() => { if (mounted.current && started === epoch.current) setFocusChecking(false); });
  }), [authority, intent, fromProjectId, toProjectId]);
  const canSendChecked = !!checked && !!intent && checked.status === 'draft' && sameTransferContents(checked, intent.body) && !checked.lines.some(l => l.short);

  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        go(true);
      }}
    >
      {receiverOnly && <p className="text-sm text-slate-600">You can review the saved transfer from the receiving site. Your original entries stay private.</p>}
      {!visible && !receiverOnly && <p role="alert">The original account and site access must be checked before this transfer is shown. Your work is retained in this tab.</p>}
      <ErrorBanner error={error || authError || contextError} />
      {(requestId || paused) && <Card title={showChecked ? 'Saved transfer found' : requestId ? 'Transfer result unconfirmed' : 'Check transfer access'}>
        {showChecked ? <p className="mb-3 text-sm text-slate-600">
          {checked.fromProjectCode} → {checked.toProjectCode} · {checked.transferDate} · {checked.status}
        </p> : <p className="mb-3 text-sm text-slate-600">Check the saved transfer before trying again. Recovery never sends a transfer automatically.</p>}
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" disabled={busy || focusChecking || live?.id !== actorId} onClick={check}>Check saved transfer</Button>
          {visible && absent && intent && !intent.createdId && <Button disabled={busy || focusChecking} onClick={retry}>Retry same transfer</Button>}
          {visible && absent && !intent && <Button variant="secondary" disabled={busy || focusChecking} onClick={startDifferent}>Start a different transfer</Button>}
          {showChecked && <Button variant="secondary" disabled={busy || focusChecking} onClick={review}>Review saved transfer</Button>}
          {visible && canSendChecked && <Button disabled={busy || focusChecking} onClick={sendChecked}>Send saved draft for approval</Button>}
        </div>
        {visible && absent && <p className="mt-3 text-sm">No visible transfer was found. The reference is retained; a hidden or delayed request may still exist. Review transfers before starting different work.</p>}
        <BackLink to={`${STOCK_CONTROL_PATH}/transfers`}>Review transfers</BackLink>
      </Card>}
      {visible && earlier.length > 0 && <Card title="Earlier transfer references">
        <p className="mb-3 text-sm">These unresolved references remain available. Check them before repeating earlier work.</p>
        {earlier.map(key => <Button key={key} variant="secondary" disabled={busy || focusChecking} onClick={() => void operate(async (guard, confirm) => { const result = await lookup(key, guard, confirm); setEarlierResult(result); if (!result) setError(new ApiError(404, 'TRANSFER_REQUEST_NOT_FOUND', 'No visible transfer was found. The earlier reference is retained.')); })}>Check earlier transfer</Button>)}
        {earlierResult && <p className="mt-3 text-sm">Current saved status: {earlierResult.status}. <BackLink to={`${STOCK_CONTROL_PATH}/transfers/${earlierResult.id}`}>Review earlier transfer</BackLink></p>}
      </Card>}
      {showEditor && <fieldset disabled={frozen} className="space-y-5 min-w-0">
      <Card title="Route">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-end">
          <Field label="From site" error={tried ? errors.from : undefined}>
            <Select value={fromProjectId} onChange={event => { setFrom(event.target.value); setLines([{ key: Date.now(), itemId: '', qty: '' }]); }}>
              <option value="">Choose the sending site</option>
              {(sources.isError ? [] : sources.data ?? []).filter(p => p.status === undefined || p.status === 'active').map(p => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
              {fromProjectId && !sources.data?.some(p => p.id === fromProjectId) && <option value={fromProjectId}>Original sending site</option>}
            </Select>
          </Field>
          <ArrowRight className="mx-auto hidden size-5 text-slate-400 sm:mb-2.5 sm:block" aria-hidden="true" />
          <Field label="To site" error={tried ? errors.to : undefined}>
            <Select value={toProjectId} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose the receiving site</option>
              {(sites.isError ? [] : sites.data ?? [])
                .filter((p) => p.id !== fromProjectId && (p.status === undefined || p.status === 'active'))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} · {p.name}
                  </option>
                ))}
              {toProjectId && !sites.data?.some(p => p.id === toProjectId) && <option value={toProjectId}>Original receiving site</option>}
            </Select>
          </Field>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Date sent">
            <Input type="date" value={transferDate} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Vehicle no. (optional)">
            <Input value={vehicleNo} maxLength={20} className="uppercase placeholder:normal-case" placeholder="e.g. MP 04 GH 2211" onChange={(e) => setVehicle(e.target.value)} />
          </Field>
        </div>
      </Card>

      <Card title="Material" description={fromProjectId ? 'Only what is in stock at the sending site can be sent.' : 'Choose the sending site first.'}>
        {fromProjectId && !requestId && !stock.isError && stock.data && onHand.length === 0 && !lines.some(l => l.itemId) ? (
          <EmptyState compact title="No stock at this site" description="There is nothing here to send." />
        ) : (
          <div className="space-y-3">
            {lines.map((l, i) => {
              const b = bal(l.itemId);
              const e = tried ? lineError(l) : undefined;
              return (
                <div key={l.key} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-[minmax(0,1fr)_10rem_auto] sm:items-start sm:border-0 sm:p-0">
                  <Field label={`Item ${i + 1}`} compact>
                    <Select value={l.itemId} disabled={!fromProjectId} onChange={(ev) => setLine(l.key, { itemId: ev.target.value })}>
                      <option value="">Choose the material</option>
                      {l.itemId && !onHand.some(row => row.itemId === l.itemId) && <option value={l.itemId}>Original selected material · stock not confirmed</option>}
                      {onHand
                        .filter((x) => x.itemId === l.itemId || !lines.some((o) => o.itemId === x.itemId))
                        .map((x) => (
                          <option key={x.itemId} value={x.itemId}>
                            {x.itemName} · {qtyUnit(x.qty, x.uom)} at site
                          </option>
                        ))}
                    </Select>
                  </Field>
                  <Field label={`Quantity${b ? ` (${b.uom})` : ''}`} compact error={e}>
                    <Input inputMode="decimal" className="text-right tabular-nums" value={l.qty} aria-invalid={!!e} onChange={(ev) => setLine(l.key, { qty: ev.target.value })} />
                  </Field>
                  <div className="flex justify-end sm:pt-6">
                    <IconButton icon={Trash2} label={`Remove item ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} />
                  </div>
                </div>
              );
            })}
            <Button variant="secondary" size="sm" icon={Plus} disabled={!fromProjectId} onClick={() => setLines((ls) => [...ls, { key: Date.now(), itemId: '', qty: '' }])}>
              Add item
            </Button>
          </div>
        )}
      </Card>

      <Card title="Note (optional)">
        <Textarea rows={2} aria-label="Note" maxLength={500} value={note} placeholder="e.g. Surplus after slab casting" onChange={(e) => setNote(e.target.value)} />
      </Card>

      </fieldset>}
      {showEditor && <StickyBar>
        <div className="flex items-center justify-end gap-3">
          <Button variant="secondary" disabled={frozen || !ready} loading={busy} onClick={() => go(false)}>
            Save draft
          </Button>
          <Button type="submit" icon={Send} disabled={frozen || !ready} loading={busy}>
            Send for approval
          </Button>
        </div>
      </StickyBar>}
    </form>
  );
}
