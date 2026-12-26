import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, hireBillLinkSchema, hireCreateSchema, hireOffSchema, hirePatchSchema, qtyToMilli, type HireCreate, type HirePatch, type HireRatePer } from '@aghora/shared';
import { registerEscalationSource } from '../alerts/escalations.js';
import { rupeesText } from '../alerts/text.js';
import { todayIst } from '../approvals/workflow.js';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requireRole, type AuthUser } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { purchaseBills } from '../db/schema/bills.js';
import { equipmentHireBills, equipmentHires, hireMeterLogs } from '../db/schema/inventory.js';
import { parties, projects } from '../db/schema/masters.js';
import { conflict, DomainError } from '../errors.js';
import { ifMatchRevision, nextRevision, revisionChanged } from '../db/revision.js';
import { actorAndAudit, qtyOut, type AuditInfo } from '../procurement/common.js';

const idParams = z.object({ id: z.string().uuid() });
const linkParams = z.object({ id: z.string().uuid(), linkId: z.string().uuid() });
const listQuery = z.object({ projectId: z.string().uuid().optional() });

const DAY_MS = 86_400_000;

/** Days from `from` to `to`, both counted (0 when `to` is before `from`). */
function daysInclusive(from: string, to: string): number {
  const n = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  return Math.max(0, n);
}

/** A whole-paise share, half up: numerator / denominator. */
function roundDiv(numerator: bigint, denominator: bigint): number {
  return Number((2n * numerator + denominator) / (2n * denominator));
}

/**
 * The expected hire charge up to `asOf` (or the off-hire date): days on hire counted inclusive,
 * `(offHire ?? asOf) − onHire + 1`. A day rate is days × rate × qty; a month rate is charged by
 * the day with a month as 30 days, rounded to the paisa.
 */
export function hireCharge(
  h: { onHire: string; offHire: string | null; ratePaise: number; ratePer: HireRatePer; qty: string },
  asOf: string,
  used: MeterUse = NO_USE,
): number {
  // Pass 13, 1.4: by the hour, the hours on the meter readings × rate; by the trip, trips × rate.
  // The quantity is not multiplied in: each reading is one machine's (two machines are two hires).
  if (h.ratePer === 'hour') return roundDiv(used.hoursTenths * BigInt(h.ratePaise), 10n);
  if (h.ratePer === 'trip') return used.trips * h.ratePaise;
  const days = BigInt(daysInclusive(h.onHire, h.offHire ?? asOf));
  const value = days * BigInt(h.ratePaise) * qtyToMilli(h.qty);
  return roundDiv(value, h.ratePer === 'day' ? 1000n : 30_000n);
}

/** Pass 13, 1.4: what a hire's meter readings add up to: hours in tenths, and trips. */
export interface MeterUse { hoursTenths: bigint; trips: number }
const NO_USE: MeterUse = { hoursTenths: 0n, trips: 0 };
const tenthsText = (t: bigint) => {
  const neg = t < 0n, a = neg ? -t : t;
  return `${neg ? '-' : ''}${(a / 10n).toLocaleString('en-IN')}.${a % 10n}`;
};
const hoursText = (t: bigint) => tenthsText(t).replace(/\.0$/, '');

/**
 * Pass 13, 1.4: a bill linked to a hire by the hour or trip read against the readings, as
 * "1.5 hours more than recorded (₹1,650)". The billed units are the billed amount at the hire's rate.
 */
function billCheckText(ratePer: HireRatePer, ratePaise: number, differencePaise: number): string {
  if (differencePaise === 0) return 'Matches the readings';
  const side = differencePaise > 0 ? 'more' : 'less';
  const abs = Math.abs(differencePaise);
  if (ratePer === 'hour') {
    const tenths = BigInt(roundDiv(BigInt(abs) * 10n, BigInt(ratePaise)));
    return `${hoursText(tenths)} ${tenths === 10n ? 'hour' : 'hours'} ${side} than recorded (${rupeesText(abs)})`;
  }
  const trips = abs / ratePaise;
  const n = Number.isInteger(trips) ? String(trips) : trips.toFixed(1);
  return `${n} ${n === '1' ? 'trip' : 'trips'} ${side} than recorded (${rupeesText(abs)})`;
}

