import { formatINR } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { HandCoins } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Card, Checkbox, Field, Select, Textarea, toast } from '../../components/ui';
import { docKey, type HandoverClientBalance, type HandoverDetail } from './types';

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/** What the client still owes: due now plus what is not yet demanded (Pass 9, 4.3). */
export const owedOf = (b: HandoverClientBalance | null | undefined) => (b ? b.duePaise + b.notDemandedPaise : 0);

/** Review I-2: the handover matches no single live booking, so nobody can issue it yet. */
export const bookingUnclear = (h: HandoverDetail) => (h.bookingChoices?.length ?? 0) > 0;

/**
 * Pass 9, 4.3 (research QA1): the client's balance on the unit's booking, for the office. With
 * money due and the handover waiting to be issued, only the owner can issue it, by ticking "Hand
 * over with ₹x due" and writing a note; everyone else is told the owner issues it.
 */
export function ClientBalanceCard({ h }: { h: HandoverDetail }) {
  const me = useMe().data;
  const b = h.clientBalance;
  if (bookingUnclear(h) && h.status !== 'posted' && h.status !== 'cancelled') return <ChooseBooking h={h} />;
  if (!b && !h.duesAck) return null;
  const owed = owedOf(b);
  return (
    <Card title="Client balance" description={b ? `Booking ${b.bookingNo}` : undefined} actions={b ? <Link to="/bookings/$id" params={{ id: b.bookingId }} className="text-sm font-medium text-blue-700 hover:underline">Booking</Link> : undefined}>
      {b && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <dt className="text-slate-500">Agreed value</dt>
          <dd className="text-right tabular-nums">{rupees(b.agreedPaise)}</dd>
          {b.extrasAgreedPaise > 0 && (
            <>
              <dt className="text-slate-500">Agreed extras</dt>
              <dd className="text-right tabular-nums">{rupees(b.extrasAgreedPaise)}</dd>
            </>
          )}
          <dt className="text-slate-500">Demanded</dt>
          <dd className="text-right tabular-nums">{rupees(b.demandedPaise)}</dd>
          <dt className="text-slate-500">Received</dt>
          <dd className="text-right tabular-nums">{rupees(b.receivedPaise)}</dd>
          <dt className="text-slate-500">Due, demanded and not received</dt>
          <dd className="text-right font-medium tabular-nums">{rupees(b.duePaise)}</dd>
          <dt className="text-slate-500">Not yet demanded</dt>
          <dd className="text-right font-medium tabular-nums">{rupees(b.notDemandedPaise)}</dd>
          {(b.creditsWaitingPaise ?? 0) > 0 && (
            <>
              <dt className="pl-3 text-slate-500">Agreed credit taken off the last demand</dt>
              <dd className="text-right tabular-nums">{rupees(b.creditsWaitingPaise!)}</dd>
            </>
          )}
          {(b.creditedPaise ?? 0) > 0 && (
            <>
              <dt className="text-slate-500">Credit notes given</dt>
              <dd className="text-right tabular-nums">{rupees(b.creditedPaise!)}</dd>
            </>
          )}
          {(b.inApprovalPaise ?? 0) > 0 && (
            <>
              <dt className="pl-3 text-slate-500">Of which demand raised, waiting for approval</dt>
              <dd className="text-right tabular-nums">{rupees(b.inApprovalPaise!)}</dd>
            </>
          )}
        </dl>
      )}
      {b && owed === 0 && <p className="mt-3 text-sm text-emerald-700">Nothing due from the client.</p>}
      {h.duesAck && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950 ring-1 ring-amber-200">
          Handed over with {rupees(h.duesAck.paise)} due{h.duesAck.byName ? `, by ${h.duesAck.byName}` : ''}: {h.duesAck.note}
        </p>
      )}
      {b && owed > 0 && h.status === 'submitted' && me && (me.role === 'owner' ? <IssueWithDues h={h} owed={owed} /> : <p className="mt-3 text-sm font-medium text-amber-900">The owner issues a handover with money due.</p>)}
    </Card>
  );
}

