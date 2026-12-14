import { ATTENDANCE_STATUSES, MAX_OT_HOURS } from '@aghora/shared';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { AttendanceCell } from './types';

const mark = z
  .object({
    status: z.enum(ATTENDANCE_STATUSES),
    ot: z.number().min(0).max(MAX_OT_HOURS),
    taskId: z.string().uuid().nullable(),
  })
  .strict();
const draftSchema = z.record(z.string().uuid(), z.object({ mark, expected: mark.nullable() }).strict());
export type RowState = z.infer<typeof mark>;
export type Draft = z.infer<typeof draftSchema>;

export const fromCell = (cell: AttendanceCell | undefined): RowState | null =>
  cell ? { status: cell.status, ot: Number(cell.otHours), taskId: cell.taskId ?? null } : null;

export const asEntry = (value: RowState) => ({ status: value.status, otHours: value.ot.toFixed(1), taskId: value.taskId });

export function matchesMark(first: RowState | null, second: RowState | null) {
  return first?.status === second?.status && first?.ot === second?.ot && first?.taskId === second?.taskId;
}

/** Keep tab recovery scoped to the active operator and work day. No names, location, photos or rates. */
function readDraft(key: string | null): Draft {
  if (!key) return {};
  try {
    return draftSchema.parse(JSON.parse(sessionStorage.getItem(key) ?? '{}'));
  } catch {
    return {};
  }
}

function storeDraft(key: string | null, draft: Draft) {
  if (!key) return true;
  try {
    if (Object.keys(draft).length) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    // A full storage area must not resurrect an older copy of these edits.
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Storage access disabled. */
    }
    return false;
  }
}

/** The parent remounts the day editor on a change of user, project, date or write access. */
export function useAttendanceDraft(key: string | null) {
  const [edits, setEdits] = useState(() => readDraft(key));
  const [restored, setRestored] = useState(() => Object.keys(edits).length > 0);
  const [canRecover, setCanRecover] = useState(true);
  const dirty = Object.keys(edits).length > 0;
  useEffect(() => {
    setCanRecover(storeDraft(key, edits));
    if (!dirty) setRestored(false);
  }, [key, edits, dirty]);

  const leaveIfSure = () => {
    if (!dirty) return true;
    if (!window.confirm('You have unsaved attendance. Discard it?')) return false;
    // The outgoing component may unmount before another effect runs.
    storeDraft(key, {});
    return true;
  };
  return { edits, setEdits, restored: dirty && restored, canRecover, dirty, leaveIfSure };
}
