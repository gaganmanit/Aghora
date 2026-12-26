import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Banknote, CheckCheck, Landmark, Plus, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { useRequestId } from '../../components/useRequestId';
import { Badge, Button, Card, Dialog, Drawer, EmptyState, Field, formatDate, Input, LoadingState, PageHeader, Select, toast, type BadgeTone } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from './CashBankSelect';
import { BOOKINGS_KEY, type BookingRow } from './types';

/** Pass 13, 2.5: a row of GET /api/cheques. */
export interface Cheque {
  id: string;
  bookingId: string | null;
  bookingNo: string | null;
  partyId: string;
  clientName: string;
  kind: 'cheque' | 'dd';
  number: string;
  drawnOn: string;
  chequeDate: string;
  amountPaise: number;
  status: 'in_hand' | 'deposited' | 'cleared' | 'returned';
  voucherId: string | null;
  voucherNo: string | null;
  voucherStatus: string | null;
  depositedOn: string | null;
  returnedOn: string | null;
  returnReason: string | null;
  reversalEntryId: string | null;
  bankLineMatched: boolean;
  due: boolean;
  createdByName: string;
  createdAt: string;
}

export const CHEQUES_KEY = ['sales', 'cheques'] as const;
const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const STATUS: Record<Cheque['status'], { label: string; tone: BadgeTone }> = {
  in_hand: { label: 'In hand', tone: 'amber' },
  deposited: { label: 'Deposited', tone: 'blue' },
  cleared: { label: 'Cleared', tone: 'green' },
  returned: { label: 'Returned', tone: 'red' },
};
const VOUCHER_STATUS: Record<string, string> = { draft: 'draft', submitted: 'waiting for checking', verified: 'waiting for approval', posted: 'approved', cancelled: 'discarded' };
const what = (c: Pick<Cheque, 'kind' | 'number' | 'drawnOn'>) => `${c.kind === 'dd' ? 'Demand draft' : 'Cheque'} ${c.number} · ${c.drawnOn}`;

/**
 * Pass 13, 2.5 (research B3): the client cheques the office holds and where each one is. A cheque
 * in hand is not money received; Deposit makes its receipt (a draft voucher, approved as any
 * receipt). A returned cheque's receipt is reversed by the owner, dated the day it came back.
 */
export function ChequesPage() {
  const me = useMe().data;
  const list = useQuery({ queryKey: CHEQUES_KEY, queryFn: () => api<Cheque[]>('/api/cheques') });
  const [adding, setAdding] = useState(false);
  const rows = list.data ?? [];
  const inHand = rows.filter((c) => c.status === 'in_hand');
  return (
    <div>
      <PageHeader
        title="Cheques"
        description={
          inHand.length
            ? `${inHand.length} in hand for ${rupees(inHand.reduce((s, c) => s + c.amountPaise, 0))}, ${inHand.filter((c) => c.due).length} due to deposit. Money is received only once a cheque is deposited.`
            : 'Client cheques and demand drafts, from in hand to cleared. Money is received only once a cheque is deposited.'
        }
        actions={
          <Button icon={Plus} onClick={() => setAdding(true)}>
            Cheque received
          </Button>
        }
      />
      <div className="space-y-4">
        <ErrorBanner error={list.error} />
        {list.isPending ? (
          <LoadingState />
        ) : rows.length === 0 ? (
          <EmptyState bordered icon={Banknote} title="No cheques yet" description="Enter a client's cheque when it reaches the office. It is deposited from here." />
        ) : (
          <Card flush>
            <ul aria-label="Cheques" className="divide-y divide-slate-100">
              {rows.map((c) => (
                <ChequeItem key={c.id} c={c} role={me?.role} />
              ))}
            </ul>
          </Card>
        )}
      </div>
      {adding && <ChequeReceivedSheet onClose={() => setAdding(false)} />}
    </div>
  );
}

