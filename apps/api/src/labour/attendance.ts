import { and, asc, between, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { ATTENDANCE_BACKDATE_DAYS, can, distanceMetres, type AttendanceMark, type AttendanceStatus } from '@aghora/shared';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import { assertProjectAccess, projectIdsOf, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { attendance } from '../db/schema/labour.js';
import { users } from '../db/schema/identity.js';
import { projectTasks } from '../db/schema/site.js';
import { parties, projects } from '../db/schema/masters.js';
import { DomainError, conflict } from '../errors.js';

type AuditInfo = Pick<AuditEvent, 'ip' | 'device'>;

export const projectNotFound = () => new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');

export const attendanceLocked = (name: string) =>
  new DomainError('ATTENDANCE_LOCKED', 409, `${name}'s attendance for this day is on a wage sheet and cannot be changed`);

/** `date` minus `days` calendar days, as YYYY-MM-DD. */
function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * 422 FUTURE_DATE after today (IST); 403 BACKDATE_NOT_ALLOWED for a supervisor more than
 * ATTENDANCE_BACKDATE_DAYS days back (older dates need a manager or the owner).
 */
function assertMarkableDate(user: AuthUser, date: string): void {
  const today = todayIst();
  if (date > today) throw new DomainError('FUTURE_DATE', 422, 'Attendance cannot be marked for a future date');
  if (user.role === 'supervisor' && date < minusDays(today, ATTENDANCE_BACKDATE_DAYS)) {
    throw new DomainError(
      'BACKDATE_NOT_ALLOWED',
      403,
      `Attendance more than ${ATTENDANCE_BACKDATE_DAYS} days old can only be marked by a manager or the owner`,
    );
  }
}

/** The labourers of a marking: 422 UNKNOWN_REFERENCE, or BAD_PARTY if not an active labour party. */
async function loadLabourers(db: DbOrTx, partyIds: string[]): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: parties.id, name: parties.name, type: parties.type, active: parties.active })
    .from(parties)
    .where(inArray(parties.id, partyIds));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of partyIds) {
    const p = byId.get(id);
    if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown labourer');
    if (p.type !== 'labour') throw new DomainError('BAD_PARTY', 422, `${p.name} is not a labour party`);
    if (!p.active) throw new DomainError('BAD_PARTY', 422, `${p.name} is inactive`);
  }
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Tasks named on a marking: the project's own, active ones (422 BAD_TASK). */
async function assertTasks(db: DbOrTx, projectId: string, ids: ReadonlyArray<string | null | undefined>): Promise<void> {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (wanted.length === 0) return;
  const rows = await db.select().from(projectTasks).where(inArray(projectTasks.id, wanted));
  for (const id of wanted) {
    const t = rows.find((r) => r.id === id);
    if (!t || t.projectId !== projectId) throw new DomainError('BAD_TASK', 422, 'The task must be one of this project\'s tasks');
    if (!t.active) throw new DomainError('BAD_TASK', 422, `Task ${t.name} is closed`);
  }
}

export interface MarkResult {
  projectId: string;
  date: string;
  entries: Array<{ partyId: string; status: AttendanceStatus; otHours: string; taskId: string | null; outsideGeofence: boolean }>;
  /** Labourers whose marking was made outside the project's geofence. */
  outsideGeofence: string[];
  /** Distance from the site in metres, when the project has a geofence and a position was given. */
  distanceM: number | null;
}

/**
 * Upserts one day's attendance, rechecking the current operator and site before row locks.
 * Each labourer has one row per day: a row on another project is 409 ATTENDANCE_CONFLICT,
 * a row held by a wage sheet is 409 ATTENDANCE_LOCKED (nothing is saved). A position
 * outside the project's geofence is saved with `outside_geofence` and listed.
 */
