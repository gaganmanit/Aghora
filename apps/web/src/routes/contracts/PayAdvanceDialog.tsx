import { CASH_PAYMENT_DAY_LIMIT_PAISE, ERROR_MESSAGES, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Dialog, Field, formatDate, formatRupees, Input, Select, toast } from '../../components/ui';
import { useAccounts, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import type { Account } from '../masters/types';
import { CashWarnings } from '../vouchers/CashWarning';
import { cashBankAccounts, InstrumentField } from '../vouchers/fields';
import { VOUCHER_LISTS_KEY } from '../vouchers/types';
import { woKey, type WoDetail } from './types';

/** GET /api/work-orders/:id/advance-payable (Pass 9, 3.4). */
export interface AdvancePayable {
  agreedPaise: number;
  paidPaise: number;
  waitingPaise: number;
  payNowPaise: number;
  /** Review I-1: the contractor's advances on the site that no order's Pay advance made. */
  unlinkedPaise?: number;
}

export const ADVANCE_TDS_NOTE = 'TDS on advances: CA to confirm. TDS is deducted on the running bills.';

/** GET /api/work-orders/:id/unlinked-advances: an advance paid the old way that can be linked (re-review). */
export interface UnlinkedAdvancePayment {
  voucherId: string;
  docNo: string;
  date: string;
  narration: string;
  amountPaise: number;
}

/** Codes this dialog explains in its body, so the banner stays quiet for them. */
const EXPLAINED = ['NOTHING_LEFT_TO_PAY', 'ADVANCE_UNLINKED'] as const;

/**
 * A cash ledger for the cash limit (Pass 9, 1.2): a cash or bank account that is not under
 * 1120 Bank Accounts, as the API's `cashAccountIds` decides.
 */
export function isCashLedger(accounts: readonly Account[], id: string): boolean {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const account = byId.get(id);
  if (!account?.isCashBank) return false;
  for (let at: Account | undefined = account, depth = 0; at && depth < 20; at = at.parentId ? byId.get(at.parentId) : undefined, depth++) {
    if (at.systemKey === '1120' || at.code.startsWith('112')) return false;
  }
  return true;
}

/** "Pay advance" on an issued order with an agreed advance: owner and accountant (vouchers.create). */
export function PayAdvanceButton({ wo }: { wo: WoDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={Landmark} onClick={() => setOpen(true)}>
        Pay advance
      </Button>
      {open && <PayAdvanceDialog wo={wo} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * Drafts one payment voucher for what is left of the agreed advance (default) or less: Dr 1140
 * for the contractor and the site, Cr the cash or bank account. The voucher then goes for approval
 * like any payment. Paid in cash above ₹10,000, Group 1's cash-limit warning shows here and on the voucher.
 */
export function PayAdvanceDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const all = useAccounts().data ?? [];
  const accounts = cashBankAccounts(all);
  const limit = useSettings().data?.get('cash.payment_day_limit_paise');
  const limitPaise = typeof limit === 'number' ? limit : CASH_PAYMENT_DAY_LIMIT_PAISE;
  const key = [...woKey(wo.id), 'advance-payable'] as const;
  const payable = useQuery({ queryKey: key, queryFn: () => api<AdvancePayable>(`/api/work-orders/${wo.id}/advance-payable`) });
  const p = payable.data;
  const [account, setAccount] = useState('');
  const [date, setDate] = useState(todayIst());
  const [amount, setAmount] = useState<number | null>(null);
  const [instrument, setInstrument] = useState('');
  useEffect(() => {
    if (p && amount === null) setAmount(p.payNowPaise);
  }, [p, amount]);
  const pay = useMutation({
    mutationFn: () =>
      api<{ id: string }>(`/api/work-orders/${wo.id}/pay-advance`, {
        method: 'POST',
        body: { date, cashBankAccountId: account, amountPaise: amount ?? undefined, instrumentRef: instrument.trim() || null },
      }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey: woKey(wo.id) });
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      toast.success('Payment voucher made. Attach the receipt and submit it for approval.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: v.id } });
    },
    onError: () => void payable.refetch(),
  });
  const unlinked = p?.unlinkedPaise ?? 0;
  const nothing = unlinked > 0 ? null : pay.error instanceof ApiError && pay.error.code === 'NOTHING_LEFT_TO_PAY' ? pay.error.message : p?.payNowPaise === 0 ? ERROR_MESSAGES.ADVANCE_NOTHING_LEFT : null;
  const tooMuch = !!p && amount !== null && amount > p.payNowPaise;
  const blocked = !p || unlinked > 0 || p.payNowPaise === 0 || !account || amount === null || Number.isNaN(amount) || amount <= 0 || tooMuch;
  const overCash = !!account && amount !== null && amount > limitPaise && isCashLedger(all, account);
  return (
    <Dialog
      title="Pay the agreed advance"
      size="md"
      description={ADVANCE_TDS_NOTE}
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
        <ErrorBanner error={payable.error} />
        {p && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Agreed advance</dt>
            <dd className="text-right tabular-nums">{formatINR(p.agreedPaise)}</dd>
            <dt className="text-slate-500">Paid</dt>
            <dd className="text-right tabular-nums">{p.paidPaise > 0 ? formatINR(p.paidPaise) : '—'}</dd>
            <dt className="text-slate-500">Waiting for approval</dt>
            <dd className="text-right tabular-nums">{p.waitingPaise > 0 ? formatINR(p.waitingPaise) : '—'}</dd>
            <dt className="font-medium text-slate-700">Can be paid now</dt>
            <dd className="text-right font-medium tabular-nums">{formatINR(p.payNowPaise)}</dd>
          </dl>
        )}
        {unlinked > 0 && <UnlinkedAdvances wo={wo} unlinkedPaise={unlinked} onLinked={() => setAmount(null)} />}
        {nothing && (
          <Callout tone={pay.error ? 'warning' : 'info'}>
            <p className="recovery">{nothing}</p>
          </Callout>
        )}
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
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount" error={tooMuch ? `Pay ${formatRupees(p!.payNowPaise)} or less.` : undefined}>
            <MoneyInput value={amount} onChange={setAmount} invalid={tooMuch} />
          </Field>
        </div>
        <InstrumentField value={instrument} onChange={(e) => setInstrument(e.target.value)} />
        {overCash && (
          <CashWarnings warnings={[{ kind: 'payment', partyId: wo.contractorId, partyName: wo.contractorName, date, totalPaise: amount!, limitPaise }]} />
        )}
        <ErrorBanner error={pay.error} shownBelow={EXPLAINED} />
      </div>
    </Dialog>
  );
}

/**
 * Re-review (the owner's ruling on advances paid the old way): while the contractor has advances on
 * the site paid without naming a work order, Pay advance refuses. The payments that can be linked
 * are listed here, each with "Link to this order" (owner and accountant; audited; within the
 * order's agreed advance). An amount that is only in journal entries cannot be linked here.
 */
function UnlinkedAdvances({ wo, unlinkedPaise, onLinked }: { wo: WoDetail; unlinkedPaise: number; onLinked: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: [...woKey(wo.id), 'unlinked-advances'], queryFn: () => api<UnlinkedAdvancePayment[]>(`/api/work-orders/${wo.id}/unlinked-advances`) });
  const link = useMutation({
    mutationFn: (voucherId: string) => api(`/api/vouchers/${voucherId}/link-work-order`, { method: 'POST', body: { workOrderId: wo.id } }),
    onSuccess: async () => {
      onLinked();
      await qc.invalidateQueries({ queryKey: woKey(wo.id) });
      toast.success(`Payment linked to ${wo.docNo ?? 'this work order'}`);
    },
  });
  const payments = list.data ?? [];
  return (
    <Callout tone="warning" title="An advance was paid without naming a work order">
      <p className="recovery">{ERROR_MESSAGES.ADVANCE_UNLINKED(formatRupees(unlinkedPaise))}</p>
      <ErrorBanner error={list.error ?? link.error} />
      {payments.length > 0 && (
        <ul className="mt-2 divide-y divide-amber-200">
          {payments.map((v) => (
            <li key={v.voucherId} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 text-sm">
                <span className="font-medium tabular-nums">{v.docNo}</span> · {formatDate(v.date)} · <span className="tabular-nums">{formatRupees(v.amountPaise)}</span>
                <span className="block truncate text-slate-600">{v.narration}</span>
              </span>
              <Button size="sm" variant="secondary" loading={link.isPending && link.variables === v.voucherId} disabled={link.isPending} onClick={() => link.mutate(v.voucherId)}>
                Link to this order
              </Button>
            </li>
          ))}
        </ul>
      )}
      {list.isSuccess && payments.length === 0 && (
        <p className="mt-2 text-sm">No payment voucher here can be linked: the amount is in journal entries. Correct those entries in the accounts first.</p>
      )}
    </Callout>
  );
}