interface HireBillRow { id: string; purchaseBillId: string; billNo: string; billDate: string; amountPaise: number }
type HireRow = typeof equipmentHires.$inferSelect & { projectCode: string; partyName: string; bills: HireBillRow[]; used: MeterUse };

function view(h: HireRow, asOf: string) {
  const rated = h.ratePaise !== null && h.ratePer !== null;
  const chargePaise = rated ? hireCharge({ ...h, ratePaise: h.ratePaise!, ratePer: h.ratePer! }, asOf, h.used) : null;
  const billedPaise = h.bills.reduce((a, b) => a + b.amountPaise, 0);
  const metered = h.ratePer === 'hour' || h.ratePer === 'trip';
  return {
    id: h.id,
    projectId: h.projectId,
    projectCode: h.projectCode,
    partyId: h.partyId,
    partyName: h.partyName,
    description: h.description,
    qty: qtyOut(h.qty)!,
    ratePaise: h.ratePaise,
    ratePer: h.ratePer,
    onHire: h.onHire,
    offHire: h.offHire,
    /** Pass 10, 3.2: when the hire is expected back. */
    expectedOffHire: h.expectedOffHire,
    note: h.note,
    daysOnHire: daysInclusive(h.onHire, h.offHire ?? asOf),
    /** No charge until the office enters the rate. */
    chargePaise,
    rateMissing: !rated,
    /** Pass 8, 3.3: approved bills linked to the hire, and what they bill against the expected charge. */
    bills: h.bills,
    billedPaise,
    differencePaise: chargePaise === null ? null : billedPaise - chargePaise,
    /** Pass 13, 1.4: the readings on a hire by the hour or trip (the site sees these, never the rate). */
    /** Which reading the site takes: the meter (by the hour), trips, either (no rate yet), or none (by the day or month). */
    meterKind: h.ratePer === 'hour' ? 'hour' : h.ratePer === 'trip' ? 'trip' : h.ratePer === null ? 'either' : null,
    hoursRecorded: h.ratePer === 'hour' ? tenthsText(h.used.hoursTenths) : null,
    tripsRecorded: h.ratePer === 'trip' ? h.used.trips : null,
    billCheck: metered && chargePaise !== null && h.bills.length > 0 ? billCheckText(h.ratePer!, h.ratePaise!, billedPaise - chargePaise) : null,
    createdAt: h.createdAt,
    updatedAt: h.updatedAt,
  };
}
type HireView = ReturnType<typeof view>;

/** Supervisors record and close hires but never see what they cost. */
function forUser(user: AuthUser, h: HireView) {
  if (user.role !== 'supervisor') return h;
  const { ratePaise: _rate, ratePer: _per, chargePaise: _charge, rateMissing: _missing, bills: _bills, billedPaise: _billed, differencePaise: _difference, billCheck: _check, ...rest } = h;
  return rest;
}

const columns = { hire: equipmentHires, projectCode: projects.code, partyName: parties.name };

