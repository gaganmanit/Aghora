import { RECOVERY } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Dialog, formatDate, formatRupees, toast } from '../../components/ui';
import { useBankLineCheck, type BankPin } from './bankSafety';
import { BANK_KEY } from './types';

export function ReleaseVoucherDialog({ pin, onClose }: { pin: BankPin; onClose: () => void }) {
  const qc = useQueryClient(), safety = useBankLineCheck(pin, true), lock = useRef(false);
  const [uncertain, setUncertain] = useState(false), [checkError, setCheckError] = useState<unknown>(null);
  const run = useMutation({ retry: false, networkMode: 'always',
    mutationFn: async () => {
      const current = await safety.check();
      if (current.released) return;
      const saved = await api<{ id: string; accountId: string; statementId: string; status: string; voucherId: string | null; journalLineId: string | null }>(`/api/bank/lines/${pin.line.id}/release-voucher`, {
        method: 'POST', body: { voucherId: pin.line.voucherId, expectedOperatorId: pin.operatorId },
      });
      if (saved.id !== pin.line.id || saved.accountId !== pin.accountId || saved.statementId !== pin.line.statementId || saved.status !== 'unmatched' || saved.voucherId || saved.journalLineId) {
        throw new ApiError(502, 'BANK_RESPONSE_MISMATCH', RECOVERY.unexpectedReply('statement line'));
      }
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: BANK_KEY }); toast.success('Cancelled voucher link released'); onClose(); },
    onError: () => { safety.pause(); setUncertain(true); void qc.invalidateQueries({ queryKey: BANK_KEY, refetchType: 'none' }); },
    onSettled: () => { lock.current = false; },
  });
  const check = useMutation({ retry: false, networkMode: 'always', mutationFn: () => safety.check(),
    onSuccess: () => { setUncertain(false); setCheckError(null); run.reset(); },
    onError: setCheckError, onSettled: () => { lock.current = false; },
  });
  return <Dialog title="Release cancelled voucher" onClose={() => { if (!lock.current) onClose(); }} description="Remove the cancelled voucher link so this statement line can be reconciled again. Its voucher and accounting history remain on file."
    footer={<><Button variant="secondary" disabled={run.isPending || check.isPending} onClick={onClose}>Cancel</Button><Button disabled={safety.blocked || safety.released || uncertain || check.isPending} loading={run.isPending} onClick={() => {
      if (lock.current || safety.blocked || safety.released || uncertain) return; lock.current = true; run.mutate();
    }}>Release link</Button></>}>
    <div className="space-y-3">
      {uncertain && <Callout tone="warning" title="Release not confirmed">Check the statement line before trying again.</Callout>}
      {safety.released && <Callout tone="success" title="Link is already released">This line has no voucher link. Close this window to reconcile it.</Callout>}
      {/* "Release not confirmed" above already says to check the line first. */}
      <ErrorBanner error={checkError ?? run.error ?? safety.query.error} shownBelow={uncertain && !checkError ? ['BANK_RESPONSE_MISMATCH'] : undefined} />
      {safety.line && <p>{formatDate(safety.line.date)} · {safety.line.description} · {formatRupees(safety.line.amountPaise)}</p>}
      <Button variant="secondary" disabled={run.isPending} loading={check.isPending || safety.query.isFetching} onClick={() => { if (!lock.current) { lock.current = true; check.mutate(); } }}>Check statement line</Button>
    </div>
  </Dialog>;
}
