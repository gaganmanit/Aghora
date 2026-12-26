import type { FastifyInstance } from 'fastify';
import { and, asc, between, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ATTENDANCE_BACKDATE_DAYS,
  can,
  attendanceDaySchema,
  attendanceRangeSchema,
  dateSchema,
  distanceMetres,
  taskCreateSchema,
  taskPatchSchema,
  TRADE_LABEL,
  wageAmount,
  type Trade,
} from '@aghora/shared';
import { attachmentsOf, registerDocType, todayIst, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, projectIdsOf, requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { attendance, wageSheetLines, wageSheets } from '../db/schema/labour.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { attendanceDays, projectTasks } from '../db/schema/site.js';
import { DomainError, isUniqueViolation, conflict } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { actorAndAudit } from '../procurement/common.js';

const projectParams = z.object({ id: z.string().uuid() });
const taskParams = z.object({ id: z.string().uuid(), taskId: z.string().uuid() });
const dayParams = z.object({ id: z.string().uuid(), date: dateSchema });

const projectNotFound = () => new DomainError('PROJECT_NOT_FOUND', 404, 'Project not found');
const taskTaken = () => new DomainError('TASK_NAME_TAKEN', 409, 'This project already has a task with that name');
const taskOperator = z.string().uuid().optional();
const assertTaskOperator = (expected: string | undefined, actual: string) => {
  if (expected && expected.toLowerCase() !== actual) {
    throw conflict('TASK_OPERATOR_CHANGED');
  }
};

/** `date` minus `days` calendar days. */
function minusDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/** Whether a day is still open on site (supervisors' back-dating window), so its photo can change. */
export const dayOpen = (date: string, today = todayIst()) => date <= today && date >= minusDays(today, ATTENDANCE_BACKDATE_DAYS);

async function assertProject(db: DbOrTx, id: string) {
  const [p] = await db.select().from(projects).where(eq(projects.id, id));
  if (!p) throw projectNotFound();
  return p;
}

/**
 * Pass 12, 3.5: on a project with a live works booking, one active task per trade of its job lines,
 * named by the trade (TRADE_LABEL) with its trade set, made once: a task of that name already there
 * is kept, and given the trade if it has none. Returns how many it added.
 */
export async function ensureTradeTasks(tx: DbOrTx, projectId: string, userId: string): Promise<number> {
  const trades = await jobTradesOf(tx, projectId);
  if (trades.length === 0) return 0;
  const added = await tx
    .insert(projectTasks)
    .values(trades.map((trade) => ({ projectId, name: TRADE_LABEL[trade], trade, active: true, createdBy: userId })))
    .onConflictDoNothing({ target: [projectTasks.projectId, projectTasks.name] })
    .returning({ id: projectTasks.id });
  for (const trade of trades) {
    await tx.update(projectTasks).set({ trade }).where(and(eq(projectTasks.projectId, projectId), eq(projectTasks.name, TRADE_LABEL[trade]), isNull(projectTasks.trade)));
  }
  return added.length;
}

/** The trades of the live works job lines of a project (none for a project with no works job), in key order. */
export async function jobTradesOf(tx: DbOrTx, projectId: string): Promise<Trade[]> {
  const rows = await tx.execute<{ trade: Trade }>(sql`
    select distinct j.trade
    from job_lines j
    join bookings b on b.id = j.booking_id
    left join booking_extra_lines el on el.id = j.extra_line_id
    left join booking_extras e on e.id = el.extra_id
    where b.project_id = ${projectId} and b.stage <> 'cancelled' and (e.id is null or e.status <> 'withdrawn')
    order by j.trade`);
  return rows.rows.map((r) => r.trade);
}

/** A project's tasks with the labour days marked on each (P = 1, H = ½). */
export async function listTasks(db: DbOrTx, projectId: string) {
  return db
    .select({
      id: projectTasks.id,
      projectId: projectTasks.projectId,
      code: projectTasks.code,
      name: projectTasks.name,
      active: projectTasks.active,
      trade: projectTasks.trade,
      createdAt: projectTasks.createdAt,
      labourDays: sql<string>`(select coalesce(sum(case a.status when 'P' then 1 when 'H' then 0.5 else 0 end), 0)::numeric(10,1)::text from ${attendance} a where a.task_id = "project_tasks"."id")`,
      lastWorked: sql<string | null>`(select max(a.date)::text from ${attendance} a where a.task_id = "project_tasks"."id" and a.status <> 'A')`,
    })
    .from(projectTasks)
    .where(eq(projectTasks.projectId, projectId))
    .orderBy(asc(projectTasks.name));
}

/**
 * Direct-labour cost of a project by task over a date range: days (P + ½H), OT hours and
 * Held days use the wage sheet's rate, hours and multiplier. Fractional paise are carried
 * chronologically across the entire sheet using rounded cumulative differences, so task and
 * date slices add back to the sheet. Unheld days remain estimates at current settings, worked
 * out per labourer and task. Days with no task show under "Not tagged".
 */
export async function taskCosts(db: DbOrTx, projectId: string, from: string, to: string) {
  const rows = await db
    .select({
      date: attendance.date,
      taskId: attendance.taskId,
      taskName: projectTasks.name,
      partyId: attendance.partyId,
      rate: parties.dailyRatePaise,
      status: attendance.status,
      ot: attendance.otHours,
      sheetId: wageSheets.id,
      snapshotRate: wageSheetLines.dailyRatePaise,
      snapshotHours: wageSheets.hoursPerDay,
      snapshotMultiplier: wageSheets.otMultiplier,
    })
    .from(attendance)
    .innerJoin(parties, eq(parties.id, attendance.partyId))
    .leftJoin(projectTasks, eq(projectTasks.id, attendance.taskId))
    .leftJoin(wageSheets, and(eq(wageSheets.id, attendance.wageSheetId), eq(wageSheets.projectId, attendance.projectId)))
    .leftJoin(wageSheetLines, and(eq(wageSheetLines.sheetId, attendance.wageSheetId), eq(wageSheetLines.partyId, attendance.partyId)))
    .where(and(eq(attendance.projectId, projectId), or(
      between(attendance.date, from, to),
      // Include every held day before the selected range too, to retain the same rounding carry.
      sql`${attendance.wageSheetId} in (select a.wage_sheet_id from ${attendance} a where a.project_id = ${projectId} and a.date between ${from} and ${to} and a.wage_sheet_id is not null)`,
    )))
    .orderBy(asc(attendance.date), asc(attendance.partyId), asc(attendance.id));
  const hoursPerDay = await getSetting<number>(db, 'labour.hours_per_day');
  const otMultiplier = await getSetting<number>(db, 'labour.ot_multiplier');
  const byTask = new Map<string, { taskId: string | null; taskName: string; labourers: Set<string>; halfDays: number; otHours: number; costPaise: number }>();
  const heldTotals = new Map<string, { present: number; half: number; otTenths: number; amountPaise: number }>();
  const estimates = new Map<string, { taskKey: string; present: number; half: number; otTenths: number; rate: number }>();
  for (const r of rows) {
    const present = r.status === 'P' ? 1 : 0, half = r.status === 'H' ? 1 : 0;
    const otTenths = Math.round(Number(r.ot) * 10);
    let heldCost: number | null = null;
    if (r.sheetId && r.snapshotRate !== null && r.snapshotHours !== null && r.snapshotMultiplier !== null) {
      const sheetKey = `${r.sheetId}|${r.partyId}`;
      const previous = heldTotals.get(sheetKey) ?? { present: 0, half: 0, otTenths: 0, amountPaise: 0 };
      const next = { present: previous.present + present, half: previous.half + half, otTenths: previous.otTenths + otTenths, amountPaise: 0 };
      next.amountPaise = wageAmount({ present: next.present, half: next.half, otHours: (next.otTenths / 10).toFixed(1), dailyRatePaise: r.snapshotRate, hoursPerDay: r.snapshotHours, otMultiplier: r.snapshotMultiplier }).amountPaise;
      heldCost = next.amountPaise - previous.amountPaise;
      heldTotals.set(sheetKey, next);
    }
    if (r.date < from || r.date > to) continue;
    const key = r.taskId ?? '-';
    let t = byTask.get(key);
    if (!t) {
      t = { taskId: r.taskId, taskName: r.taskName ?? 'Not tagged', labourers: new Set(), halfDays: 0, otHours: 0, costPaise: 0 };
      byTask.set(key, t);
    }
    if (present + half > 0) t.labourers.add(r.partyId);
    t.halfDays += 2 * present + half;
    t.otHours += otTenths / 10;
    if (heldCost !== null) t.costPaise += heldCost;
    else {
      const estimateKey = `${r.partyId}|${key}`;
      const estimate = estimates.get(estimateKey) ?? { taskKey: key, present: 0, half: 0, otTenths: 0, rate: r.rate ?? 0 };
      estimate.present += present; estimate.half += half; estimate.otTenths += otTenths;
      estimates.set(estimateKey, estimate);
    }
  }
  for (const e of estimates.values()) {
    byTask.get(e.taskKey)!.costPaise += wageAmount({ present: e.present, half: e.half, otHours: (e.otTenths / 10).toFixed(1), dailyRatePaise: e.rate, hoursPerDay, otMultiplier }).amountPaise;
  }
  const tasks = [...byTask.values()]
    .map((t) => ({ taskId: t.taskId, taskName: t.taskName, labourers: t.labourers.size, days: (t.halfDays / 2).toFixed(1), otHours: t.otHours.toFixed(1), costPaise: t.costPaise }))
    .sort((a, b) => (a.taskId === null ? 1 : b.taskId === null ? -1 : b.costPaise - a.costPaise));
  return { projectId, from, to, tasks, totalPaise: tasks.reduce((s, t) => s + t.costPaise, 0) };
}

type DayDoc = WorkflowDoc;

/**
 * The attendance day (doc type attendance_day) only carries the group photo: it reads as a
 * draft while the day is within the back-dating window (photos can be added), and as posted
 * (locked) after. It takes no workflow step.
 */
registerDocType<DayDoc>('attendance_day', {
  table: attendanceDays as never,
  postsToLedger: false,
  async load(db, id) {
    const [r] = await db.select().from(attendanceDays).where(eq(attendanceDays.id, id));
    return r ? { id: r.id, status: dayOpen(r.date) ? 'draft' : 'posted', date: r.date, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async loadForUpdate(tx, id) {
    const [r] = await tx.select().from(attendanceDays).where(eq(attendanceDays.id, id)).for('update');
    return r ? { id: r.id, status: dayOpen(r.date) ? 'draft' : 'posted', date: r.date, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null } : null;
  },
  async post() {
    throw new DomainError('INVALID_TRANSITION', 409, 'An attendance day is not approved');
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

async function getDay(db: DbOrTx, projectId: string, date: string) {
  const [d] = await db.select().from(attendanceDays).where(and(eq(attendanceDays.projectId, projectId), eq(attendanceDays.date, date)));
  if (!d) return null;
  return { ...d, open: dayOpen(d.date), attachments: await attachmentsOf(db, 'attendance_day', d.id) };
}

/**
 * Project tasks (tasks.manage on their projects writes; everyone with project access reads),
 * labour cost by task (the office) and the attendance day record with its group photo
 * (attendance.mark creates it; photos go through /api/files with doc type attendance_day).
 */
export async function taskRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('tasks.manage')];
  const office = [app.authenticate, requireRole('owner', 'manager', 'accountant')];

  app.get('/api/projects/:id/tasks', { preHandler: app.authenticate }, async (req) => {
    const { id } = projectParams.parse(req.params);
    assertProjectAccess(req.user, id);
    await assertProject(app.db, id);
    // Pass 12, 3.5: a works job's trades are offered as tasks without the office typing them.
    await ensureTradeTasks(app.db, id, req.user.id);
    return listTasks(app.db, id);
  });

  app.post('/api/projects/:id/tasks', { preHandler: writers }, async (req, reply) => {
    const { id } = projectParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const { expectedOperatorId, ...input } = z.object({ expectedOperatorId: taskOperator }).passthrough().parse(req.body);
    const body = taskCreateSchema.parse(input);
    assertTaskOperator(expectedOperatorId, req.user.id);
    const { actor, audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        const p = await assertProject(tx, id);
        if (p.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
        const [t] = await tx.insert(projectTasks).values({ projectId: id, name: body.name, code: body.code ?? null, active: body.active ?? true, createdBy: actor.id }).returning();
        await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'project_tasks', entityId: t!.id, after: t });
        return t!;
      });
      return reply.status(201).send(row);
    } catch (err) {
      if (isUniqueViolation(err, 'project_tasks_name_unique')) throw taskTaken();
      throw err;
    }
  });

  app.patch('/api/projects/:id/tasks/:taskId', { preHandler: writers }, async (req) => {
    const { id, taskId } = taskParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const { expected, expectedOperatorId, ...input } = z.object({
      expectedOperatorId: taskOperator,
      expected: z.object({ name: z.string().max(150), code: z.string().max(20).nullable(), active: z.boolean() }).strict().optional(),
    }).passthrough().parse(req.body);
    const patch = taskPatchSchema.parse(input);
    assertTaskOperator(expectedOperatorId, req.user.id);
    const { actor, audit } = actorAndAudit(req);
    try {
      return await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(projectTasks).where(and(eq(projectTasks.id, taskId), eq(projectTasks.projectId, id))).for('update');
        if (!before) throw new DomainError('TASK_NOT_FOUND', 404, 'Task not found');
        if (expected && (before.name !== expected.name || before.code !== expected.code || before.active !== expected.active)) {
          throw conflict('TASK_CHANGED');
        }
        const [after] = await tx.update(projectTasks).set(patch).where(eq(projectTasks.id, taskId)).returning();
        await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'project_tasks', entityId: taskId, before, after });
        return after!;
      });
    } catch (err) {
      if (isUniqueViolation(err, 'project_tasks_name_unique')) throw taskTaken();
      throw err;
    }
  });

  app.get('/api/projects/:id/task-costs', { preHandler: office }, async (req) => {
    const { id } = projectParams.parse(req.params);
    await assertProject(app.db, id);
    const { from, to } = attendanceRangeSchema.parse(req.query);
    return taskCosts(app.db, id, from, to);
  });

  app.get('/api/projects/:id/attendance/:date/day', { preHandler: app.authenticate }, async (req) => {
    const { id, date } = dayParams.parse(req.params);
    assertProjectAccess(req.user, id);
    await assertProject(app.db, id);
    return { day: await getDay(app.db, id, date) };
  });

  /** Opens (or updates the position and note of) the day's record, so its group photo can be attached. */
  app.post('/api/projects/:id/attendance/:date/day', { preHandler: [app.authenticate, requirePermission('attendance.mark')] }, async (req) => {
    const { id, date } = dayParams.parse(req.params);
    assertProjectAccess(req.user, id);
    const { expectedOperatorId, ...input } = z.object({ expectedOperatorId: z.string().uuid().optional() }).passthrough().parse(req.body ?? {});
    if (expectedOperatorId && expectedOperatorId.toLowerCase() !== req.user.id) throw conflict('ATTENDANCE_OPERATOR_CHANGED');
    const body = attendanceDaySchema.parse(input);
    const { actor, audit } = actorAndAudit(req);
    if (date > todayIst()) throw new DomainError('FUTURE_DATE', 422, 'Attendance cannot be marked for a future date');
    if (!dayOpen(date) && req.user.role === 'supervisor') {
      throw new DomainError('BACKDATE_NOT_ALLOWED', 403, `Days more than ${ATTENDANCE_BACKDATE_DAYS} days old can only be changed by a manager or the owner`);
    }
    return app.db.transaction(async (tx) => {
      // Assignment writers lock the same user row. Recheck after waiting before changing the day.
      const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).for('share');
      if (!current?.active || current.role !== actor.role || !can(current.role, 'attendance.mark')) throw conflict('ATTENDANCE_ACCESS_CHANGED', 'ATTENDANCE_OPERATOR_CHANGED');
      assertProjectAccess({ ...req.user, role: current.role, projectIds: current.role === 'supervisor' ? await projectIdsOf(tx, actor.id) : req.user.projectIds }, id);
      const p = await assertProject(tx, id);
      const hasFence = p.geofenceLat !== null && p.geofenceLng !== null && p.geofenceRadiusM !== null;
      const hasPos = body.lat != null && body.lng != null;
      const distanceM = hasFence && hasPos ? Math.round(distanceMetres(p.geofenceLat!, p.geofenceLng!, body.lat!, body.lng!)) : null;
      const values = {
        lat: body.lat ?? null,
        lng: body.lng ?? null,
        distanceM,
        outsideGeofence: distanceM !== null && distanceM > p.geofenceRadiusM!,
        note: body.note ?? null,
        updatedAt: new Date(),
      };
      const [before] = await tx.select().from(attendanceDays).where(and(eq(attendanceDays.projectId, id), eq(attendanceDays.date, date))).for('update');
      const [after] = before
        ? await tx.update(attendanceDays).set(values).where(eq(attendanceDays.id, before.id)).returning()
        : await tx.insert(attendanceDays).values({ projectId: id, date, createdBy: actor.id, ...values }).returning();
      await writeAudit(tx, { actor, ...audit, action: before ? 'update' : 'create', entity: 'attendance_days', entityId: after!.id, before: before ?? null, after });
      return { day: await getDay(tx, id, date) };
    });
  });
}
