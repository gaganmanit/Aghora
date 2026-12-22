import { formatINR, PAY_FIFO_NOTE, payStatusLabel, type Payable, type PayStatus } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Badge, Button, Callout, Dialog, Field, formatRupees, Input, Select, toast, type BadgeTone } from '../../components/ui';
import { useAccounts } from '../../masterData';
import { todayIst } from '../../workflow';
import { cashBankAccounts, InstrumentField } from '../vouchers/fields';
import { VOUCHER_LISTS_KEY } from '../vouchers/types';

/**
 * Pass 8, 1.2: paying a supplier's or contractor's bill from its page. Exported for Group 3,
 * which uses the same badge and dialog on RA bills: pass that bill's `/payable` and `/pay` paths.
 */
const TONE: Record<PayStatus, BadgeTone> = {
  unpaid: 'amber',
  part_paid: 'amber',
  paid: 'green',
};

/** "Unpaid", "Part paid (₹34,000 left)" or "Paid". */
export function PayStatusBadge({ status, openPaise, size }: { status: PayStatus; openPaise: number; size?: 'sm' | 'md' }) {
  return (
    <Badge tone={TONE[status]} size={size}>
      {payStatusLabel(status, formatRupees(openPaise))}
    </Badge>
  );
}

/** The bill's payable figures (GET `{path}`), cached under `queryKey`. */
export function usePayable(path: string, queryKey: readonly unknown[], enabled = true) {
  return useQuery({
    queryKey: [...queryKey, 'payable'],
    queryFn: () => api<Payable>(path),
    enabled,
  });
}

/** Codes this dialog explains in its body, so the banner stays quiet for them. */
const EXPLAINED = ['NOTHING_LEFT_TO_PAY'] as const;

/**
 * Drafts one payment voucher for what can be paid on the bill now (default) or a smaller
 * amount, with the cash or bank account and the cheque or UTR number; then opens the voucher,
 * which goes for approval like any payment.
 */
export function PayBillDialog({
  title,
  payablePath,
  payPath,
  queryKey,
  onClose,
}: {
  title: string;
  payablePath: string;
  payPath: string;
  queryKey: readonly unknown[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accounts = cashBankAccounts(useAccounts().data ?? []);
  const payable = usePayable(payablePath, queryKey);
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
      api<{ id: string }>(payPath, {
        method: 'POST',
        body: {
          date,
          cashBankAccountId: account,
          amountPaise: amount ?? undefined,
          instrumentRef: instrument.trim() || null,
        },
      }),
    onSuccess: async (v) => {
      await qc.invalidateQueries({ queryKey });
      await qc.invalidateQueries({ queryKey: VOUCHER_LISTS_KEY });
      toast.success('Payment voucher made. Attach the receipt and submit it for approval.');
      onClose();
      void navigate({ to: '/vouchers/$id', params: { id: v.id } });
    },
    onError: () => void payable.refetch(),
  });
  const nothing = pay.error instanceof ApiError && pay.error.code === 'NOTHING_LEFT_TO_PAY' ? pay.error.message : null;
  const tooMuch = !!p && amount !== null && amount > p.payNowPaise;
  const blocked = !p || p.payNowPaise === 0 || !account || amount === null || Number.isNaN(amount) || amount <= 0 || tooMuch;
  return (
    <Dialog
      title={title}
      size="md"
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
        <ErrorBanner error={payable.error} />
        {p && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-slate-500">Bill amount</dt>
            <dd className="text-right tabular-nums">{formatINR(p.docPaise)}</dd>
            <dt className="text-slate-500">Still open</dt>
            <dd className="text-right tabular-nums">{formatINR(p.openPaise)}</dd>
            <dt className="text-slate-500">Waiting for approval</dt>
            <dd className="text-right tabular-nums">{p.waitingPaise > 0 ? formatINR(p.waitingPaise) : '—'}</dd>
            <dt className="font-medium text-slate-700">Can be paid now</dt>
            <dd className="text-right font-medium tabular-nums">{formatINR(p.payNowPaise)}</dd>
          </dl>
        )}
        {nothing ? (
          <Callout tone="warning">
            <p className="recovery">{nothing}</p>
          </Callout>
        ) : (
          p &&
          p.payNowPaise === 0 && (
            <Callout tone="info">
              <p>Nothing can be paid on this bill now: earlier payments, or a payment waiting for approval, cover it.</p>
            </Callout>
          )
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
        <ErrorBanner error={pay.error} shownBelow={EXPLAINED} />
      </div>
    </Dialog>
  );
}
