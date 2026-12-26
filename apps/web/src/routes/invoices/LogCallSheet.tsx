import { formatINR } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { PhoneCall } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { useRequestId } from '../../components/useRequestId';
import { Button, Drawer, Field, Input, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';

/** Pass 13, 2.4: the latest call on a demand, as the collections read returns it. */
export interface LastCall {
  id: string;
  note: string;
  on: string;
  byName: string;
  promisedOn: string | null;
  promisedPaise: number | null;
  nextCallOn: string | null;
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "5 Jan": the year is the reader's own. */
const dayMonth = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/** "Promised ₹50,000 by 5 Jan", or null when the last call made no promise. */
export function promiseText(c: Pick<LastCall, 'promisedOn' | 'promisedPaise'> | null): string | null {
  return c?.promisedOn && c.promisedPaise ? `Promised ${rupees(c.promisedPaise)} by ${dayMonth(c.promisedOn)}` : null;
}

/**
 * Pass 13, 2.4 (research B2): Log call on an unpaid demand. What the client said, an optional
 * promise (date and amount, not above what is unpaid) and the next call date. A note is never
 * edited; the next call is a new note.
 */
export function LogCallSheet({ invoiceId, title, unpaidPaise, onClose, onSaved }: { invoiceId: string; title: string; unpaidPaise: number; onClose: () => void; onSaved?: () => void }) {
  const qc = useQueryClient();
  const today = todayIst();
  const [note, setNote] = useState('');
  const [promisedOn, setPromisedOn] = useState('');
  const [promisedPaise, setPromisedPaise] = useState<number | null>(null);
  const [nextCallOn, setNextCallOn] = useState('');
  const body = { note: note.trim(), promisedOn: promisedOn || null, promisedPaise: promisedOn ? promisedPaise : null, nextCallOn: nextCallOn || null };
  const requestId = useRequestId(body);
  const amountError = promisedPaise != null && Number.isNaN(promisedPaise)
    ? 'Enter the amount in rupees'
    : promisedPaise != null && promisedPaise > unpaidPaise ? `More than the ${rupees(unpaidPaise)} unpaid` : promisedOn && !promisedPaise ? 'Enter the amount promised' : undefined;
  const dateError = promisedPaise && !promisedOn ? 'Enter the date promised' : undefined;
  const save = useMutation({
    mutationFn: () => api<LastCall>(`/api/sales-invoices/${invoiceId}/collection-notes`, { method: 'POST', body: { ...body, requestId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['dashboard', 'collections'] });
      toast.success('Call logged');
      onSaved?.();
      onClose();
    },
  });
  const ready = body.note.length > 0 && !amountError && !dateError;
  return (
    <Drawer
      title="Log call"
      description={`${title} · ${rupees(unpaidPaise)} unpaid`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={PhoneCall} loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            Save call
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <ErrorBanner error={save.error} />
        <Field label="What was said">
          <Textarea aria-label="What was said" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Promised by (optional)" error={dateError}>
            <Input aria-label="Promised by (optional)" type="date" min={today} value={promisedOn} onChange={(e) => setPromisedOn(e.target.value)} />
          </Field>
          <Field label="Amount promised (optional)" hint={`Up to ${rupees(unpaidPaise)}`} error={amountError}>
            <MoneyInput aria-label="Amount promised (optional)" value={promisedPaise} onChange={setPromisedPaise} />
          </Field>
        </div>
        <Field label="Next call on (optional)">
          <Input aria-label="Next call on (optional)" type="date" min={today} value={nextCallOn} onChange={(e) => setNextCallOn(e.target.value)} />
        </Field>
        <p className="text-label text-slate-600">If the promised date passes with less received, you get the reminder first. A note is never changed: log the next call as a new note.</p>
      </div>
    </Drawer>
  );
}