function IssueWithDues({ h, owed }: { h: HandoverDetail; owed: number }) {
  const qc = useQueryClient();
  const [ticked, setTicked] = useState(false);
  const [note, setNote] = useState('');
  const issue = useMutation({
    mutationFn: () => api<HandoverDetail>(`/api/handovers/${h.id}/approve`, { method: 'POST', body: { acknowledgeDuesPaise: owed, note: note.trim() } }),
    onSuccess: async (issued) => {
      qc.setQueryData(docKey('handover', h.id), issued);
      await Promise.all([qc.invalidateQueries({ queryKey: ['quality'] }), qc.invalidateQueries({ queryKey: ['docs'] }), qc.invalidateQueries({ queryKey: ['approvals'] })]);
      toast.success('Certificate issued');
    },
  });
  return (
    <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
      <Callout tone="warning" icon={HandCoins} title={`${rupees(owed)} is still to come from the client`}>
        Once the keys are handed over the last stage is harder to collect. Issue only if you have decided to.
      </Callout>
      <ErrorBanner error={issue.error} />
      <Checkbox label={`Hand over with ${rupees(owed)} due`} checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
      <Field label="Note" required hint="Why the keys go now, and when the client will pay.">
        <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button className="w-full sm:w-auto" loading={issue.isPending} disabled={!ticked || note.trim().length < 3} onClick={() => issue.mutate()}>
        Issue with money due
      </Button>
    </div>
  );
}

/**
 * Review I-2: the handover's unit matches no single live booking. The owner or a manager chooses
 * the booking, so the client's balance can be read; the owner may instead say it is for no booking.
 * Re-review N-1: a manager is offered only the bookings of the same unit or with no unit; a booking
 * already on another handover is shown but cannot be chosen.
 */
function ChooseBooking({ h }: { h: HandoverDetail }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const choices = h.bookingChoices ?? [];
  const [bookingId, setBookingId] = useState('');
  const [none, setNone] = useState(false);
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: (body: { bookingId: string } | { noBookingReason: string }) => api<HandoverDetail>(`/api/handovers/${h.id}/booking`, { method: 'PUT', body }),
    onSuccess: (next) => {
      qc.setQueryData(docKey('handover', h.id), next);
      toast.success('Booking saved');
    },
  });
  const canChoose = me && (me.role === 'owner' || me.role === 'manager');
  const mayPick = (c: (typeof choices)[number]) => !c.linkedTo && (me?.role === 'owner' || c.managerMay !== false);
  const ownerOnly = me?.role === 'manager' && choices.some((c) => !c.linkedTo && c.managerMay === false);
  return (
    <Card title="Client balance" description="Which booking is this handover for?">
      <p className="text-sm text-slate-600">
        {h.unit} does not match one booking of this project, so the client's balance cannot be read. The certificate is issued once the booking is chosen.
      </p>
      <ErrorBanner error={save.error} />
      {canChoose && !none && (
        <div className="mt-3 space-y-3">
          <Field label="Booking">
            <Select value={bookingId} onChange={(e) => setBookingId(e.target.value)}>
              <option value="">Choose…</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id} disabled={!mayPick(c)}>
                  {c.bookingNo}
                  {c.unitNo ? `, unit ${c.unitNo}` : ''}, {c.clientName}
                  {c.linkedTo ? ` (on the handover for ${c.linkedTo})` : !mayPick(c) ? ' (the owner chooses)' : ''}
                </option>
              ))}
            </Select>
          </Field>
          {ownerOnly && <p className="text-sm text-slate-600">A booking of another unit is chosen by the owner.</p>}
          <div className="flex flex-wrap gap-2">
            <Button className="w-full sm:w-auto" disabled={!bookingId} loading={save.isPending} onClick={() => save.mutate({ bookingId })}>
              Use this booking
            </Button>
            {me.role === 'owner' && (
              <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setNone(true)}>
                Not for a booking
              </Button>
            )}
          </div>
        </div>
      )}
      {canChoose && none && (
        <div className="mt-3 space-y-3">
          <Field label="Why is this handover for no booking?" required hint="For example, the clubhouse handed to the society.">
            <Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button className="w-full sm:w-auto" disabled={reason.trim().length < 5} loading={save.isPending} onClick={() => save.mutate({ noBookingReason: reason.trim() })}>
              Save
            </Button>
            <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setNone(false)}>
              Back
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