export async function markAttendance(
  tx: Tx,
  projectId: string,
  date: string,
  input: AttendanceMark,
  user: AuthUser,
  audit: AuditInfo = {},
): Promise<MarkResult> {
  if (input.expectedOperatorId !== undefined && input.expectedOperatorId.toLowerCase() !== user.id) {
    throw conflict('SESSION_CHANGED');
  }
  // Role/assignment writers take this user FOR UPDATE. Hold SHARE before attendance locks,
  // so a request that waited cannot mark with an earlier role or project assignment.
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, user.id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  if (current.role !== user.role) throw conflict('SESSION_CHANGED');
  if (!can(current.role, 'attendance.mark')) throw new DomainError('FORBIDDEN', 403, 'You do not have permission to mark attendance');
  const currentActor: AuthUser = { id: user.id, role: current.role, projectIds: current.role === 'supervisor' ? await projectIdsOf(tx, user.id) : [] };
  assertProjectAccess(currentActor, projectId);

  const [project] = await tx
    .select({ lat: projects.geofenceLat, lng: projects.geofenceLng, radiusM: projects.geofenceRadiusM })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw projectNotFound();
  assertMarkableDate(currentActor, date);

  const partyIds = input.entries.map((e) => e.partyId);
  const names = await loadLabourers(tx, partyIds);
  await assertTasks(tx, projectId, input.entries.map((e) => e.taskId));

  const existing = await tx
    .select()
    .from(attendance)
    .where(and(eq(attendance.date, date), inArray(attendance.partyId, partyIds)))
    .orderBy(asc(attendance.partyId))
    .for('update');
  for (const row of existing) {
    const name = names.get(row.partyId)!;
    if (row.projectId !== projectId) {
      throw new DomainError('ATTENDANCE_CONFLICT', 409, `${name} is already marked on another project for ${date}`);
    }
    if (row.wageSheetId) throw attendanceLocked(name);
  }

  const changed = () => conflict('ATTENDANCE_CHANGED');
  const byParty = new Map(existing.map(row => [row.partyId, row]));
  for (const entry of input.entries) {
    if (entry.expected === undefined) continue;
    const row = byParty.get(entry.partyId);
    if (entry.expected === null) {
      if (row) throw changed();
    } else if (!row || row.status !== entry.expected.status || Number(row.otHours) !== Number(entry.expected.otHours)
      || row.taskId !== entry.expected.taskId) throw changed();
  }

  // A concurrently inserted row is invisible to the SELECT above. Keep the same observed
  // values in the upsert condition so that an insert conflict cannot overwrite that row.
  const observedMatch = or(...input.entries.map(entry => {
    if (entry.expected === null) return sql`false`;
    if (entry.expected === undefined) return eq(attendance.partyId, entry.partyId);
    return and(eq(attendance.partyId, entry.partyId), eq(attendance.status, entry.expected.status),
      eq(attendance.otHours, entry.expected.otHours),
      entry.expected.taskId === null ? isNull(attendance.taskId) : eq(attendance.taskId, entry.expected.taskId));
  }));

  const hasFence = project.lat !== null && project.lng !== null && project.radiusM !== null;
  const hasPosition = input.lat !== undefined && input.lng !== undefined;
  const distanceM = hasFence && hasPosition ? Math.round(distanceMetres(project.lat!, project.lng!, input.lat!, input.lng!)) : null;
  const outside = distanceM !== null && distanceM > project.radiusM!;
  // Pass 11, 4.2: a fenced site with no position from the phone saves, marked "No location".
  const locationMissing = hasFence && !hasPosition;

  // Sorted by labourer so concurrent markings and wage sheets take row locks in one order.
  const values = [...input.entries]
    .sort((a, b) => (a.partyId < b.partyId ? -1 : a.partyId > b.partyId ? 1 : 0))
    .map((e) => ({
    projectId,
    partyId: e.partyId,
    date,
    status: e.status,
    otHours: e.otHours,
    taskId: e.taskId ?? null,
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    outsideGeofence: outside,
    locationMissing,
    markedBy: currentActor.id,
    markedAt: new Date(),
  }));
  // A row inserted meanwhile by someone else is only overwritten if it is still free and
  // on this project; otherwise it is not returned and the marking is refused.
  const saved = await tx
    .insert(attendance)
    .values(values)
    .onConflictDoUpdate({
      target: [attendance.partyId, attendance.date],
      set: {
        status: sql`excluded.status`,
        otHours: sql`excluded.ot_hours`,
        taskId: sql`excluded.task_id`,
        lat: sql`excluded.lat`,
        lng: sql`excluded.lng`,
        outsideGeofence: sql`excluded.outside_geofence`,
        locationMissing: sql`excluded.location_missing`,
        markedBy: sql`excluded.marked_by`,
        markedAt: sql`excluded.marked_at`,
      },
      setWhere: and(sql`${attendance.projectId} = excluded.project_id and ${attendance.wageSheetId} is null`, observedMatch),
    })
    .returning({ id: attendance.id });
  if (saved.length !== values.length) {
    // Report a competing project's mark or payroll lock before a stale observation.
    const raced = await tx.select().from(attendance)
      .where(and(eq(attendance.date, date), inArray(attendance.partyId, partyIds)))
      .orderBy(asc(attendance.partyId)).for('update');
    for (const row of raced) {
      if (row.projectId !== projectId) throw new DomainError('ATTENDANCE_CONFLICT', 409,
        `${names.get(row.partyId)!} is already marked on another project for ${date}`);
      if (row.wageSheetId) throw attendanceLocked(names.get(row.partyId)!);
    }
    if (input.entries.some(entry => entry.expected !== undefined)) throw changed();
    throw new DomainError('ATTENDANCE_CONFLICT', 409, 'Attendance for this day was changed meanwhile; reload and try again');
  }

  const entries = input.entries.map((e) => ({
    partyId: e.partyId,
    status: e.status,
    otHours: e.otHours,
    taskId: e.taskId ?? null,
    outsideGeofence: outside,
  }));
  await writeAudit(tx, {
    actor: { id: currentActor.id, role: currentActor.role },
    ...audit,
    action: 'mark',
    entity: 'attendance',
    entityId: `${projectId}/${date}`,
    before: existing.map((r) => ({ partyId: r.partyId, status: r.status, otHours: r.otHours, taskId: r.taskId })),
    after: { entries, lat: input.lat ?? null, lng: input.lng ?? null, distanceM },
  });
  return {
    projectId,
    date,
    entries,
    outsideGeofence: outside ? partyIds : [],
    distanceM,
  };
}

