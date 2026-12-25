import { formatINR, OPENING_ADVANCE_DEFAULT_RECOVERY_BPS } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Landmark } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PercentInput } from '../../components/PercentInput';
import { Button, Card, Field, toast } from '../../components/ui';
import { bpsLabel } from '../../masterData';
import { woKey, type WoDetail } from './types';

/** GET /api/work-orders/:id/opening-advances: an advance from before the ERP this order can take. */
interface OpeningAdvanceRow {
  openingRowId: string;
  openingNo: string | null;
  asOf: string;
  projectId: string | null;
  amountPaise: number;
  appliedPaise: number;
  leftPaise: number;
}

export const OPENING_ADVANCE_TDS_NOTE = 'TDS on contractor advances: CA to confirm.';

/**
 * Pass 12, 4.3: an advance paid to the contractor before the ERP, in the posted opening, applied to
 * this issued order. It then counts as agreed and paid on the order and is recovered from its RA
 * bills (at the order's share, or the share given here when the order has none). Owner and
 * accountant apply it; the owner can take it off while none of it is recovered.
 */
export function OpeningAdvanceCard({ wo, canApply, canRemove }: { wo: WoDetail; canApply: boolean; canRemove: boolean }) {
  const qc = useQueryClient();
  const key = ['work-orders', wo.id, 'opening-advances'];
  const rows = useQuery({ queryKey: key, queryFn: () => api<OpeningAdvanceRow[]>(`/api/work-orders/${wo.id}/opening-advances`), enabled: canApply });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: woKey(wo.id) }), qc.invalidateQueries({ queryKey: ['work-orders', wo.id, 'advance-payable'] })]);
  const remove = useMutation({
    mutationFn: (applyId: string) => api(`/api/work-orders/${wo.id}/opening-advance/${applyId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refresh();
      toast.success('Taken off the order');
    },
  });
  const applied = wo.openingAdvances ?? [];
  const offered = rows.data ?? [];
  // Nothing applied and nothing to offer (or the offer could not be read): the card stays away.
  if (applied.length === 0 && offered.length === 0) return null;
  return (
    <Card title="Advance from before the ERP" description={OPENING_ADVANCE_TDS_NOTE}>
      <div className="space-y-4">
        <ErrorBanner error={remove.error} />
        {applied.length > 0 && (
          <ul className="divide-y divide-slate-100" aria-label="Applied to this order">
            {applied.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span className="text-slate-800">{`${formatINR(a.amountPaise)} applied, recovered at ${bpsLabel(wo.advanceRecoveryBps || a.recoveryBps)} of each bill`}</span>
                {canRemove && (
                  <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === a.id} onClick={() => remove.mutate(a.id)}>
                    Take off this order
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canApply && offered.map((r) => <ApplyRow key={r.openingRowId} wo={wo} row={r} onDone={refresh} />)}
      </div>
    </Card>
  );
}

function ApplyRow({ wo, row, onDone }: { wo: WoDetail; row: OpeningAdvanceRow; onDone: () => Promise<unknown> }) {
  const [amount, setAmount] = useState<number | null>(row.leftPaise);
  const [bps, setBps] = useState<number | null>(OPENING_ADVANCE_DEFAULT_RECOVERY_BPS);
  const ownShare = (wo.advanceRecoveryBps ?? 0) > 0;
  const bad = !amount || amount <= 0 || amount > row.leftPaise ? `Up to ${formatINR(row.leftPaise)}` : !ownShare && (!bps || bps <= 0 || bps > 10000) ? 'Give the share of each bill' : undefined;
  const apply = useMutation({
    mutationFn: () => api(`/api/work-orders/${wo.id}/opening-advance`, { method: 'POST', body: { openingRowId: row.openingRowId, amountPaise: amount, ...(ownShare ? {} : { recoveryBps: bps }) } }),
    onSuccess: async () => {
      await onDone();
      toast.success('Applied to this order');
    },
  });
  return (
    <div className="space-y-3 rounded-xl border border-blue-100 bg-blue-50/40 p-3">
      <p className="text-sm text-slate-800">{`${wo.contractorName} has ${formatINR(row.leftPaise)} of advance from before the ERP. Apply to this order?`}</p>
      <ErrorBanner error={apply.error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field compact label="Amount to apply" error={bad && bad.startsWith('Up to') ? bad : undefined}>
          <MoneyInput value={amount} onChange={setAmount} />
        </Field>
        {!ownShare && (
          <Field compact label="Recovered from each bill (%)" hint="The order has no recovery share of its own" error={bad && !bad.startsWith('Up to') ? bad : undefined}>
            <PercentInput value={bps} onChange={setBps} />
          </Field>
        )}
      </div>
      <Button size="sm" icon={Landmark} disabled={!!bad} loading={apply.isPending} onClick={() => apply.mutate()}>
        Apply to this order
      </Button>
    </div>
  );
}