async function loadHires(db: DbOrTx, where: SQL | undefined): Promise<HireRow[]> {
  const rows = await db
    .select(columns)
    .from(equipmentHires)
    .innerJoin(projects, eq(projects.id, equipmentHires.projectId))
    .innerJoin(parties, eq(parties.id, equipmentHires.partyId))
    .where(where)
    .orderBy(asc(projects.code), desc(equipmentHires.onHire), asc(equipmentHires.description));
  const ids = rows.map((r) => r.hire.id);
  const links = ids.length
    ? await db
        .select({ id: equipmentHireBills.id, hireId: equipmentHireBills.hireId, purchaseBillId: equipmentHireBills.purchaseBillId, billNo: purchaseBills.billNo, billDate: purchaseBills.billDate, amountPaise: equipmentHireBills.amountPaise })
        .from(equipmentHireBills)
        .innerJoin(purchaseBills, eq(purchaseBills.id, equipmentHireBills.purchaseBillId))
        .where(and(inArray(equipmentHireBills.hireId, ids), eq(purchaseBills.status, 'posted')))
        .orderBy(asc(purchaseBills.billDate), asc(equipmentHireBills.createdAt))
    : [];
  const uses = ids.length
    ? await db
        .select({
          hireId: hireMeterLogs.hireId,
          tenths: sql<string>`coalesce(sum((${hireMeterLogs.meterEnd} - ${hireMeterLogs.meterStart}) * 10), 0)::bigint::text`,
          trips: sql<number>`coalesce(sum(${hireMeterLogs.trips}), 0)::int`,
        })
        .from(hireMeterLogs)
        .where(inArray(hireMeterLogs.hireId, ids))
        .groupBy(hireMeterLogs.hireId)
    : [];
  return rows.map((r) => {
    const u = uses.find((x) => x.hireId === r.hire.id);
    return {
      ...r.hire,
      projectCode: r.projectCode,
      partyName: r.partyName,
      bills: links.filter((l) => l.hireId === r.hire.id).map(({ hireId: _hire, ...l }) => l),
      used: u ? { hoursTenths: BigInt(u.tenths), trips: u.trips } : NO_USE,
    };
  });
}

/**
 * Links part of a posted bill to a hire (Pass 8, 3.3): the bill must be of the hire's supplier and
 * site (HIRE_BILL_PARTY), and the links on a bill cannot add up to more than its taxable value
 * (HIRE_BILL_OVER). The bill row is locked, so two links to one bill queue up.
 */
export async function linkHireBill(tx: Tx, hireId: string, input: { purchaseBillId: string; amountPaise: number }, user: AuthUser, audit: AuditInfo = {}) {
  const [hire] = await tx.select().from(equipmentHires).where(eq(equipmentHires.id, hireId)).for('update');
  if (!hire) throw new DomainError('HIRE_NOT_FOUND', 404, 'Hire not found');
  const [bill] = await tx
    .select({ id: purchaseBills.id, partyId: purchaseBills.partyId, projectId: purchaseBills.projectId, status: purchaseBills.status, taxablePaise: purchaseBills.taxablePaise })
    .from(purchaseBills)
    .where(eq(purchaseBills.id, input.purchaseBillId))
    .orderBy(asc(purchaseBills.id))
    .for('update');
  if (!bill || bill.status !== 'posted' || bill.partyId !== hire.partyId || bill.projectId !== hire.projectId) {
    throw new DomainError('HIRE_BILL_PARTY', 422, ERROR_MESSAGES.HIRE_BILL_PARTY);
  }
  const [linked] = await tx
    .select({ paise: sql<number>`coalesce(sum(${equipmentHireBills.amountPaise}), 0)::bigint`.mapWith(Number), mine: sql<number>`count(*) filter (where ${equipmentHireBills.hireId} = ${hireId})::int` })
    .from(equipmentHireBills)
    .where(eq(equipmentHireBills.purchaseBillId, bill.id));
  if ((linked?.mine ?? 0) > 0) throw new DomainError('HIRE_BILL_LINKED', 409, ERROR_MESSAGES.HIRE_BILL_LINKED);
  const left = Math.max(0, (bill.taxablePaise ?? 0) - (linked?.paise ?? 0));
  if (input.amountPaise > left) throw new DomainError('HIRE_BILL_OVER', 422, ERROR_MESSAGES.HIRE_BILL_OVER(rupeesText(left)));
  const [row] = await tx.insert(equipmentHireBills).values({ hireId, purchaseBillId: bill.id, amountPaise: input.amountPaise, createdBy: user.id }).returning();
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'link_bill', entity: 'equipment_hire_bills', entityId: row!.id, after: row });
  return row!;
}

