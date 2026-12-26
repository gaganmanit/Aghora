import { CASH_LIMIT_NOTE, cashWarningText, type CashWarning } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { CommentDialog } from '../../components/CommentDialog';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, formatDate, toast } from '../../components/ui';

/**
 * Pass 9, 1.2: what the cash limits say about this voucher. A payment over ₹10,000 a day to one
 * person only warns; a receipt of ₹2 lakh or more in a day from one person needs the owner's reason.
 * The CA note is said once, under the warnings.
 */
export function CashWarnings({ warnings }: { warnings: readonly CashWarning[] | undefined }) {
  if (!warnings?.length) return null;
  // Review M-5: cash with no party named only warns; a party's ₹2 lakh needs the owner's reason.
  const receipt = warnings.some((w) => w.kind === 'receipt' && !w.noParty);
  const noParty = warnings.some((w) => w.noParty);
  return (
    <section role="status" aria-label="Cash limit" className="mb-5">
      <Callout tone={receipt ? 'danger' : 'warning'} title={receipt || noParty ? 'Cash of ₹2 lakh or more' : 'Cash above ₹10,000 in a day'}>
        {warnings.map((w) => (
          <p key={`${w.kind}-${w.partyId}`}>{cashWarningText(w, formatDate)}</p>
        ))}
        <p className="text-xs opacity-80">{CASH_LIMIT_NOTE}</p>
      </Callout>
    </section>
  );
}

/** The owner's Approve for a receipt over the limit: it asks why, and sends the reason with the approval. */
export function ApproveWithReason({ voucherId, onDone }: { voucherId: string; onDone?: () => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const run = useMutation({
    mutationFn: (reason: string) => api(`/api/vouchers/${voucherId}/approve`, { method: 'POST', body: { cashLimitReason: reason } }),
    onSuccess: async () => {
      setOpen(false);
      toast.success('Voucher approved');
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['docs'] }),
        qc.invalidateQueries({ queryKey: ['approvals'] }),
        qc.invalidateQueries({ queryKey: ['doc', 'voucher', voucherId] }),
      ]);
      onDone?.();
    },
  });
  return (
    <>
      <Button icon={CircleCheck} onClick={() => (run.reset(), setOpen(true))}>
        Approve with a reason
      </Button>
      {open && (
        <CommentDialog
          title="Approve cash of ₹2 lakh or more"
          description="The reason is kept with the voucher's history for the CA."
          label="Why is this cash accepted?"
          confirmLabel="Approve"
          required
          pending={run.isPending}
          onClose={() => setOpen(false)}
          onConfirm={(reason) => run.mutate(reason)}
        >
          <ErrorBanner error={run.error} />
        </CommentDialog>
      )}
    </>
  );
}
