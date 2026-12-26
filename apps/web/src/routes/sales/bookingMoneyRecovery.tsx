import { can, RECOVERY, type ReceiptTdsSection } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, fetchMe, type SessionUser } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout } from '../../components/ui';
import { bookingKey, SALES_ROOT, type BookingDetail } from './types';

export type MoneyOperation = 'receipt' | 'adjust';
export type BookingMoneyIntent = { date: string; amountPaise: number } & (
  { kind: 'token' | 'payment' | 'pass_through'; cashBankAccountId: string; narration: string | null; tdsPaise?: number; tdsSection?: ReceiptTdsSection } | { kind: 'advance_adjustment' }
);
type Saved = { voucherId: string | null; kind?: string; status?: string };
const memory = new Map<string, string>();
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const slot = (actor: string, booking: string, operation: MoneyOperation) => `aghora.booking-money.${actor}.${booking}.${operation}`;
/** Only an opaque random reference is retained, scoped to account, booking and operation. */
export function readBookingMoneyRequest(actor: string, booking: string, operation: MoneyOperation) {
  const key = slot(actor, booking, operation);
  try { const value = sessionStorage.getItem(key); return value && uuid.test(value) ? value : memory.get(key) ?? null; }
  catch { return memory.get(key) ?? null; }
}
const allowed = (b: BookingDetail, op: MoneyOperation) => b.stage !== 'cancelled' && (op === 'receipt' || b.money.advanceHeldPaise > 0 && b.money.outstandingPaise > 0);
const definitiveAccess = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);