function ChequeItem({ c, role }: { c: Cheque; role: string | undefined }) {
  const [acting, setActing] = useState<'deposit' | 'return' | null>(null);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: CHEQUES_KEY });
  const cleared = useMutation({ mutationFn: () => api(`/api/cheques/${c.id}/cleared`, { method: 'POST', body: {} }), onSuccess: async () => { await refresh(); toast.success('Marked cleared'); } });
  const reverse = useMutation({
    mutationFn: () => api(`/api/cheques/${c.id}/reverse`, { method: 'POST', body: {} }),
    onSuccess: async () => {
      await refresh();
      toast.success('Receipt reversed', `Dated ${formatDate(c.returnedOn!)}, the day the cheque came back.`);
    },
  });
  const ownerOrAccountant = role === 'owner' || role === 'accountant';
  const canDeposit = !!role && can(role as never, 'vouchers.create');
  const posted = c.voucherStatus === 'posted';
  const s = STATUS[c.status];
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-sm font-medium text-slate-900">
          {c.clientName}
          {c.bookingNo && <span className="font-normal text-slate-500"> · {c.bookingNo}</span>}
        </p>
        <p className="text-label text-slate-600">
          {what(c)} · dated {formatDate(c.chequeDate)}
        </p>
        {c.status === 'in_hand' && <p className={c.due ? 'text-label font-medium text-amber-800' : 'text-label text-slate-500'}>{c.due ? 'Due to deposit' : `Not before ${formatDate(c.chequeDate)}`}</p>}
        {c.voucherId && c.status !== 'in_hand' && (
          <p className="text-label text-slate-600">
            {c.depositedOn && <>Deposited {formatDate(c.depositedOn)} · </>}
            <Link to={`/vouchers/${c.voucherId}` as never} className="text-blue-700 hover:underline">
              Receipt {c.voucherNo ?? '(draft)'}
            </Link>{' '}
            {VOUCHER_STATUS[c.voucherStatus ?? ''] ?? ''}
            {c.bankLineMatched ? ' · bank line matched' : ''}
          </p>
        )}
        {c.status === 'returned' && (
          <p className="text-label text-red-800">
            Cheque returned on {formatDate(c.returnedOn!)}: {c.returnReason}. {c.reversalEntryId ? 'Receipt reversed.' : 'The owner reverses its receipt.'}
          </p>
        )}
      </div>
      <div className="flex flex-col items-end gap-1">
        <span className="text-sm font-semibold text-slate-900 tabular-nums">{rupees(c.amountPaise)}</span>
        <Badge tone={s.tone} dot size="sm">
          {s.label}
        </Badge>
      </div>
      <div className="flex w-full flex-wrap gap-2">
        <ErrorBanner error={cleared.error ?? reverse.error} />
        {c.status === 'in_hand' && canDeposit && (
          <Button size="sm" variant={c.due ? 'primary' : 'secondary'} icon={Landmark} onClick={() => setActing('deposit')}>
            Deposit
          </Button>
        )}
        {c.status === 'deposited' && c.voucherStatus === 'cancelled' && canDeposit && (
          <Button size="sm" variant="secondary" icon={Landmark} onClick={() => setActing('deposit')}>
            Deposit again
          </Button>
        )}
        {c.status === 'deposited' && posted && ownerOrAccountant && (
          <Button size="sm" variant="secondary" icon={CheckCheck} loading={cleared.isPending} onClick={() => cleared.mutate()}>
            Mark cleared
          </Button>
        )}
        {(c.status === 'deposited' || c.status === 'cleared') && posted && ownerOrAccountant && (
          <Button size="sm" variant="ghost" icon={Undo2} onClick={() => setActing('return')}>
            Cheque returned
          </Button>
        )}
        {c.status === 'returned' && !c.reversalEntryId && role === 'owner' && (
          <Button size="sm" variant="danger" icon={Undo2} loading={reverse.isPending} onClick={() => reverse.mutate()}>
            Reverse receipt
          </Button>
        )}
      </div>
      {acting === 'deposit' && <DepositDialog c={c} onClose={() => setActing(null)} />}
      {acting === 'return' && <ReturnDialog c={c} onClose={() => setActing(null)} />}
    </li>
  );
}