/** Removes a hire's link to a bill, with an audit row. */
export async function unlinkHireBill(tx: Tx, hireId: string, linkId: string, user: AuthUser, audit: AuditInfo = {}) {
  const [row] = await tx.delete(equipmentHireBills).where(and(eq(equipmentHireBills.id, linkId), eq(equipmentHireBills.hireId, hireId))).returning();
  if (!row) throw new DomainError('HIRE_BILL_NOT_FOUND', 404, 'That bill is not linked to this hire.');
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'unlink_bill', entity: 'equipment_hire_bills', entityId: row.id, before: row });
}

async function getHire(db: DbOrTx, id: string) {
  const [h] = await loadHires(db, eq(equipmentHires.id, id));
  if (!h) throw new DomainError('HIRE_NOT_FOUND', 404, 'Hire not found');
  return h;
}

/** Pass 10, 3.2: the expected return date is never before the hire began (HIRE_EXPECTED_BEFORE_ON). */
function assertExpectedAfterOn(onHire: string, expected: string | null): void {
  if (expected !== null && expected < onHire) throw new DomainError('HIRE_EXPECTED_BEFORE_ON', 422, ERROR_MESSAGES.HIRE_EXPECTED_BEFORE_ON(onHire));
}

/**
 * Pass 10, 3.2: hires on a site with no off-hire date, oldest first: what, from whom, how many,
 * since when, when expected back, and the days past that date on `today` (0 when not yet due or
 * no date is given). No rate or charge, so the site, the close check and the handover page can
 * all show it.
 */
export async function openHires(db: DbOrTx, projectId: string, today: string = todayIst()) {
  const rows = await db
    .select({ id: equipmentHires.id, description: equipmentHires.description, partyName: parties.name, qty: equipmentHires.qty, onHire: equipmentHires.onHire, expectedOffHire: equipmentHires.expectedOffHire })
    .from(equipmentHires)
    .innerJoin(parties, eq(parties.id, equipmentHires.partyId))
    .where(and(eq(equipmentHires.projectId, projectId), isNull(equipmentHires.offHire)))
    .orderBy(asc(equipmentHires.onHire), asc(equipmentHires.description));
  return rows.map((r) => ({
    ...r,
    qty: qtyOut(r.qty)!,
    daysOver: r.expectedOffHire && r.expectedOffHire < today ? daysInclusive(r.expectedOffHire, today) - 1 : 0,
  }));
}
export type OpenHire = Awaited<ReturnType<typeof openHires>>[number];

/** Midnight IST at the start of a YYYY-MM-DD date. */
const startOfIstDay = (date: string) => new Date(Date.parse(`${date}T00:00:00+05:30`));
const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

/**
 * Pass 10, 3.2: source hire_overdue. A hire with no off-hire date whose expected return date has
 * passed, from the start of the next day (IST). It names no rate or money, so it carries the
 * project and the site's supervisor sees it. Recording off hire, or a later expected date, clears it.
 */
registerEscalationSource('hire_overdue', {
  label: 'Hire past its return date',
  async list(db, _rule, now) {
    const today = todayIst(now);
    const rows = await db
      .select({ id: equipmentHires.id, description: equipmentHires.description, expected: equipmentHires.expectedOffHire, projectId: equipmentHires.projectId, projectCode: projects.code })
      .from(equipmentHires)
      .innerJoin(projects, eq(projects.id, equipmentHires.projectId))
      .where(and(isNull(equipmentHires.offHire), isNotNull(equipmentHires.expectedOffHire), lt(equipmentHires.expectedOffHire, today)));
    return rows.map((h) => {
      const over = daysInclusive(h.expected!, today) - 1;
      return {
        entityType: 'equipment_hire',
        entityId: h.id,
        title: `Hire past its return date: ${h.description}, ${h.projectCode}, ${over} ${over === 1 ? 'day' : 'days'} over`,
        link: '/assets/hired',
        projectId: h.projectId,
        since: startOfIstDay(nextDay(h.expected!)),
      };
    });
  },
});

/**
 * Records machinery or shuttering hired for a site: an active project the user is on, an active
 * supplier, dated up to today. A supervisor gives no rate (HIRE_RATE_BY_OFFICE): the office
 * enters it later, and no charge is worked out until then.
 */
