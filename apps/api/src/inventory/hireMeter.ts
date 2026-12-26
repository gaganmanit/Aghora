import type { FastifyInstance } from 'fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, hireMeterSchema, type HireMeterInput } from '@aghora/shared';
import { todayIst, registerDocType, type WorkflowDoc } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { attachments } from '../db/schema/files.js';
import { users } from '../db/schema/identity.js';
import { equipmentHires, hireMeterLogs } from '../db/schema/inventory.js';
import { conflict, DomainError, isUniqueViolation } from '../errors.js';
import { actorAndAudit, type AuditInfo } from '../procurement/common.js';
import { lockRequest, requestFingerprint } from '../site/requestIds.js';

/**
 * Pass 13, 1.4: the site's daily reading on a hire by the hour (meter start and end, two
 * photos) or by the trip (trips, one photo). One reading per hire per day (METER_DAY_RECORDED);
 * a repeated send with the same request id returns the first. Readings carry no rate or money,
 * so the supervisor sees them all; the office reads the charge and the bill check on the hire.
 */
export const METER_DOC = 'hire_meter_log';
const idParams = z.object({ id: z.string().uuid().transform((id) => id.toLowerCase()) });

const photosNeeded = (r: { trips: number | null }) => (r.trips === null ? 2 : 1);
const photoCount = (db: DbOrTx, id: string) =>
  db
    .select({ n: sql<number>`count(*)::int` })
    .from(attachments)
    .where(and(eq(attachments.docType, METER_DOC), eq(attachments.docId, id)))
    .then((r) => r[0]?.n ?? 0);

/**
 * The reading takes photos while it has fewer than it needs (it reads as a draft), and is
 * closed once they are in. It has no workflow step.
 */
async function meterDoc(db: DbOrTx, id: string, lock: boolean): Promise<WorkflowDoc | null> {
  const q = db
    .select({ id: hireMeterLogs.id, date: hireMeterLogs.date, trips: hireMeterLogs.trips, createdBy: hireMeterLogs.createdBy, projectId: equipmentHires.projectId })
    .from(hireMeterLogs)
    .innerJoin(equipmentHires, eq(equipmentHires.id, hireMeterLogs.hireId))
    .where(eq(hireMeterLogs.id, id));
  const [r] = lock ? await q.for('update', { of: hireMeterLogs }) : await q;
  if (!r) return null;
  const full = (await photoCount(db, r.id)) >= photosNeeded(r);
  return { id: r.id, status: full ? 'posted' : 'draft', date: r.date, projectId: r.projectId, createdBy: r.createdBy, journalEntryId: null };
}

registerDocType(METER_DOC, {
  table: hireMeterLogs as never,
  postsToLedger: false,
  load: (db, id) => meterDoc(db, id, false),
  loadForUpdate: (tx, id) => meterDoc(tx, id, true),
  async post() {
    throw new DomainError('INVALID_TRANSITION', 409, 'A meter reading is not approved');
  },
  canRead: () => true,
  async listByStatus() {
    return [];
  },
});

type LogRow = typeof hireMeterLogs.$inferSelect & { createdByName?: string | null };
const tenths = (v: string | null) => (v === null ? null : Number(v).toFixed(1));

async function logView(db: DbOrTx, r: LogRow) {
  const count = await photoCount(db, r.id);
  return {
    id: r.id,
    hireId: r.hireId,
    date: r.date,
    meterStart: tenths(r.meterStart),
    meterEnd: tenths(r.meterEnd),
    hours: r.meterStart === null || r.meterEnd === null ? null : (Number(r.meterEnd) - Number(r.meterStart)).toFixed(1),
    trips: r.trips,
    idleHours: tenths(r.idleHours),
    note: r.note,
    photosNeeded: photosNeeded(r),
    photoCount: count,
    createdBy: r.createdBy,
    createdByName: r.createdByName ?? null,
    createdAt: r.createdAt,
  };
}