function DepositDialog({ c, onClose }: { c: Cheque; onClose: () => void }) {
  const qc = useQueryClient();
  const today = todayIst();
  const [date, setDate] = useState(c.chequeDate > today ? c.chequeDate : today);
  const [account, setAccount] = useState('');
  const [kind, setKind] = useState<'payment' | 'token'>('payment');
  const body = { depositedOn: date, cashBankAccountId: account, kind };
  const requestId = useRequestId(body);
  const go = useMutation({
    mutationFn: () => api<{ voucherId: string }>(`/api/cheques/${c.id}/deposit`, { method: 'POST', body: { ...body, requestId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: CHEQUES_KEY });
      toast.success('Receipt made', 'Attach the deposit slip to the receipt voucher and send it for approval.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Deposit"
      icon={Landmark}
      description={`${what(c)}, ${rupees(c.amountPaise)}. Makes the receipt, dated the day it was paid in.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={go.isPending} disabled={!account || !date} onClick={() => go.mutate()}>
            Make receipt
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={go.error} />
        <Field label="Paid in on">
          <Input aria-label="Paid in on" type="date" min={c.chequeDate} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Into the bank">
          <CashBankSelect value={account} onChange={setAccount} />
        </Field>
        <Field label="Received as">
          <Select aria-label="Received as" value={kind} onChange={(e) => setKind(e.target.value as 'payment' | 'token')}>
            <option value="payment">Stage payment</option>
            <option value="token">Token or booking amount</option>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

function ReturnDialog({ c, onClose }: { c: Cheque; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const today = todayIst();
  const [date, setDate] = useState(today);
  const [reason, setReason] = useState('');
  const go = useMutation({
    mutationFn: () => api<Cheque>(`/api/cheques/${c.id}/return`, { method: 'POST', body: { returnedOn: date, reason: reason.trim() } }),
    onSuccess: async (after) => {
      await qc.invalidateQueries({ queryKey: CHEQUES_KEY });
      toast.success('Return recorded', after.reversalEntryId ? 'Its receipt is reversed, dated the day it came back.' : 'The owner is asked to reverse its receipt.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Cheque returned"
      icon={Undo2}
      description={`${what(c)}, ${rupees(c.amountPaise)}. ${me?.role === 'owner' ? 'Its receipt is reversed at once,' : 'The owner then reverses its receipt,'} dated the day it came back. Enter any bank charge as a bank charge voucher.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={go.isPending} disabled={!reason.trim() || !date} onClick={() => go.mutate()}>
            Record return
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={go.error} />
        <Field label="Came back on">
          <Input aria-label="Came back on" type="date" min={c.depositedOn ?? c.chequeDate} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Bank's reason">
          <Input aria-label="Bank's reason" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function ChequeReceivedSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const bookings = useQuery({ queryKey: BOOKINGS_KEY, queryFn: () => api<BookingRow[]>('/api/bookings') });
  const live = (bookings.data ?? []).filter((b) => b.stage !== 'cancelled');
  const [bookingId, setBookingId] = useState('');
  const [kind, setKind] = useState<'cheque' | 'dd'>('cheque');
  const [number, setNumber] = useState('');
  const [drawnOn, setDrawnOn] = useState('');
  const [chequeDate, setChequeDate] = useState(todayIst());
  const [amount, setAmount] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const body = { bookingId, kind, number: number.trim(), drawnOn: drawnOn.trim(), chequeDate, amountPaise: amount };
  const requestId = useRequestId(body);
  const numberError = tried && !/^[0-9]{6,10}$/.test(body.number) ? 'Enter the 6-digit cheque number' : undefined;
  const ok = !!bookingId && /^[0-9]{6,10}$/.test(body.number) && !!body.drawnOn && !!chequeDate && !!amount && amount > 0;
  const save = useMutation({
    mutationFn: () => api<Cheque>('/api/cheques', { method: 'POST', body: { ...body, requestId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: CHEQUES_KEY });
      toast.success('Cheque in hand', 'Nothing is received until it is deposited.');
      onClose();
    },
  });
  return (
    <Drawer
      title="Cheque received"
      description="A cheque in hand is not money received. Deposit it on or after its date."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (ok) save.mutate();
            }}
          >
            Save cheque
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error ?? bookings.error} />
        <Field label="Booking" error={tried && !bookingId ? 'Choose the booking' : undefined}>
          <Select aria-label="Booking" value={bookingId} onChange={(e) => setBookingId(e.target.value)}>
            <option value="">Choose the booking</option>
            {live.map((b) => (
              <option key={b.id} value={b.id}>
                {b.bookingNo} · {b.clientName}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Kind">
            <Select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as 'cheque' | 'dd')}>
              <option value="cheque">Cheque</option>
              <option value="dd">Demand draft</option>
            </Select>
          </Field>
          <Field label="Number" error={numberError}>
            <Input aria-label="Number" inputMode="numeric" maxLength={10} value={number} onChange={(e) => setNumber(e.target.value)} />
          </Field>
          <Field label="Client's bank" error={tried && !body.drawnOn ? "Enter the client's bank" : undefined}>
            <Input aria-label="Client's bank" maxLength={80} value={drawnOn} onChange={(e) => setDrawnOn(e.target.value)} />
          </Field>
          <Field label="Date on the cheque">
            <Input aria-label="Date on the cheque" type="date" value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} />
          </Field>
          <Field label="Amount" error={tried && !(amount && amount > 0) ? 'Enter the amount' : undefined}>
            <MoneyInput aria-label="Amount" value={amount} onChange={setAmount} />
          </Field>
        </div>
      </div>
    </Drawer>
  );
}
