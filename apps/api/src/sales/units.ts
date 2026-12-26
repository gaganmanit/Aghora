import type { FastifyInstance } from 'fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { areaValuePaise, UNIT_STATUSES, unitAreaOf, unitBulkSchema, unitCreateSchema, unitPatchSchema, unitRule, type UnitCreate } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { parties, projects } from '../db/schema/masters.js';
import { bookings, units } from '../db/schema/sales.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { actorAndAudit, areaOut, notFound, officeOnly } from './common.js';

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ projectId: z.string().uuid().optional(), status: z.enum(UNIT_STATUSES).optional() });

/** 422 unless the project is an active development (units are sold only from our developments). */
export async function assertDevelopment(db: DbOrTx, projectId: string) {
  const [p] = await db.select().from(projects).where(eq(projects.id, projectId));
  if (!p) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
  if (p.type !== 'development') throw new DomainError('NOT_A_DEVELOPMENT', 422, `${p.code} is a turnkey project; units belong to development projects`);
  if (p.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, 'The project is closed');
  return p;
}

/** A unit's list price: saleable area × rate + other charges (PLC, parking, ...). */
export const unitPrice = (u: { areaSqft: string; ratePaise: number; otherChargesPaise: number }) => areaValuePaise(u.areaSqft, u.ratePaise) + u.otherChargesPaise;

export async function listUnits(db: DbOrTx, f: z.infer<typeof listQuery>) {
  const rows = await db
    .select({
      id: units.id,
      projectId: units.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      unitNo: units.unitNo,
      unitType: units.unitType,
      block: units.block,
      floor: units.floor,
      areaSqft: units.areaSqft,
      carpetAreaSqft: units.carpetAreaSqft,
      ratePaise: units.ratePaise,
      otherChargesPaise: units.otherChargesPaise,
      facing: units.facing,
      notes: units.notes,
      status: units.status,
      share: units.share,
      landownerNote: units.landownerNote,
      bookingId: units.bookingId,
      bookingNo: bookings.bookingNo,
      holdUntil: bookings.holdUntil,
      buyerName: parties.name,
      agreementValuePaise: bookings.agreementValuePaise,
      kind: units.kind,
      plotLengthFt: units.plotLengthFt,
      plotBreadthFt: units.plotBreadthFt,
      roadWidthFt: units.roadWidthFt,
      corner: units.corner,
      khasraNo: units.khasraNo,
    })
    .from(units)
    .innerJoin(projects, eq(projects.id, units.projectId))
    .leftJoin(bookings, eq(bookings.id, units.bookingId))
    .leftJoin(parties, eq(parties.id, bookings.clientPartyId))
    .where(and(f.projectId ? eq(units.projectId, f.projectId) : undefined, f.status ? eq(units.status, f.status) : undefined))
    .orderBy(asc(projects.code), sql`${units.block} nulls first`, asc(units.unitNo));
  return rows.map((r) => ({ ...r, areaSqft: areaOut(r.areaSqft)!, carpetAreaSqft: areaOut(r.carpetAreaSqft), listPricePaise: unitPrice({ areaSqft: r.areaSqft, ratePaise: r.ratePaise, otherChargesPaise: r.otherChargesPaise }) }));
}

const values = (projectId: string, u: Omit<UnitCreate, 'projectId'>, by: string) => ({
  projectId,
  unitNo: u.unitNo.toUpperCase(),
  unitType: u.unitType,
  block: u.block ?? null,
  floor: u.floor ?? null,
  // Pass 13, 2.7: a plot's area is its length × breadth (the schema has checked one is there).
  areaSqft: unitAreaOf(u)!,
  kind: u.kind,
  plotLengthFt: u.plotLengthFt ?? null,
  plotBreadthFt: u.plotBreadthFt ?? null,
  roadWidthFt: u.roadWidthFt ?? null,
  corner: u.corner,
  khasraNo: u.khasraNo?.trim() || null,
  carpetAreaSqft: u.carpetAreaSqft ?? null,
  ratePaise: u.ratePaise,
  otherChargesPaise: u.otherChargesPaise ?? 0,
  facing: u.facing ?? null,
  notes: u.notes ?? null,
  createdBy: by,
});

async function insertUnits(tx: Tx, rows: ReturnType<typeof values>[]) {
  try {
    return await tx.insert(units).values(rows).returning({ id: units.id });
  } catch (err) {
    if (isUniqueViolation(err, 'units_project_no_unique')) throw new DomainError('DUPLICATE_UNIT', 409, 'A unit with this number already exists in the project');
    throw err;
  }
}

/**
 * Unit inventory of development projects: units.manage adds (one or many) and edits units that
 * are still available; the status moves only with bookings. Office roles read.
 */
export async function unitRoutes(app: FastifyInstance): Promise<void> {
  const writers = [app.authenticate, requirePermission('units.manage')];

  app.get('/api/units', { preHandler: officeOnly(app) }, async (req) => listUnits(app.db, listQuery.parse(req.query)));

  app.post('/api/units', { preHandler: writers }, async (req, reply) => {
    const body = unitCreateSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      await assertDevelopment(tx, body.projectId);
      const [row] = await insertUnits(tx, [values(body.projectId, body, actor.id)]);
      await writeAudit(tx, { actor, ...audit, action: 'create', entity: 'units', entityId: row!.id, after: body });
      return (await listUnits(tx, { projectId: body.projectId })).find((u) => u.id === row!.id)!;
    });
    return reply.status(201).send(out);
  });

  app.post('/api/units/bulk', { preHandler: writers }, async (req, reply) => {
    const body = unitBulkSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const out = await app.db.transaction(async (tx) => {
      await assertDevelopment(tx, body.projectId);
      const rows = await insertUnits(tx, body.units.map((u) => values(body.projectId, u, actor.id)));
      await writeAudit(tx, { actor, ...audit, action: 'create_bulk', entity: 'units', entityId: body.projectId, after: { count: rows.length, units: body.units.map((u) => u.unitNo) } });
      return { created: rows.length };
    });
    return reply.status(201).send(out);
  });

  app.patch('/api/units/:id', { preHandler: writers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = unitPatchSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.select().from(units).where(eq(units.id, id)).for('update');
      if (!before) throw notFound('Unit');
      if (before.status !== 'available') throw new DomainError('UNIT_NOT_AVAILABLE', 409, 'A held, booked or sold unit cannot be edited');
      // Pass 13, 2.7: the plot rules on the unit as it will be; a plot's area follows its sides.
      const merged = { ...before, ...patch, areaSqft: patch.areaSqft };
      z.object({}).passthrough().superRefine((_, ctx) => unitRule(merged, ctx, false)).parse({});
      const area = merged.plotLengthFt && merged.plotBreadthFt ? unitAreaOf(merged) : patch.areaSqft;
      const set = { ...patch, ...(area ? { areaSqft: area } : {}), ...(patch.unitNo ? { unitNo: patch.unitNo.toUpperCase() } : {}), updatedAt: new Date() };
      try {
        await tx.update(units).set(set).where(eq(units.id, id));
      } catch (err) {
        if (isUniqueViolation(err, 'units_project_no_unique')) throw new DomainError('DUPLICATE_UNIT', 409, 'A unit with this number already exists in the project');
        throw err;
      }
      await writeAudit(tx, { actor, ...audit, action: 'update', entity: 'units', entityId: id, before, after: patch });
      return (await listUnits(tx, { projectId: before.projectId })).find((u) => u.id === id)!;
    });
  });
}
