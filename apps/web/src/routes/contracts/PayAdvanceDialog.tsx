import { CASH_PAYMENT_DAY_LIMIT_PAISE, ERROR_MESSAGES, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Landmark } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Dialog, Field, formatRupees, Input, Select, toast } from '../../components/ui';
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

/** Codes this dialog explains in its body, so the banner stays quiet for them. */
const EXPLAINED = ['NOTHING_LEFT_TO_PAY'] as const;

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
  const nothing = pay.error instanceof ApiError && pay.error.code === 'NOTHING_LEFT_TO_PAY' ? pay.error.message : p?.payNowPaise === 0 ? ERROR_MESSAGES.ADVANCE_NOTHING_LEFT : null;
  const tooMuch = !!p && amount !== null && amount > p.payNowPaise;
  const blocked = !p || p.payNowPaise === 0 || !account || amount === null || Number.isNaN(amount) || amount <= 0 || tooMuch;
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
        {p && (p.unlinkedPaise ?? 0) > 0 && (
          <Callout tone="warning">
            {formatRupees(p.unlinkedPaise!)} of advances to this contractor on this site are not linked to any work order. Check that this order's advance was not paid already before you pay it.
          </Callout>
        )}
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
