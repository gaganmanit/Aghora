import { ERROR_MESSAGES, formatINR, type PoAmendLine } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FilePen, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { CommentDialog } from '../../components/CommentDialog';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Dialog, Field, formatIstDate, IconButton, Input, Select, Textarea, toast } from '../../components/ui';
import { useVendorItems } from './parts';
import { refreshProcurement } from './refresh';
import { poKey, qtyUnit, type PoDetail } from './types';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

interface Draft {
  lineId: string;
  qty: string;
  ratePaise: number | null;
}
interface NewLine {
  key: number;
  itemId: string;
  qty: string;
  ratePaise: number | null;
}

/**
 * "Change order": new quantities and rates for an issued order, and items to add. Nothing
 * changes until the change is approved. A quantity cannot go below what was received or
 * billed, and a received or billed line keeps its rate.
 */
export function PoAmendDialog({ po, onClose }: { po: PoDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const vendorItems = useVendorItems();
  const [drafts, setDrafts] = useState<Draft[]>(() => po.lines.map((l) => ({ lineId: l.id, qty: String(Number(l.qty)), ratePaise: l.ratePaise ?? null })));
  const [added, setAdded] = useState<NewLine[]>([]);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const offered = (vendorItems.data ?? []).filter((v) => v.vendorId === po.vendorId && v.active);

  const lines: PoAmendLine[] = [
    ...drafts.flatMap((d) => {
      const line = po.lines.find((l) => l.id === d.lineId)!;
      const same = Number(d.qty) === Number(line.qty) && d.ratePaise === line.ratePaise;
      return same || !QTY.test(d.qty.trim()) || !d.ratePaise ? [] : [{ lineId: d.lineId, qty: d.qty.trim(), ratePaise: d.ratePaise }];
    }),
    ...added.flatMap((a) => (a.itemId && QTY.test(a.qty.trim()) && Number(a.qty) > 0 && a.ratePaise ? [{ itemId: a.itemId, qty: a.qty.trim(), ratePaise: a.ratePaise }] : [])),
  ];
  // A quantity cannot go below what came in or was billed (the server refuses it too).
  const floorOf = (lineId: string) => {
    const l = po.lines.find((x) => x.id === lineId)!;
    return Math.max(Number(l.receivedQty ?? 0), Number(l.billedQty ?? 0));
  };
  const badQty = drafts.some((d) => !QTY.test(d.qty.trim()) || Number(d.qty) < floorOf(d.lineId)) || added.some((a) => !a.itemId || !QTY.test(a.qty.trim()) || Number(a.qty) <= 0 || !a.ratePaise);
  const reasonError = reason.trim().length < 5 ? 'Say why the order is changing (at least 5 letters)' : undefined;

  const send = useMutation({
    mutationFn: () => api<PoDetail>(`/api/purchase-orders/${po.id}/amend`, { method: 'POST', body: { reason: reason.trim(), lines } }),
    onSuccess: async (saved) => {
      qc.setQueryData(poKey(po.id), saved);
      await refreshProcurement(qc);
      toast.success('Change sent for approval', po.docNo ?? undefined);
      onClose();
    },
  });

  const submit = () => {
    setTried(true);
    if (reasonError || badQty || lines.length === 0) return;
    send.mutate();
  };

  return (
    <Dialog
      title="Change this order"
      description="New quantities and rates apply only after the change is approved. Deliveries can go on meanwhile."
      icon={FilePen}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={send.isPending} onClick={submit}>
            Send for approval
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {po.lines.map((l, i) => {
            const d = drafts[i]!;
            const billedQty = Number(l.billedQty ?? 0);
            const billed = billedQty > 0;
            const received = Number(l.receivedQty);
            // The rate stays once goods came in (they were booked at it) or a bill used it.
            const rateFixed = received > 0 || billed;
            const floor = Math.max(received, billedQty);
            const floorText = billedQty > received ? `${qtyUnit(l.billedQty ?? '0', l.unit)} billed` : `${qtyUnit(l.receivedQty, l.unit)} received`;
            const low = QTY.test(d.qty.trim()) && Number(d.qty) < floor;
            const set = (patch: Partial<Draft>) => setDrafts((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <li key={l.id} className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_8rem_9rem] sm:items-start">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">{l.description}</p>
                  <p className="text-label text-slate-500">Now {qtyUnit(l.qty, l.unit)} @ {formatINR(l.ratePaise ?? 0)}</p>
                </div>
                <Field label="Quantity" compact error={tried && !QTY.test(d.qty.trim()) ? 'A quantity, up to 3 decimals' : low ? `Not below ${floorText.replace(/ (billed|received)$/, '')}` : undefined} hint={floor > 0 ? `${floorText}; cannot go below that` : undefined}>
                  <Input aria-label={`${l.description} quantity`} inputMode="decimal" className="tabular-nums" value={d.qty} onChange={(e) => set({ qty: e.target.value })} />
                </Field>
                <Field label="Rate" compact hint={received > 0 ? 'Received; for a price difference make a debit note' : billed ? 'Billed; rate fixed' : undefined}>
                  <MoneyInput aria-label={`${l.description} rate`} value={d.ratePaise} disabled={rateFixed} onChange={(v) => set({ ratePaise: v })} />
                </Field>
              </li>
            );
          })}
          {added.map((a, i) => {
            const set = (patch: Partial<NewLine>) => setAdded((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            return (
              <li key={a.key} className="grid gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_8rem_9rem_auto] sm:items-end">
                <Field label={`New item ${i + 1}`} compact error={tried && !a.itemId ? 'Choose the item' : undefined}>
                  <Select
                    value={a.itemId}
                    onChange={(e) => {
                      const v = offered.find((o) => o.itemId === e.target.value);
                      set({ itemId: e.target.value, ratePaise: v?.ratePaise ?? null });
                    }}
                  >
                    <option value="">Choose an item…</option>
                    {offered.map((o) => (
                      <option key={o.itemId} value={o.itemId}>
                        {o.itemName} ({o.uom})
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Quantity" compact error={tried && (!QTY.test(a.qty.trim()) || Number(a.qty) <= 0) ? 'Enter the quantity' : undefined}>
                  <Input aria-label={`New item ${i + 1} quantity`} inputMode="decimal" className="tabular-nums" value={a.qty} onChange={(e) => set({ qty: e.target.value })} />
                </Field>
                <Field label="Rate" compact>
                  <MoneyInput aria-label={`New item ${i + 1} rate`} value={a.ratePaise} onChange={(v) => set({ ratePaise: v })} />
                </Field>
                <IconButton icon={X} label={`Remove new item ${i + 1}`} onClick={() => setAdded((all) => all.filter((_, j) => j !== i))} />
              </li>
            );
          })}
        </ul>
        {offered.length > 0 && (
          <Button variant="secondary" size="sm" icon={Plus} onClick={() => setAdded((all) => [...all, { key: Date.now(), itemId: '', qty: '', ratePaise: null }])}>
            Add an item
          </Button>
        )}
        <Field label="Why is the order changing?" error={tried ? reasonError : undefined}>
          <Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {tried && !reasonError && !badQty && lines.length === 0 && (
          <Callout tone="warning" role="status">
            {ERROR_MESSAGES.PO_AMENDMENT_UNCHANGED}
          </Callout>
        )}
        <ErrorBanner error={send.error} />
      </div>
    </Dialog>
  );
}

/**
 * The change waiting on an issued order: what it is and the totals before and after. An approver
 * approves or rejects it; the person who proposed it can withdraw it.
 */
export function PendingAmendment({ po }: { po: PoDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const pending = po.pendingAmendment!;
  const [rejecting, setRejecting] = useState(false);
  const proposer = pending.proposedBy === me.id;
  const approver = me.role === 'owner' || me.role === 'manager';
  const decide = useMutation({
    mutationFn: ({ decision, comment }: { decision: 'approve' | 'reject'; comment?: string }) =>
      // Names the change on this screen, so a change replaced meanwhile is refused, not decided.
      api<PoDetail>(`/api/purchase-orders/${po.id}/amendment/${decision}`, { method: 'POST', body: { amendmentId: pending.id, ...(comment ? { comment } : {}) } }),
    onSuccess: async (saved, { decision }) => {
      qc.setQueryData(poKey(po.id), saved);
      await refreshProcurement(qc);
      setRejecting(false);
      toast.success(decision === 'approve' ? 'Change approved' : proposer ? 'Change withdrawn' : 'Change rejected', po.docNo ?? undefined);
    },
  });
  const byId = new Map(po.lines.map((l) => [l.id, l]));
  const vendorItems = useVendorItems(pending.lines.some((l) => !l.lineId));
  const itemName = (id?: string) => (vendorItems.data ?? []).find((v) => v.itemId === id)?.itemName ?? 'New item';
  return (
    <section aria-label="Change waiting for approval" className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="font-semibold text-amber-950">A change to this order is waiting for approval</p>
          <p className="text-sm text-amber-950">{pending.reason}</p>
          <p className="text-label text-amber-900">Proposed on {formatIstDate(pending.proposedAt)}</p>
        </div>
        <p className="text-sm font-semibold text-slate-900 tabular-nums">
          {formatINR(pending.oldTotalPaise)} → {formatINR(pending.newTotalPaise)}
        </p>
      </div>
      <ul className="mt-3 space-y-1 text-sm text-slate-700">
        {pending.lines.map((l, i) => {
          const line = l.lineId ? byId.get(l.lineId) : undefined;
          return (
            <li key={l.lineId ?? `new-${i}`}>
              {line
                ? `${line.description}: ${qtyUnit(line.qty, line.unit)} @ ${formatINR(line.ratePaise ?? 0)} → ${qtyUnit(l.qty, line.unit)} @ ${formatINR(l.ratePaise)}`
                : `Add ${itemName(l.itemId)}: ${Number(l.qty)} @ ${formatINR(l.ratePaise)}`}
            </li>
          );
        })}
      </ul>
      {!rejecting && <div className="mt-3"><ErrorBanner error={decide.error} /></div>}
      <div className="mt-3 flex flex-wrap gap-2">
        {approver && !proposer && (
          <Button size="sm" loading={decide.isPending && decide.variables?.decision === 'approve'} onClick={() => decide.mutate({ decision: 'approve' })}>
            Approve change
          </Button>
        )}
        {(approver || proposer) && (
          <Button size="sm" variant="secondary" onClick={() => setRejecting(true)}>
            {proposer ? 'Withdraw change' : 'Reject change'}
          </Button>
        )}
      </div>
      {rejecting && (
        <CommentDialog
          title={proposer ? 'Withdraw this change?' : 'Reject this change?'}
          label="Reason"
          confirmLabel={proposer ? 'Withdraw change' : 'Reject change'}
          required
          pending={decide.isPending}
          onClose={() => setRejecting(false)}
          onConfirm={(comment) => decide.mutate({ decision: 'reject', comment })}
        >
          <ErrorBanner error={decide.error} />
        </CommentDialog>
      )}
    </section>
  );
}

/** "Amendment {n}, {date}: {reason}" for each accepted change, oldest first; the day is India's. */
export function amendmentLines(po: Pick<PoDetail, 'amendments'>): string[] {
  return (po.amendments ?? []).map((a) => `Amendment ${a.amendmentNo}, ${formatIstDate(a.approvedAt ?? a.createdAt ?? '')}: ${a.reason}`);
}