export async function createHire(tx: Tx, input: HireCreate, user: AuthUser, audit: AuditInfo = {}) {
  assertProjectAccess(user, input.projectId);
  if (user.role === 'supervisor' && (input.ratePaise != null || input.ratePer != null)) {
    throw new DomainError('HIRE_RATE_BY_OFFICE', 422, ERROR_MESSAGES.HIRE_RATE_BY_OFFICE);
  }
  const [project] = await tx.select({ status: projects.status }).from(projects).where(eq(projects.id, input.projectId));
  if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  const [party] = await tx.select({ type: parties.type, active: parties.active }).from(parties).where(eq(parties.id, input.partyId));
  if (!party || party.type !== 'vendor' || !party.active) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Choose an active supplier');
  if (input.onHire > todayIst()) throw new DomainError('HIRE_FUTURE_DATE', 422, ERROR_MESSAGES.HIRE_FUTURE_DATE);
  assertExpectedAfterOn(input.onHire, input.expectedOffHire ?? null);
  const [row] = await tx
    .insert(equipmentHires)
    .values({
      projectId: input.projectId,
      partyId: input.partyId,
      description: input.description,
      qty: input.qty,
      ratePaise: input.ratePaise ?? null,
      ratePer: input.ratePer ?? null,
      onHire: input.onHire,
      expectedOffHire: input.expectedOffHire ?? null,
      note: input.note ?? null,
      createdBy: user.id,
    })
    .returning({ id: equipmentHires.id });
  const after = view(await getHire(tx, row!.id), todayIst());
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'create', entity: 'equipment_hires', entityId: row!.id, after });
  return after;
}

/** Marks a hire off: once only (HIRE_ALREADY_OFF), not before it came on hire (HIRE_OFF_BEFORE_ON) and not after today. */
export async function offHire(tx: Tx, id: string, date: string, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(equipmentHires).where(eq(equipmentHires.id, id)).for('update');
  if (!locked) throw new DomainError('HIRE_NOT_FOUND', 404, 'Hire not found');
  assertProjectAccess(user, locked.projectId);
  if (locked.offHire) throw new DomainError('HIRE_ALREADY_OFF', 409, ERROR_MESSAGES.HIRE_ALREADY_OFF(locked.offHire));
  if (date < locked.onHire) throw new DomainError('HIRE_OFF_BEFORE_ON', 422, ERROR_MESSAGES.HIRE_OFF_BEFORE_ON(locked.onHire));
  if (date > todayIst()) throw new DomainError('HIRE_FUTURE_DATE', 422, ERROR_MESSAGES.HIRE_FUTURE_DATE);
  await tx.update(equipmentHires).set({ offHire: date, updatedAt: nextRevision(equipmentHires.updatedAt) }).where(eq(equipmentHires.id, id));
  const after = view(await getHire(tx, id), todayIst());
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action: 'off_hire', entity: 'equipment_hires', entityId: id, before: { offHire: null }, after: { offHire: date } });
  return after;
}

/**
 * Corrects a hire (owner or manager): enters or changes the rate, the dates, quantity or
 * description, or undoes an off-hire (`offHire: null`). The screen's saved version must still
 * be current (HIRE_CHANGED); the dates follow the same rules as recording (not after today, off
 * not before on); a rate needs its basis. Each correction is in the audit log with the reason.
 */
