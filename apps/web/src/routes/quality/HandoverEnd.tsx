import { can, formatINR } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarCheck } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, Field, formatDate, Input, Textarea, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { docKey, type HandoverDetail } from './types';

/** Days either side of the end of the defect repair period when the inspection is due. */
const WINDOW = 30;
const plusDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Pass 10, 4.5 (research QA3): the end of the defect repair period. From 30 days before the end,
 * the office records the joint inspection with the client. Office roles also see the retention
 * still held on the site; release follows its own check.
 */
export function HandoverEndCard({ h }: { h: HandoverDetail }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [inspectedOn, setInspectedOn] = useState(todayIst());
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => api<HandoverDetail>(`/api/handovers/${h.id}/end-inspection`, { method: 'POST', body: { inspectedOn, note: note.trim() } }),
    onSuccess: (saved) => {
      qc.setQueryData(docKey('handover', h.id), saved);
      toast.success('End inspection recorded');
    },
  });
  if (h.status !== 'posted') return null;
  const today = todayIst();
  const due = today >= plusDays(h.dlpEndsOn, -WINDOW);
  const openTickets = h.tickets.filter((t) => t.status !== 'closed').length;
  const held = h.retentionHeld ?? null;
  return (
    <Card title="End of the defect repair period" description={`Ends ${formatDate(h.dlpEndsOn)}. ${openTickets} ${openTickets === 1 ? 'ticket' : 'tickets'} open, ${h.warranties.length} ${h.warranties.length === 1 ? 'warranty' : 'warranties'}.`}>
      {h.dlpEndInspectedOn ? (
        <div className="flex items-start gap-2.5 text-sm">
          <CalendarCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden="true" />
          <p>
            <span className="font-medium text-slate-900">Inspected with the client on {formatDate(h.dlpEndInspectedOn)}.</span> <span className="text-slate-600">{h.dlpEndNote}</span>
          </p>
        </div>
      ) : due && can(me.role, 'handover.manage') ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-700">Inspect the house with the client before the period ends, and record what you found.</p>
          <Field label="Inspected on">
            <Input type="date" value={inspectedOn} max={today} onChange={(e) => setInspectedOn(e.target.value)} />
          </Field>
          <Field label="What was found" hint="3 to 500 characters">
            <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <ErrorBanner error={save.error} />
          <Button variant="secondary" disabled={note.trim().length < 3 || !inspectedOn} loading={save.isPending} onClick={() => save.mutate()}>
            Record end inspection
          </Button>
        </div>
      ) : (
        <p className="text-sm text-slate-500">{due ? 'The end inspection is not recorded yet.' : `The end inspection opens on ${formatDate(plusDays(h.dlpEndsOn, -WINDOW))}.`}</p>
      )}
      {held && (
        <div className="mt-4 border-t border-slate-100 pt-3">
          <p className="text-label font-semibold text-slate-700">Retention still held on this site</p>
          {held.length === 0 ? (
            <p className="text-sm text-slate-500">None.</p>
          ) : (
            <ul className="mt-1 space-y-1 text-sm">
              {held.map((r) => (
                <li key={r.partyId} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate">{r.partyName}</span>
                  <span className="tabular-nums">{formatINR(r.heldPaise)}</span>
                </li>
              ))}
            </ul>
          )}
          <Link to="/retention-held" className="mt-1 inline-block text-sm font-medium text-blue-700 hover:underline">
            Retention held
          </Link>
        </div>
      )}
    </Card>
  );
}
