import { can } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Dialog, Field, formatDate, Input, Textarea } from '../../components/ui';
import { todayIst } from '../../workflow';

export interface OwnDate {
  id: string;
  title: string;
  dueOn: string;
  note: string | null;
  doneOn: string | null;
  doneNote: string | null;
  doneByName: string | null;
}
const OWN_KEY = ['compliance', 'own-dates'] as const;

function AddOwnDate({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => api('/api/compliance/own-dates', { method: 'POST', body: { title: title.trim(), dueOn, note: note.trim() || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: OWN_KEY });
      onClose();
    },
  });
  return (
    <Dialog
      title="Add a date of the firm's own"
      description="The audit, the income-tax return, the GST annual return: the dates the CA gives."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={title.trim().length < 3 || !dueOn} onClick={() => save.mutate()}>
            Add date
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="What is due" required>
          <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Due on" required>
          <Input type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
        </Field>
        <Field label="Note">
          <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

function MarkDone({ item, onClose }: { item: OwnDate; onClose: () => void }) {
  const qc = useQueryClient();
  const [doneOn, setDoneOn] = useState('');
  const [note, setNote] = useState('');
  const save = useMutation({
    mutationFn: () => api(`/api/compliance/own-dates/${item.id}/done`, { method: 'POST', body: { doneOn, note: note.trim() } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: OWN_KEY });
      await qc.invalidateQueries({ queryKey: ['escalations'] });
      onClose();
    },
  });
  return (
    <Dialog
      title={`Mark ${item.title} done`}
      description="Write how it was done, such as the acknowledgement number."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!doneOn || note.trim().length < 3} onClick={() => save.mutate()}>
            Mark done
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Done on" required>
          <Input type="date" max={todayIst()} value={doneOn} onChange={(e) => setDoneOn(e.target.value)} />
        </Field>
        <Field label="How it was done" required>
          <Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Pass 10, 4.7 (research D1): the firm's own dates, typed from the CA, escalated like any return once past. */
export function OwnDates() {
  const me = useMe().data;
  const allowed = !!me && can(me.role, 'reports.view');
  const q = useQuery({ queryKey: OWN_KEY, queryFn: () => api<OwnDate[]>('/api/compliance/own-dates'), enabled: allowed });
  const [adding, setAdding] = useState(false);
  const [marking, setMarking] = useState<OwnDate | null>(null);
  if (!allowed) return null;
  const canMark = can(me.role, 'gst.manage');
  const today = todayIst();
  const rows = q.data ?? [];
  return (
    <div id="own-dates" className="mt-4 border-t border-slate-100 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">The firm's own dates</h3>
        {canMark && (
          <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
            Add a date
          </Button>
        )}
      </div>
      <ErrorBanner error={q.error} />
      {q.isSuccess && rows.length === 0 && <p className="mt-1 text-label text-slate-500">None yet. Add the audit, income-tax return and GST annual return dates from the CA.</p>}
      <ul className="mt-1 divide-y divide-slate-100">
        {rows.map((d) => (
          <li key={d.id} aria-label={d.title} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium text-slate-900">{d.title}</p>
              {d.note && <p className="text-label text-slate-500">{d.note}</p>}
              {d.doneOn ? (
                <Badge tone="green" size="sm" dot>
                  Done {formatDate(d.doneOn)}: {d.doneNote}
                </Badge>
              ) : (
                <Badge tone={d.dueOn < today ? 'red' : 'slate'} size="sm" dot>
                  {d.dueOn < today ? `Due ${formatDate(d.dueOn)}: date passed` : `Due ${formatDate(d.dueOn)}`}
                </Badge>
              )}
            </div>
            {!d.doneOn && canMark && (
              <Button size="sm" variant="secondary" aria-label={`Mark ${d.title} done`} onClick={() => setMarking(d)}>
                Mark done
              </Button>
            )}
          </li>
        ))}
      </ul>
      {adding && <AddOwnDate onClose={() => setAdding(false)} />}
      {marking && <MarkDone item={marking} onClose={() => setMarking(null)} />}
    </div>
  );
}
