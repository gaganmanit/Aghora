import type { Role } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Dialog, Field, formatDate, Input, istDateOf, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { fmtQty, STOCK_KEY, type StockMovement } from '../purchase/types';

/** A movement row with what Pass 9 adds: its slip, and on an issue what came back to stock. */
export type MovementRow = Omit<StockMovement, 'type'> & {
  type: StockMovement['type'] | 'RETURN';
  slipId?: string | null;
  returnedQty?: string | null;
  workOrderNo?: string | null;
};

const QTY_RE = /^\d{1,11}(\.\d{1,3})?$/;
const milli = (q: string) => Math.round(Number(q) * 1000);

/** What of an issue can still come back to stock (thousandths), or 0 for any other movement. */
export function returnableMilli(m: MovementRow): number {
  if (m.type !== 'ISSUE' || m.sourceType !== 'issue') return 0;
  return Math.max(0, -milli(m.qty) - milli(m.returnedQty ?? '0'));
}

/**
 * Pass 9, 3.2: who may give an issue back. Anyone who issues stock, on the day it was made (India
 * date: the day it is dated or, review M-8, the day it was keyed in); after that the manager or
 * the owner. The API checks the same.
 */
export function mayReturn(role: Role, m: MovementRow, today = todayIst()): boolean {
  if (returnableMilli(m) === 0) return false;
  if (role === 'owner' || role === 'manager') return true;
  return role === 'supervisor' && (m.date === today || (!!m.createdAt && istDateOf(m.createdAt) === today));
}

/**
 * Pass 9, 3.2: material given back to stock against an issue (unused bags after a pour, or 50
 * typed for 5). The issue stays; the return names it and takes it off the contractor's material
 * check. Quantities only.
 */
export function IssueReturnDialog({ issue, onClose }: { issue: MovementRow; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const formId = useId();
  // Review I-4: one id per return meant, kept while the phone retries; a refusal saved nothing.
  const requestId = useRef(crypto.randomUUID());
  // Review M-2: on site a return is dated today; the office may date it back to the issue.
  const office = me?.role === 'owner' || me?.role === 'manager';
  const left = returnableMilli(issue);
  const leftText = `${fmtQty((left / 1000).toFixed(3))} ${issue.uom}`;
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(todayIst());
  const [tried, setTried] = useState(false);
  const errs = {
    qty: !QTY_RE.test(qty.trim()) || Number(qty) <= 0 ? 'Enter the quantity returned' : milli(qty) > left ? `Return ${leftText} or less` : undefined,
    reason: reason.trim().length < 3 ? 'Say why it is returned' : undefined,
    date: !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < issue.date || date > todayIst() ? `Choose a date from ${formatDate(issue.date)} to today` : undefined,
  };
  const save = useMutation({
    retry: false,
    mutationFn: () =>
      api(`/api/stock/issues/${issue.id}/return`, {
        method: 'POST',
        body: { qty: qty.trim(), reason: reason.trim(), date: office ? date : todayIst(), requestId: requestId.current, ...(me ? { expectedOperatorId: me.id } : {}) },
      }),
    onError: (error) => {
      if (error instanceof ApiError && [400, 403, 409, 422].includes(error.status)) requestId.current = crypto.randomUUID();
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: STOCK_KEY });
      toast.success(`${fmtQty(qty.trim())} ${issue.uom} back in stock`);
      onClose();
    },
  });
  const issued = `${fmtQty(String(-Number(issue.qty)))} ${issue.uom} issued${issue.contractorName ? ` to ${issue.contractorName}` : ' to direct work'} on ${formatDate(issue.date)}`;
  const returned = milli(issue.returnedQty ?? '0');
  return (
    <Dialog
      title="Return to stock"
      icon={Undo2}
      size="md"
      description={`${issued}${returned > 0 ? `; ${fmtQty(issue.returnedQty!)} ${issue.uom} already returned` : ''}.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={formId} icon={Undo2} loading={save.isPending}>
            Return to stock
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!Object.values(errs).some(Boolean) && !save.isPending) save.mutate();
        }}
      >
        <div className="sm:col-span-2">
          <ErrorBanner error={save.error} />
        </div>
        <Field label={`Quantity returned (${issue.uom})`} error={tried ? errs.qty : undefined} hint={tried && errs.qty ? undefined : `Up to ${leftText}`}>
          <Input inputMode="decimal" inputSize="lg" className="text-right text-lg font-semibold tabular-nums" value={qty} aria-invalid={tried && !!errs.qty} onChange={(e) => (save.reset(), setQty(e.target.value))} />
        </Field>
        {office ? (
          <Field label="Date" error={tried ? errs.date : undefined}>
            <Input type="date" inputSize="lg" min={issue.date} max={todayIst()} value={date} onChange={(e) => (save.reset(), setDate(e.target.value))} />
          </Field>
        ) : (
          <p className="self-end pb-2 text-sm text-slate-600">Returned today, {formatDate(todayIst())}</p>
        )}
        <Field label="Why is it returned?" className="sm:col-span-2" error={tried ? errs.reason : undefined}>
          <Textarea rows={2} maxLength={300} value={reason} placeholder="e.g. Unused after the pour" onChange={(e) => (save.reset(), setReason(e.target.value))} />
        </Field>
      </form>
    </Dialog>
  );
}
