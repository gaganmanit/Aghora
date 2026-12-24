import { ERROR_MESSAGES } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator } from 'lucide-react';
import { useId, useState } from 'react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { useRequestId } from '../../components/useRequestId';
import { Button, Dialog, Field, formatDate, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { rupees, siteCashKey } from './SiteCashForm';

/** One count in GET /api/site-cash/counts (Pass 10, 3.5). */
export interface CashCountRow {
  id: string;
  projectId: string;
  projectCode: string;
  countedOn: string;
  bookPaise: number;
  countedPaise: number;
  differencePaise: number;
  reason: string | null;
  countedByName: string;
  createdAt: string;
}
export const cashCountsKey = (projectId: string) => ['site-cash', 'counts', projectId] as const;
export function useCashCounts(projectId: string) {
  return useQuery({
    queryKey: cashCountsKey(projectId),
    queryFn: () => api<{ rows: CashCountRow[]; spendsWaitingPaise?: number }>(`/api/site-cash/counts?${new URLSearchParams({ projectId })}`),
    enabled: !!projectId,
  });
}

/** "Short by ₹250", "Over by ₹100" or "Matches the books". */
export const differenceText = (paise: number) => (paise === 0 ? 'Matches the books' : `${paise < 0 ? 'Short' : 'Over'} by ${rupees(Math.abs(paise))}`);

/**
 * Pass 10, 3.5 (research R2, ruling 4): the supervisor counts the cash in the site's box and types
 * one total. The books' figure and what is recorded on site and not yet approved are shown, so a
 * difference can be explained; a difference needs a reason. The count is recorded and never posts:
 * the accountant books any difference. A retried tap sends the same request id.
 */
export function CashCountDialog({ projectId, bookPaise, onClose }: { projectId: string; bookPaise: number; onClose: () => void }) {
  const qc = useQueryClient();
  const formId = useId();
  const counts = useCashCounts(projectId);
  const [countedPaise, setCountedPaise] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const countedOn = todayIst();
  const difference = countedPaise === null ? null : countedPaise - bookPaise;
  const needsReason = difference !== null && difference !== 0 && reason.trim().length < 5;
  const requestId = useRequestId({ projectId, countedOn, countedPaise, reason: reason.trim() });
  const save = useMutation({
    mutationFn: () =>
      api<CashCountRow & { spendsWaitingText: string }>('/api/site-cash/counts', {
        method: 'POST',
        body: { projectId, countedOn, countedPaise, ...(reason.trim() ? { reason: reason.trim() } : {}), requestId },
      }),
    onSuccess: async (saved) => {
      await Promise.all([qc.invalidateQueries({ queryKey: cashCountsKey(projectId) }), qc.invalidateQueries({ queryKey: siteCashKey(projectId) })]);
      toast.success(`Count saved: ${rupees(saved.countedPaise)}`, differenceText(saved.differencePaise));
      onClose();
    },
  });
  const reasonRefused = save.error instanceof ApiError && save.error.code === 'CASH_COUNT_REASON';
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (save.isPending || countedPaise === null || needsReason) return;
    save.mutate();
  };
  const waiting = counts.data?.spendsWaitingPaise ?? 0;
  const last = counts.data?.rows[0];
  return (
    <Dialog
      title="Count the cash"
      description={`Count the cash in the site's box on ${formatDate(countedOn)} and type the total. This records the count; it does not change the books.`}
      icon={Calculator}
      size="md"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={save.isPending}>
            Save count
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-4">
        <ErrorBanner error={reasonRefused ? null : save.error ?? counts.error} />
        <div className="rounded-lg bg-slate-50 px-3.5 py-2.5 text-sm">
          <p className="font-medium text-slate-900">{`Books say ${rupees(bookPaise)}`}</p>
          {waiting > 0 && <p className="text-slate-600">{`Spends waiting for approval: ${rupees(waiting)}`}</p>}
          {last && <p className="text-slate-500">{`Last counted ${formatDate(last.countedOn)}: ${rupees(last.countedPaise)}`}</p>}
        </div>
        <Field label="Cash in the box (₹)" error={tried && countedPaise === null ? 'Type the amount counted' : undefined}>
          <MoneyInput value={countedPaise} invalid={tried && countedPaise === null} onChange={setCountedPaise} />
        </Field>
        {difference !== null && <p className={difference === 0 ? 'text-sm text-emerald-700' : 'text-sm font-medium text-amber-800'}>{differenceText(difference)}</p>}
        {difference !== null && difference !== 0 && (
          <Field label="Why does it differ?" error={(tried && needsReason) || reasonRefused ? ERROR_MESSAGES.CASH_COUNT_REASON : undefined}>
            <Textarea rows={2} maxLength={300} value={reason} aria-invalid={tried && needsReason} placeholder="e.g. Tea bill not entered yet" onChange={(e) => setReason(e.target.value)} />
          </Field>
        )}
      </form>
    </Dialog>
  );
}
