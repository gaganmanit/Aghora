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

/** A draft older than this is dropped on read: yesterday's unsaved marks are still offered, last week's are not. */
export const DRAFT_TTL_MS = 48 * 3600_000;
const PREFIX = 'aghora.attendance.v1.';
const storedSchema = z.object({ savedAt: z.number(), marks: draftSchema }).strict();

/**
 * Recovery survives the app closing (localStorage), scoped to the operator and work day, for 48
 * hours. No names, location, photos or rates.
 */
function readDraft(key: string | null): Draft {
  if (!key) return {};
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const stored = storedSchema.parse(JSON.parse(raw));
    if (Date.now() - stored.savedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(key);
      return {};
    }
    return stored.marks;
  } catch {
    return {};
  }
}

function storeDraft(key: string | null, draft: Draft) {
  if (!key) return true;
  try {
    if (Object.keys(draft).length) localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), marks: draft }));
    else localStorage.removeItem(key);
    return true;
  } catch {
    // A full storage area must not resurrect an older copy of these edits.
    try {
      localStorage.removeItem(key);
    } catch {
      /* Storage access disabled. */
    }
    return false;
  }
}

/** On sign-out: this user's unsaved attendance leaves the device. */
export function clearAttendanceDrafts(userId: string) {
  try {
    const mine = `${PREFIX}${userId}.`;
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(mine));
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    /* Storage access disabled. */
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
