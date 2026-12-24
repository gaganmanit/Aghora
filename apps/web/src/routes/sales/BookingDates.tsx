import { can } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarRange } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Dialog, Field, formatDate, Input, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { Fact } from './parts';
import { SALES_ROOT, type BookingDates as Dates, type BookingDetail } from './types';

const shown = (d: string | null | undefined) => (d ? formatDate(d) : 'Not set');

/**
 * Pass 10, 2.1: the house's dates. The promised ones are read from the signed agreement and never
 * changed here; the office records a revised completion date with its reason, and the actual
 * start and completion. The completion_near ticket watches the revised date, or else the promised one.
 */
export function BookingDates({ b, writable }: { b: BookingDetail; writable: boolean }) {
  const me = useMe().data!;
  const [open, setOpen] = useState(false);
  const d = b.dates;
  if (!d) return null;
  const canEdit = writable && b.stage !== 'cancelled' && can(me.role, 'bookings.manage');
  const from = d.agreementRevision > 0 ? `from agreement ${d.agreementNo ?? `revision ${d.agreementRevision}`}` : 'not in an agreement prepared here';
  return (
    <Card
      aria-label="Dates"
      title="Dates"
      actions={canEdit ? <Button size="sm" variant="secondary" icon={CalendarRange} onClick={() => setOpen(true)}>Record dates</Button> : undefined}
    >
      <dl className="divide-y divide-slate-100">
        <Fact label={`Promised start / completion (${from})`}>
          {shown(d.agreementStartOn)} / {shown(d.agreementCompletionOn)}
        </Fact>
        {d.revisedCompletionOn && (
          <div className="py-1.5 text-sm">
            <Fact label="Revised completion" className="py-0">{formatDate(d.revisedCompletionOn)}</Fact>
            {d.revisedNote && <p className="text-label text-slate-500">{d.revisedNote}</p>}
          </div>
        )}
        <Fact label="Actual start">{shown(d.actualStartOn)}</Fact>
        <Fact label="Actual completion">{shown(d.actualCompletionOn)}</Fact>
      </dl>
      {d.watchedCompletionOn && !d.actualCompletionOn && (
        <p className="mt-2 text-label text-slate-500">The office is reminded from 30 days before {formatDate(d.watchedCompletionOn)} until the actual completion is recorded.</p>
      )}
      {open && <DatesDialog b={b} onClose={() => setOpen(false)} />}
    </Card>
  );
}

function DatesDialog({ b, onClose }: { b: BookingDetail; onClose: () => void }) {
  const d = b.dates!;
  const qc = useQueryClient();
  const today = todayIst();
  const [start, setStart] = useState(d.actualStartOn ?? '');
  const [finish, setFinish] = useState(d.actualCompletionOn ?? '');
  const [revised, setRevised] = useState(d.revisedCompletionOn ?? '');
  const [note, setNote] = useState(d.revisedNote ?? '');
  const revisedChanged = revised !== (d.revisedCompletionOn ?? '') || (revised !== '' && note !== (d.revisedNote ?? ''));
  const save = useMutation({
    mutationFn: () =>
      api(`/api/bookings/${b.id}/dates`, {
        method: 'PUT',
        body: {
          actualStartOn: start || null,
          actualCompletionOn: finish || null,
          ...(revisedChanged ? (revised ? { revisedCompletionOn: revised, revisedNote: note.trim() } : { revisedCompletionOn: null }) : {}),
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: SALES_ROOT });
      toast.success('Dates saved');
      onClose();
    },
  });
  return (
    <Dialog
      title="Record the house's dates"
      description="The promised dates stay as signed. A new completion date needs its reason."
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Save dates</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Actual start"><Input aria-label="Actual start" type="date" value={start} max={today} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Actual completion"><Input aria-label="Actual completion" type="date" value={finish} max={today} min={start || undefined} onChange={(e) => setFinish(e.target.value)} /></Field>
        </div>
        <Field label="Revised completion" hint="Leave empty to keep the promised date">
          <Input aria-label="Revised completion" type="date" value={revised} onChange={(e) => setRevised(e.target.value)} />
        </Field>
        {revised && (
          <Field label="Why does it move?" hint="5 to 300 characters, e.g. Client added a terrace room">
            <Textarea aria-label="Why does it move?" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