export async function correctHire(tx: Tx, id: string, patch: HirePatch, revision: string | undefined, user: AuthUser, audit: AuditInfo = {}) {
  const [locked] = await tx.select().from(equipmentHires).where(eq(equipmentHires.id, id)).for('update');
  if (!locked) throw new DomainError('HIRE_NOT_FOUND', 404, 'Hire not found');
  assertProjectAccess(user, locked.projectId);
  if (revisionChanged(revision, locked.updatedAt)) throw conflict('HIRE_CHANGED');
  const { reason, ...change } = patch;
  const next = { ...locked, ...change };
  const today = todayIst();
  if (next.onHire > today || (next.offHire !== null && next.offHire > today)) throw new DomainError('HIRE_FUTURE_DATE', 422, ERROR_MESSAGES.HIRE_FUTURE_DATE);
  if (next.offHire !== null && next.offHire < next.onHire) throw new DomainError('HIRE_OFF_BEFORE_ON', 422, ERROR_MESSAGES.HIRE_OFF_BEFORE_ON(next.onHire));
  if (next.ratePaise !== null && next.ratePer === null) throw new DomainError('HIRE_RATE_BASIS', 422, ERROR_MESSAGES.HIRE_RATE_BASIS);
  assertExpectedAfterOn(next.onHire, next.expectedOffHire);
  const fields = Object.keys(change) as Array<keyof typeof change>;
  const before = Object.fromEntries(fields.map((k) => [k, locked[k]]));
  await tx.update(equipmentHires).set({ ...change, updatedAt: nextRevision(equipmentHires.updatedAt) }).where(eq(equipmentHires.id, id));
  const after = view(await getHire(tx, id), today);
  const action = change.offHire === null && locked.offHire !== null && fields.length === 1 ? 'undo_off_hire' : 'correct';
  await writeAudit(tx, { actor: { id: user.id, role: user.role }, ...audit, action, entity: 'equipment_hires', entityId: id, before, after: { ...Object.fromEntries(fields.map((k) => [k, next[k]])), reason } });
  return after;
}

/**
 * Hired equipment: every role records a hire and marks it off on its sites (supervisors on
 * theirs, without a rate). The office sees the rate, days on hire and the expected charge;
 * supervisors see the days only. The owner or a manager corrects a hire or undoes an off-hire.
 */
export async function hireRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/equipment-hires', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const q = listQuery.parse(req.query);
    if (q.projectId) assertProjectAccess(req.user, q.projectId);
    const sup = req.user.role === 'supervisor';
    if (sup && req.user.projectIds.length === 0) return [];
    const rows = await loadHires(
      app.db,
      and(q.projectId ? eq(equipmentHires.projectId, q.projectId) : undefined, sup ? inArray(equipmentHires.projectId, req.user.projectIds) : undefined),
    );
    const today = todayIst();
    return rows.map((h) => forUser(req.user, view(h, today)));
  });

  /** Suppliers a hire can be from (supervisors cannot read the party master). */
  app.get('/api/equipment-hires/suppliers', { preHandler: app.authenticate }, async () =>
    app.db
      .select({ id: parties.id, name: parties.name })
      .from(parties)
      .where(and(eq(parties.type, 'vendor'), eq(parties.active, true)))
      .orderBy(asc(parties.name)),
  );

  app.post('/api/equipment-hires', { preHandler: app.authenticate }, async (req, reply) => {
    const body = hireCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const created = await app.db.transaction((tx) => createHire(tx, body, req.user, audit));
    return reply.status(201).send(forUser(req.user, created));
  });

  /** Pass 8, 3.3: the office links a posted bill of the hire's supplier and site to the hire. */
  app.post('/api/equipment-hires/:id/bills', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = hireBillLinkSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    return reply.status(201).send(await app.db.transaction((tx) => linkHireBill(tx, id, body, req.user, audit)));
  });

  app.delete('/api/equipment-hires/:id/bills/:linkId', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const { id, linkId } = linkParams.parse(req.params);
    const { audit } = actorAndAudit(req);
    await app.db.transaction((tx) => unlinkHireBill(tx, id, linkId, req.user, audit));
    return { ok: true };
  });

  app.patch('/api/equipment-hires/:id', { preHandler: [app.authenticate, requireRole('owner', 'manager')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = hirePatchSchema.parse(req.body);
    const header = req.headers['if-match'];
    const revision = header === undefined ? undefined : ifMatchRevision.parse(header);
    const { audit } = actorAndAudit(req);
    return app.db.transaction((tx) => correctHire(tx, id, body, revision, req.user, audit));
  });

  app.post('/api/equipment-hires/:id/off-hire', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = hireOffSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    const saved = await app.db.transaction((tx) => offHire(tx, id, body.offHire, req.user, audit));
    return forUser(req.user, saved);
  });
}
