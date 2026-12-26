import { can, formatINR, PASS_THROUGH_HEADING } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Landmark, Plus, Undo2, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { shrinkPhoto } from '../../components/shrinkPhoto';
import { Badge, Button, Card, Dialog, Field, Input, Select, StatusBadge, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { CashBankSelect } from './CashBankSelect';
import { bookingKey, SALES_ROOT, type BookingDetail } from './types';

/** GET /api/bookings/:id/pass-through (Pass 13, 2.8). */
export interface PassThroughRead {
  charges: Array<{
    id: string;
    what: string;
    paidTo: string;
    amountPaise: number;
    authorityDocumentId: string;
    authorityTitle: string;
    paidVoucherId: string | null;
    paidVoucherNo: string | null;
    paidStatus: string | null;
    paidOn: string | null;
  }>;
  chargesPaise: number;
  receivedPaise: number;
  paidOutPaise: number;
  heldPaise: number;
  owedPaise: number;
}

interface ClientDoc {
  id: string;
  title: string;
  partyId: string | null;
}

const passKey = (bookingId: string) => [...SALES_ROOT, 'pass-through', bookingId] as const;
const live = (status: string | null) => !!status && status !== 'cancelled';

/**
 * Pass 13, 2.8 (research J2): stamp duty, registry fees and the like paid for the buyer on the
 * buyer's written authority. The buyer's money comes in as its own receipt and goes out as a
 * payment, both through Buyers' money (2190); never the price, revenue or GST.
 */
export function PaidForBuyer({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data;
  const qc = useQueryClient();
  // A booking read from a server without buyer's money (older) shows no section.
  const q = useQuery({ queryKey: passKey(b.id), queryFn: () => api<PassThroughRead>(`/api/bookings/${b.id}/pass-through`), enabled: !!b.buyersMoney });
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState<PassThroughRead['charges'][number] | null>(null);
  const canAdd = writable && !!me && can(me.role, 'bookings.manage') && b.stage !== 'cancelled';
  const canPay = writable && !!me && can(me.role, 'vouchers.create');
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: passKey(b.id) });
    await qc.invalidateQueries({ queryKey: bookingKey(b.id) });
  };
  const withdraw = useMutation({
    mutationFn: (id: string) => api(`/api/booking-pass-through/${id}/withdraw`, { method: 'POST', body: {} }),
    onSuccess: refresh,
  });
  const p = q.data;
  if (!p) return q.error ? <ErrorBanner error={q.error} /> : null;
  if (p.charges.length === 0 && !canAdd) return null;
  return (
    <Card
      flush
      aria-label="Paid for the buyer"
      title="Paid for the buyer"
      description="Stamp duty, registry and other charges we pay on the buyer's written authority. Not part of the price and no GST. CA to confirm which charges qualify."
      actions={
        canAdd ? (
          <Button size="sm" variant="secondary" icon={Plus} onClick={() => setAdding(true)}>
            Add charge
          </Button>
        ) : undefined
      }
    >
      <ErrorBanner error={withdraw.error} />
      {p.charges.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-slate-500 md:px-5">No charges paid for this buyer.</p>
      ) : (
        <>
          <p className="flex flex-wrap gap-x-4 gap-y-1 border-b border-slate-100 px-4 py-3 text-sm md:px-5">
            <span className="font-medium text-slate-900">
              {p.heldPaise >= 0 ? `Buyer's money held: ${formatINR(p.heldPaise)}` : `Paid ahead for the buyer: ${formatINR(-p.heldPaise)}`}
            </span>
            {p.owedPaise > 0 && <span className="text-amber-800">Still to collect: {formatINR(p.owedPaise)}</span>}
          </p>
          <ul className="divide-y divide-slate-100">
            {p.charges.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 md:px-5">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">
                    {c.what} <span className="font-normal text-slate-500">to {c.paidTo}</span>
                  </p>
                  <p className="text-label text-slate-500">
                    Authority: {c.authorityTitle}
                    {c.paidVoucherId && live(c.paidStatus) && (
                      <>
                        {' · '}
                        <Link to="/vouchers/$id" params={{ id: c.paidVoucherId }} className="text-blue-700 hover:underline">
                          {c.paidVoucherNo ?? 'Draft payment'}
                        </Link>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900 tabular-nums">{formatINR(c.amountPaise)}</span>
                  {c.paidVoucherId && live(c.paidStatus) ? (
                    <StatusBadge status={c.paidStatus!} size="sm" />
                  ) : (
                    <>
                      <Badge tone="amber">Not paid</Badge>
                      {canPay && (
                        <Button size="sm" variant="secondary" icon={Landmark} onClick={() => setPaying(c)}>
                          Pay
                        </Button>
                      )}
                      {canAdd && (
                        <Button size="sm" variant="ghost" icon={Undo2} loading={withdraw.isPending && withdraw.variables === c.id} onClick={() => withdraw.mutate(c.id)} aria-label={`Withdraw ${c.what}`}>
                          Withdraw
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {adding && (
        <AddChargeDialog
          b={b}
          onClose={() => setAdding(false)}
          onDone={async () => {
            setAdding(false);
            await refresh();
            toast.success('Charge added', 'Record the buyer\'s money for it with Record money, kind "For stamp duty / registry".');
          }}
        />
      )}
      {paying && (
        <PayDialog
          charge={paying}
          onClose={() => setPaying(null)}
          onDone={async () => {
            setPaying(null);
            await refresh();
            toast.success('Payment drafted', 'Attach the office receipt on the voucher, then submit it.');
          }}
        />
      )}
    </Card>
  );
}

function AddChargeDialog({ b, onClose, onDone }: { b: BookingDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const [what, setWhat] = useState('');
  const [paidTo, setPaidTo] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [existing, setExisting] = useState('');
  // A paper filed by an earlier try is reused, so a retry files nothing twice.
  const [filed, setFiled] = useState<{ file: File; id: string } | null>(null);
  const docs = useQuery({
    queryKey: ['dms-client-docs', b.client.id],
    queryFn: () => api<ClientDoc[]>(`/api/dms/documents?${new URLSearchParams({ category: 'client', partyId: b.client.id })}`),
  });
  const choices = (docs.data ?? []).filter((d) => d.partyId === b.client.id);
  const ok = what.trim().length >= 3 && paidTo.trim().length >= 3 && !!amount && amount > 0 && (!!file || !!existing);
  const save = useMutation({
    mutationFn: async () => {
      let authorityDocumentId = existing;
      if (!authorityDocumentId && file) {
        if (filed?.file === file) authorityDocumentId = filed.id;
        else {
          const form = new FormData();
          form.append('meta', JSON.stringify({ title: `Buyer's authority: ${what.trim()} for ${b.bookingNo}`, category: 'client', partyId: b.client.id, folder: 'Paid for the buyer' }));
          form.append('file', await shrinkPhoto(file));
          const doc = await api<{ id: string }>('/api/dms/documents', { method: 'POST', body: form });
          setFiled({ file, id: doc.id });
          authorityDocumentId = doc.id;
        }
      }
      return api(`/api/bookings/${b.id}/pass-through`, { method: 'POST', body: { what: what.trim(), paidTo: paidTo.trim(), amountPaise: amount, authorityDocumentId } });
    },
    onSuccess: onDone,
  });
  return (
    <Dialog
      title="Add a charge paid for the buyer"
      description={`${PASS_THROUGH_HEADING}. It needs the buyer's written authority, filed in Documents under ${b.client.name}.`}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Wallet} loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>
            Add charge
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="What" hint="e.g. Stamp duty, Registry fee, Electricity deposit">
            <Input aria-label="What" value={what} maxLength={120} onChange={(e) => setWhat(e.target.value)} />
          </Field>
          <Field label="Paid to" hint="e.g. Sub-registrar, Bhopal">
            <Input aria-label="Paid to" value={paidTo} maxLength={120} onChange={(e) => setPaidTo(e.target.value)} />
          </Field>
          <Field label="Amount">
            <MoneyInput aria-label="Amount" value={amount} onChange={setAmount} />
          </Field>
        </div>
        <Field label="Buyer's written authority" hint="A signed letter or the buyer's WhatsApp asking us to pay it. Filed in Documents under the buyer.">
          <Input aria-label="Buyer's written authority" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={!!existing} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {choices.length > 0 && (
          <Field label="Or choose a paper already in Documents">
            <Select aria-label="Or choose a paper already in Documents" value={existing} onChange={(e) => setExisting(e.target.value)}>
              <option value="">None</option>
              {choices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function PayDialog({ charge, onClose, onDone }: { charge: PassThroughRead['charges'][number]; onClose: () => void; onDone: () => Promise<void> }) {
  const [date, setDate] = useState(todayIst());
  const [account, setAccount] = useState('');
  const pay = useMutation({
    mutationFn: () => api(`/api/booking-pass-through/${charge.id}/pay`, { method: 'POST', body: { date, cashBankAccountId: account } }),
    onSuccess: onDone,
  });
  return (
    <Dialog
      title={`Pay ${charge.what}`}
      description={`${formatINR(charge.amountPaise)} to ${charge.paidTo}, from the buyer's money. A draft payment voucher goes to the accountant.`}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Landmark} loading={pay.isPending} disabled={!account || !date} onClick={() => pay.mutate()}>
            Draft payment
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={pay.error} />
        <Field label="Date">
          <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Paid from">
          <CashBankSelect value={account} onChange={setAccount} />
        </Field>
      </div>
    </Dialog>
  );
}