interface GridCell {
  status: AttendanceStatus;
  otHours: string;
  taskId: string | null;
  outsideGeofence: boolean;
  /** Pass 11, 4.2: saved at a fenced site with no position. */
  locationMissing: boolean;
  /** Held by a wage sheet: no longer editable. */
  locked: boolean;
  markedBy: string;
  markedAt: Date;
  wageSheetId?: string | null;
}

interface GridLabourer {
  partyId: string;
  name: string;
  dailyRatePaise?: number | null;
  days: Record<string, GridCell>;
}

/**
 * A project's attendance from `from` to `to` (the caller has checked access), one entry
 * per labourer (by name) with a cell per marked day. `withMoney` adds the office-only
 * fields: daily rate and the holding wage sheet. The supervisor view has neither.
 */
export async function attendanceGrid(db: DbOrTx, projectId: string, from: string, to: string, withMoney: boolean) {
  const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
  if (!project) throw projectNotFound();
  const rows = await db
    .select({
      partyId: attendance.partyId,
      name: parties.name,
      dailyRatePaise: parties.dailyRatePaise,
      date: attendance.date,
      status: attendance.status,
      otHours: attendance.otHours,
      taskId: attendance.taskId,
      outsideGeofence: attendance.outsideGeofence,
      locationMissing: attendance.locationMissing,
      markedBy: attendance.markedBy,
      markedAt: attendance.markedAt,
      wageSheetId: attendance.wageSheetId,
    })
    .from(attendance)
    .innerJoin(parties, eq(parties.id, attendance.partyId))
    .where(and(eq(attendance.projectId, projectId), between(attendance.date, from, to)))
    .orderBy(asc(parties.name), asc(attendance.partyId), asc(attendance.date));

  const labourers: GridLabourer[] = [];
  for (const r of rows) {
    let l = labourers.at(-1);
    if (l?.partyId !== r.partyId) {
      l = { partyId: r.partyId, name: r.name, ...(withMoney ? { dailyRatePaise: r.dailyRatePaise } : {}), days: {} };
      labourers.push(l);
    }
    l.days[r.date] = {
      status: r.status,
      otHours: r.otHours,
      taskId: r.taskId,
      outsideGeofence: r.outsideGeofence,
      locationMissing: r.locationMissing,
      locked: r.wageSheetId !== null,
      markedBy: r.markedBy,
      markedAt: r.markedAt,
      ...(withMoney ? { wageSheetId: r.wageSheetId } : {}),
    };
  }
  return { projectId, from, to, labourers };
}