/** Records a day's reading on a hire by the hour or trip, on a site the user is on. */
export async function recordReading(tx: Tx, hireId: string, input: HireMeterInput, user: AuthUser, audit: AuditInfo = {}) {
  const { requestId, ...body } = input;
  const [hire] = await tx.select().from(equipmentHires).where(eq(equipmentHires.id, hireId)).for('share');
  if (!hire) throw new DomainError('HIRE_NOT_FOUND', 404, 'Hire not found');
  assertProjectAccess(user, hire.projectId);
  let fingerprint: string | null = null;
  if (requestId) {
    fingerprint = requestFingerprint(user.id, { hireId, ...body });
    await lockRequest(tx, 'hire_meter_request', user.id, requestId);
    const [seen] = await tx.select().from(hireMeterLogs).where(and(eq(hireMeterLogs.createdBy, user.id), eq(hireMeterLogs.requestId, requestId)));
    if (seen) {
      if (seen.requestFingerprint !== fingerprint) throw conflict('HIRE_METER_REQUEST_CHANGED');
      return { ...(await logView(tx, seen)), replayed: true as const };
    }
  }
  const metered = body.meterStart != null;
  // A hire by the hour takes the meter, by the trip the trips, by the day or month neither. A hire
  // the site recorded without a rate takes either: the office's rate decides what counts.
  const fits = hire.ratePer === null || (hire.ratePer === 'hour' && metered) || (hire.ratePer === 'trip' && !metered);
  if (!fits) throw new DomainError('METER_READING_KIND', 422, ERROR_MESSAGES.METER_READING_KIND);
  if (metered && Number(body.meterEnd) < Number(body.meterStart)) throw new DomainError('METER_END_BELOW_START', 422, ERROR_MESSAGES.METER_END_BELOW_START);
  if (body.date < hire.onHire || body.date > todayIst() || (hire.offHire !== null && body.date > hire.offHire)) {
    throw new DomainError('METER_DATE_OUTSIDE', 422, ERROR_MESSAGES.METER_DATE_OUTSIDE);
  }
  const [taken] = await tx.select({ id: hireMeterLogs.id }).from(hireMeterLogs).where(and(eq(hireMeterLogs.hireId, hireId), eq(hireMeterLogs.date, body.date)));
  if (taken) throw conflict('METER_DAY_RECORDED');
  let row: LogRow | undefined;
  try {
    [row] = await tx
      .insert(hireMeterLogs)
      .values({
        hireId,
        date: body.date,
        meterStart: metered ? body.meterStart! : null,
        meterEnd: metered ? body.meterEnd! : null,
        trips: metered ? null : body.trips!,
        idleHours: body.idleHours ?? null,
        note: body.note ?? null,
        requestId: requestId ?? null,
        requestFingerprint: fingerprint,
        createdBy: user.id,
      })
      .returning();
  } catch (err) {
    if (isUniqueViolation(err, 'hire_meter_logs_day_unique')) throw conflict('METER_DAY_RECORDED');
    throw err;
  }
  const after = await logView(tx, row!);
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'create', entity: 'hire_meter_logs', entityId: row!.id, after });
  return { ...after, replayed: false as const };
}

export async function hireMeterRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/equipment-hires/:id/meter', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = idParams.parse(req.params);
    const [hire] = await app.db.select({ projectId: equipmentHires.projectId }).from(equipmentHires).where(eq(equipmentHires.id, id));
    if (!hire) throw new DomainError('HIRE_NOT_FOUND', 404, 'Hire not found');
    assertProjectAccess(req.user, hire.projectId);
    const rows = await app.db
      .select({ log: hireMeterLogs, createdByName: users.name })
      .from(hireMeterLogs)
      .innerJoin(users, eq(users.id, hireMeterLogs.createdBy))
      .where(eq(hireMeterLogs.hireId, id))
      .orderBy(asc(hireMeterLogs.date));
    return Promise.all(rows.map((r) => logView(app.db, { ...r.log, createdByName: r.createdByName })));
  });

  // The site records readings (the same people who write the daily report).
  app.post('/api/equipment-hires/:id/meter', { preHandler: [app.authenticate, requirePermission('dpr.create')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = hireMeterSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const saved = await app.db.transaction((tx) => recordReading(tx, id, body, req.user, audit));
    return reply.status(saved.replayed ? 200 : 201).send(saved);
  });
}