export function useBookingMoneyRequest(b: BookingDetail, operation: MoneyOperation, writable: boolean, onCreated: () => Promise<void>) {
  const qc = useQueryClient(), identity = useMe();
  const [opening] = useState(() => ({ actor: identity.data!.id, booking: b.id, operation }));
  const eligible = (actor: SessionUser | undefined) => !!actor && actor.id === opening.actor && actor.active && can(actor.role, 'vouchers.create');
  const valid = eligible(identity.data) && !definitiveAccess(identity.error) && b.id === opening.booking;
  const context = useRef({ valid, epoch: 0 });
  if (context.current.valid !== valid) { if (!valid) context.current.epoch++; context.current.valid = valid; }
  const [needsCheck, setNeedsCheck] = useState(false);
  const [restored] = useState(() => readBookingMoneyRequest(opening.actor, opening.booking, operation));
  const [key, setKey] = useState(restored);
  const [original, setOriginal] = useState<BookingMoneyIntent | null>(null);
  const [found, setFound] = useState<Saved | null>(null);
  const [storageFailed, setStorageFailed] = useState(false);
  const mounted = useRef(true), busy = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const problem = () => new ApiError(409, 'BOOKING_MONEY_OPERATOR_CHANGED', RECOVERY.otherLogin('booking payment'));
  const hold = () => { context.current.epoch++; if (mounted.current) { setNeedsCheck(true); setFound(null); } };
  const same = (epoch: number) => mounted.current && epoch === context.current.epoch && eligible(qc.getQueryData<SessionUser>(['me'])) && b.id === opening.booking;
  const confirm = async () => {
    const before = qc.getQueryData<SessionUser>(['me']);
    let fresh: SessionUser;
    try { fresh = await fetchMe(); } catch (error) { if (definitiveAccess(error)) hold(); throw error; }
    if (!mounted.current || qc.getQueryData(['me']) !== before) throw problem();
    qc.setQueryData(['me'], fresh);
    if (!eligible(fresh)) { hold(); throw problem(); }
  };
  const forget = (request: string) => {
    const name = slot(opening.actor, opening.booking, operation);
    if (memory.get(name) === request) memory.delete(name);
    try { if (sessionStorage.getItem(name) === request) sessionStorage.removeItem(name); } catch { /* Keep any newer reference. */ }
  };
  const refresh = () => { for (const queryKey of [SALES_ROOT, ['docs', 'voucher'], ['vouchers'], ['analytics']]) void qc.invalidateQueries({ queryKey, refetchType: 'none' }); };
  const accept = (saved: Saved, request: string, epoch: number) => {
    if (!same(epoch)) return;
    setFound(saved); forget(request); refresh();
    void qc.invalidateQueries({ queryKey: ['doc', 'voucher', saved.voucherId], refetchType: 'none' });
  };
  const check = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async (request: string | null) => {
      const epoch = context.current.epoch;
      await confirm();
      const saved = request ? await api<Saved>(`/api/bookings/${opening.booking}/money-requests/${request}?expectedOperatorId=${opening.actor}`) : { voucherId: null };
      if (saved.voucherId !== null && typeof saved.voucherId !== 'string') throw new ApiError(0, 'BOOKING_MONEY_UNCONFIRMED', RECOVERY.notChecked('booking payment'));
      if (saved.voucherId && (!uuid.test(saved.voucherId) || (operation === 'adjust' ? saved.kind !== 'advance_adjustment' : !['token', 'payment', 'pass_through'].includes(saved.kind ?? '')))) {
        throw new ApiError(409, 'BOOKING_MONEY_MISMATCH', RECOVERY.unexpectedReply('booking payment'));
      }
      const current = !saved.voucherId ? await api<BookingDetail>(`/api/bookings/${opening.booking}`) : null;
      if (current && current.id !== opening.booking) throw new ApiError(409, 'BOOKING_MONEY_MISMATCH', RECOVERY.unexpectedReply('booking'));
      await confirm();
      if (!same(epoch)) throw problem();
      if (current) qc.setQueryData(bookingKey(opening.booking), current);
      return { ...saved, epoch, allowed: current ? allowed(current, operation) : false };
    },
    onSuccess: (saved, request) => { if (same(saved.epoch)) { setNeedsCheck(false); if (request && saved.voucherId) accept(saved, request, saved.epoch); } },
    onError: error => { if (definitiveAccess(error) || error instanceof ApiError && error.code === 'BOOKING_MONEY_OPERATOR_CHANGED') hold(); },
  });
  useEffect(() => { if (restored) check.mutate(restored); }, []);
  useEffect(() => { if (!valid) { setNeedsCheck(true); setFound(null); check.reset(); } }, [valid, check.reset]);
  const save = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: async ({ body, request, epoch }: { body: BookingMoneyIntent; request: string; epoch: number; recovery: boolean }) => {
      await confirm(); if (!same(epoch)) throw problem();
      const { kind, ...adjustment } = body;
      const payload = operation === 'adjust' ? adjustment : body;
      const result = await api<{ voucherId: string; replayed?: boolean }>(`/api/bookings/${opening.booking}/${operation === 'receipt' ? 'receipts' : 'adjust-advance'}`, { method: 'POST', body: { ...payload, requestId: request, expectedOperatorId: opening.actor } });
      await confirm(); if (!same(epoch)) throw problem();
      if (!result.voucherId || !uuid.test(result.voucherId)) throw new ApiError(0, 'BOOKING_MONEY_UNCONFIRMED', RECOVERY.notChecked('voucher'));
      return result;
    },
    onSuccess: async (saved, attempt) => {
      if (!same(attempt.epoch)) return;
      if (attempt.recovery || saved.replayed) accept(saved, attempt.request, attempt.epoch);
      else { forget(attempt.request); refresh(); await onCreated(); }
    },
    onError: (error, attempt) => {
      if (definitiveAccess(error) || error instanceof ApiError && error.code === 'BOOKING_MONEY_OPERATOR_CHANGED') { hold(); return; }
      if (!same(attempt.epoch)) return;
      if (error instanceof ApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status) && !['BOOKING_MONEY_REQUEST_CHANGED', 'BOOKING_CANCELLED'].includes(error.code)) {
        forget(attempt.request); setKey(null); setOriginal(null); check.reset();
      } else check.mutate(attempt.request);
    },
    onSettled: () => { busy.current = false; },
  });
  const privateDraft = !valid || needsCheck;
  const absent = check.isSuccess && !check.data.voucherId && check.data.epoch === context.current.epoch;
  const waiting = check.isPending || save.isPending;
  const canSend = !privateDraft && !found && !waiting && writable && allowed(b, operation) && (!key || absent && check.data.allowed);
  return {
    operation, key, original, found, privateDraft, waiting, saving: save.isPending, retrying: save.isPending && !!save.variables?.recovery, storageFailed, absent,
    showFields: !privateDraft && !found && (!key || !!original || absent), frozen: !!original || waiting || !writable || !allowed(b, operation),
    canSend, blocked: !writable || !allowed(b, operation) || absent && !check.data.allowed,
    error: found ? null : save.error instanceof ApiError && save.error.status >= 400 && save.error.status < 500 ? save.error : check.error ?? (check.isSuccess ? null : save.error),
    check: () => { if (!waiting) check.mutate(key); },
    submit: (body: BookingMoneyIntent) => {
      if (busy.current || !canSend) return;
      busy.current = true;
      const request = key ?? crypto.randomUUID();
      setKey(request); setOriginal(original ?? body);
      const name = slot(opening.actor, opening.booking, operation);
      try { sessionStorage.setItem(name, request); memory.delete(name); }
      catch { memory.set(name, request); setStorageFailed(true); }
      save.mutate({ body: original ?? body, request, epoch: context.current.epoch, recovery: !!key });
    },
  };
}
export type BookingMoneyFlow = ReturnType<typeof useBookingMoneyRequest>;
export function BookingMoneyCheck({ flow }: { flow: BookingMoneyFlow }) {
  return !flow.found && (flow.privateDraft || flow.blocked || flow.key && !flow.absent) ? <Button variant="secondary" loading={flow.waiting} onClick={flow.check}>{flow.key ? 'Check saved request' : 'Check booking'}</Button> : null;
}
export function BookingMoneyFeedback({ flow }: { flow: BookingMoneyFlow }) {
  const notice = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!flow.waiting && (flow.key || flow.privateDraft || flow.blocked)) {
      notice.current?.focus({ preventScroll: true }); notice.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [flow.waiting, flow.key, flow.privateDraft, flow.blocked, flow.found?.voucherId, flow.error]);
  return <section ref={notice} tabIndex={-1} aria-label="Booking payment recovery" className="scroll-mt-20 space-y-3 outline-none [overflow-wrap:anywhere]">
    {!flow.waiting && <ErrorBanner error={flow.error} shownBelow={flow.privateDraft ? ['BOOKING_MONEY_OPERATOR_CHANGED'] : undefined} />}
    {flow.privateDraft ? <Callout tone="warning" title="You signed in as someone else"><p>{RECOVERY.keptHere}</p><p className="recovery">{RECOVERY.otherLogin('booking payment')}</p></Callout>
      : flow.found?.voucherId ? <Callout tone="success" title="Saved request found" action={<Link to="/vouchers/$id" params={{ id: flow.found.voucherId }} className="font-semibold underline">Open voucher</Link>}>Review the voucher and its current status before continuing.</Callout>
        : flow.waiting ? <Callout role="status">{flow.saving ? 'Saving the request…' : 'Checking the saved request…'}</Callout>
          : flow.blocked && !flow.key ? <Callout tone="info" title="Check booking details">Your entries are kept. Check the booking before creating a voucher.</Callout>
          : flow.key ? <Callout title={flow.absent ? 'No voucher found for this request' : 'Request result unconfirmed'} tone="warning">{flow.blocked ? 'This booking already has a payment waiting to be checked. Check that payment first, or open the booking.' : flow.absent ? 'Retrying may create a draft voucher if the earlier request did not reach the server. Review the booking receipts before continuing.' : 'Check this request before creating another voucher. Closing keeps its recovery reference.'}</Callout> : null}
    {flow.storageFailed && <Callout tone="warning">Keep this page open until confirmed. This browser could not store the recovery reference for a reload.</Callout>}
  </section>;
}
