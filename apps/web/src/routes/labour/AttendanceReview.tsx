import { CONFLICT_MESSAGES } from '@aghora/shared';
import { Lock, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui';
import type { RowState } from './attendanceDraft';

const labels = { P: 'Present', H: 'Half day', A: 'Absent' };

export function AttendanceReview({
  name,
  saved,
  attempted,
  taskNames,
  locked,
  unavailable,
  busy,
  keep,
  useEdit,
}: {
  name: string;
  saved: RowState | null;
  attempted: RowState;
  taskNames: Map<string, string>;
  locked: boolean;
  unavailable: boolean;
  busy: boolean;
  keep: () => void;
  useEdit: () => void;
}) {
  const describe = (row: RowState | null) => {
    if (!row) return 'Not marked';
    const task = row.taskId ? (taskNames.get(row.taskId) ?? 'Task unavailable') : 'No task';
    return `${labels[row.status]} · OT ${row.ot.toFixed(1)} h · ${task}`;
  };
  const Icon = locked ? Lock : RefreshCw;
  return (
    <section
      aria-label={name + ' attendance review'}
      className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 [overflow-wrap:anywhere]"
    >
      <h3 className="flex items-start gap-2 font-semibold">
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {name}
      </h3>
      <p className="mt-1">
        {locked
          ? 'The wage sheet now locks this mark. Contact the office for a correction.'
          : unavailable
            ? 'This worker is no longer available to mark.'
            : CONFLICT_MESSAGES.ATTENDANCE_CHANGED}
      </p>
      <dl className="my-3 grid gap-2 md:grid-cols-2">
        <div className="rounded-lg border border-amber-200 bg-white p-2.5">
          <dt className="text-xs font-semibold text-slate-500">Saved</dt>
          <dd className="mt-1 font-medium text-slate-900">{describe(saved)}</dd>
        </div>
        <div className="rounded-lg border border-amber-200 p-2.5">
          <dt className="text-xs font-semibold">Your edit</dt>
          <dd className="mt-1">{describe(attempted)}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={keep}>
          Keep saved
        </Button>
        {!locked && !unavailable && (
          <Button disabled={busy} onClick={useEdit}>
            Use my edit
          </Button>
        )}
      </div>
    </section>
  );
}
