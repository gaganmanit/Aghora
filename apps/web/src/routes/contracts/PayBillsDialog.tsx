import { formatINR, PAY_BILLS_OLDER_FIRST_NOTE, PAY_FIFO_NOTE } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { useRequestId } from '../../components/useRequestId';
import { Button, Callout, Checkbox, Dialog, Field, formatDate, Input, Select, toast } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts, InstrumentField } from '../vouchers/fields';
import { VOUCHER_LISTS_KEY } from '../vouchers/types';

/** GET /api/parties/:id/pay-bills: the party's open bills, oldest first. `opening` is an old bill of the opening balances. */
export interface PayBillRow {
  kind: 'ra_bill' | 'purchase_bill' | 'opening';
  id: string;
  docNo: string | null;
  date: string;
  projectId: string | null;
  projectName: string | null;
  docPaise: number;
  openPaise: number;
  payNowPaise: number;
}
interface PayBillsList {
  bills: PayBillRow[];
  payNowTotalPaise: number;
  waitingPaise: number;
}

export const payBillsKey = (partyId: string) => ['parties', partyId, 'pay-bills'] as const;

const billName = (b: PayBillRow) => b.docNo ?? (b.kind === 'opening' ? 'Old bill' : 'Bill');

/**
 * Pass 12, 4.4: one payment for a contractor's bills on several jobs. Lists his open bills oldest
 * first, all ticked, each with what can be paid on it now; makes one draft payment voucher (one
 * line per job) and opens it. Settlement stays oldest first in the books.
 */
export function PayBillsDialog({ partyId, partyName, onClose }: { partyId: string; partyName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accounts = cashBankAccounts(useAccounts().data ?? []);
  const list = useQuery({ queryKey: payBillsKey(partyId), queryFn: () => api<PayBillsList>(`/api/parties/${partyId}/pay-bills`) });
  const rows = list.data?.bills;
  const tickable = useMemo(() => (rows ?? []).filter((b) => b.kind !== 'opening' && b.payNowPaise > 0), [rows]);
  const [ticked, setTicked] = useState<Record<string, boolean> | null>(null);
  const [amounts, setAmounts] = useState<Record<string, number | null>>({});
  const [account, setAccount] = useState('');
  const [date, setDate] = useState(todayIst());
  const [instrument, setInstrument] = useState('');
  useEffect(() => {
    if (rows && ticked === null) {
      setTicked(Object.fromEntries(tickable.map((b) => [b.id, true])));
      setAmounts(Object.fromEntries(tickable.map((b) => [b.id, b.payNowPaise])));
    }
  }, [rows, tickable, ticked]);

  const chosen = tickable.filter((b) => ticked?.[b.id]);
  const bills = chosen.map((b) => ({ kind: b.kind as 'ra_bill' | 'purchase_bill', id: b.id, amountPaise: amounts[b.id] ?? 0 }));
  const total = bills.reduce((s, b) => s + (Number.isFinite(b.amountPaise) ? b.amountPaise : 0), 0);
  const over = chosen.filter((b) => (amounts[b.id] ?? 0) > b.payNowPaise || (amounts[b.id] ?? 0) <= 0);
  // An open bill older than the newest ticked one, left unticked: the books still settle it first.
  const newest = rows ? Math.max(-1, ...chosen.map((b) => rows.indexOf(b))) : -1;
  const skipsOlder = !!rows && rows.slice(0, newest).some((b) => !ticked?.[b.id] && b.openPaise > 0);
  const form = { date, cashBankAccountId: account, instrumentRef: instrument.trim() || null, bills };
  const requestId = useRequestId(form);

  const pay = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/parties/${partyId}/pay-bills`, { method: 'POST', body: { ...form, requestId } }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: payBillsKey(partyId) });
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      toast.success('Payment voucher made. Attach the receipt and submit it for approval.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: v.id } });
    },
    onError: () => void list.refetch(),
  });
  const blocked = !account || chosen.length === 0 || over.length > 0 || total <= 0;

  return (
    <Dialog
      title={`Pay ${partyName}`}
      size="lg"
      description={PAY_FIFO_NOTE}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={pay.isPending} disabled={blocked} onClick={() => pay.mutate()}>
            Make payment voucher
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={list.error} />
        {rows && rows.length === 0 && (
          <Callout tone="info">
            <p>No bill of {partyName} is open.</p>
          </Callout>
        )}
        {rows && rows.length > 0 && (
          <ul aria-label="Open bills" className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {rows.map((b) => {
              const canTick = tickable.includes(b);
              const bad = canTick && ticked?.[b.id] && over.includes(b);
              return (
                <li key={b.id} className="grid gap-2 p-3 sm:grid-cols-[1fr_11rem] sm:items-center">
                  <div className="min-w-0">
                    {canTick ? (
                      <Checkbox
                        label={`${billName(b)}, ${b.projectName ?? 'no site'}`}
                        description={`${formatDate(b.date)} · open ${formatINR(b.openPaise)}`}
                        checked={!!ticked?.[b.id]}
                        onChange={(e) => setTicked((t) => ({ ...(t ?? {}), [b.id]: e.target.checked }))}
                      />
                    ) : (
                      <div className="text-sm text-slate-600">
                        <p className="font-medium text-slate-800">{`${billName(b)}, ${b.projectName ?? 'no site'}`}</p>
                        <p className="text-label text-slate-500">{`${formatDate(b.date)} · open ${formatINR(b.openPaise)}${b.kind === 'opening' ? ' · from before the ERP' : ' · waiting payments cover it'}`}</p>
                      </div>
                    )}
                  </div>
                  {canTick && ticked?.[b.id] && (
                    <Field compact label={`Pay now on ${billName(b)}`} error={bad ? `Pay ${formatINR(b.payNowPaise)} or less.` : undefined}>
                      <MoneyInput value={amounts[b.id] ?? null} onChange={(v) => setAmounts((a) => ({ ...a, [b.id]: v }))} invalid={!!bad} />
                    </Field>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {skipsOlder && (
          <Callout tone="info">
            <p>{PAY_BILLS_OLDER_FIRST_NOTE}</p>
          </Callout>
        )}
        <p className="flex items-baseline justify-between text-sm font-medium text-slate-800">
          <span>{`${chosen.length} ${chosen.length === 1 ? 'bill' : 'bills'} ticked`}</span>
          <span className="tabular-nums">{`Total ${formatINR(total)}`}</span>
        </p>
        <Field label="Pay from">
          <Select value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">Choose cash or bank</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Date">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <InstrumentField value={instrument} onChange={(e) => setInstrument(e.target.value)} />
        <ErrorBanner error={pay.error} />
      </div>
    </Dialog>
  );
}
