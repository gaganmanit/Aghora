import type { FastifyInstance } from 'fastify';
import { and, asc, eq, ne, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { COMMON_ROOMS, ERROR_MESSAGES, placeCreateSchema, placePatchSchema, SITE_PLACES } from '@aghora/shared';
import { writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { projectPlaces } from '../db/schema/quality.js';
import { bookings, quotationFloors } from '../db/schema/sales.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { activeProject, idParams } from '../inventory/common.js';
import { actorAndAudit } from '../procurement/common.js';

/**
 * Pass 11, 4.4 (research QA1): one name for each place on a site. The snag and inspection forms
 * pick a place (or Other, with typed text); a picked place fills `location` with its name, so
 * every reader of `location` keeps working. Anyone on the site reads the list; quality.manage
 * (owner, manager) adds, renames, retires and fills it.
 */
const listQuery = z.object({ all: z.enum(['true', 'false']).optional() });

const placeExists = () => new DomainError('PLACE_EXISTS', 409, ERROR_MESSAGES.PLACE_EXISTS);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function listPlaces(db: DbOrTx, projectId: string, includeInactive = false) {
  return db
    .select()
    .from(projectPlaces)
    .where(and(eq(projectPlaces.projectId, projectId), includeInactive ? undefined : eq(projectPlaces.active, true)))
    .orderBy(asc(projectPlaces.sort), asc(projectPlaces.name));
}

/** The place a snag or inspection picked: on this site and in use (422 PLACE_NOT_ON_SITE). */
export async function placeOnSite(db: DbOrTx, projectId: string, placeId: string): Promise<{ id: string; name: string }> {
  const [p] = await db.select().from(projectPlaces).where(eq(projectPlaces.id, placeId));
  if (!p || p.projectId !== projectId || !p.active) throw new DomainError('PLACE_NOT_ON_SITE', 422, ERROR_MESSAGES.PLACE_NOT_ON_SITE);
  return { id: p.id, name: p.name };
}

/**
 * The floors of the project's booked quotation (the oldest booking that is not cancelled and
 * has a quotation), in quotation order.
 */
async function bookedFloors(db: DbOrTx, projectId: string): Promise<string[]> {
  const [b] = await db
    .select({ quotationId: bookings.quotationId })
    .from(bookings)
    .where(and(eq(bookings.projectId, projectId), ne(bookings.stage, 'cancelled'), isNotNull(bookings.quotationId)))
    .orderBy(asc(bookings.bookingDate), asc(bookings.bookingNo))
    .limit(1);
  if (!b?.quotationId) return [];
  const floors = await db.select({ name: quotationFloors.name }).from(quotationFloors).where(eq(quotationFloors.quotationId, b.quotationId)).orderBy(asc(quotationFloors.lineNo));
  return floors.map((f) => f.name.trim()).filter((n) => n.length >= 2);
}

/**
 * The starter list: each floor, then the common rooms under it ("Ground floor, Kitchen"), then
 * Terrace, Parking and Outside once. With no booked floors, the rooms go in without a floor.
 */
export function starterPlaces(floors: readonly string[]): Array<{ name: string; floor: string | null }> {
  const out: Array<{ name: string; floor: string | null }> = [];
  if (floors.length === 0) for (const room of COMMON_ROOMS) out.push({ name: room, floor: null });
  for (const floor of floors) {
    out.push({ name: floor, floor });
    for (const room of COMMON_ROOMS) out.push({ name: `${floor}, ${room}`, floor });
  }
  for (const place of SITE_PLACES) out.push({ name: place, floor: null });
  return out;
}

async function fillPlaces(tx: Tx, projectId: string, userId: string): Promise<number> {
  const existing = await listPlaces(tx, projectId, true);
  const taken = new Set(existing.map((p) => p.name.trim().toLowerCase()));
  let sort = existing.reduce((m, p) => Math.max(m, p.sort), 0);
  const rows = starterPlaces(await bookedFloors(tx, projectId))
    .filter((p) => !taken.has(p.name.toLowerCase()))
    .map((p) => ({ ...p, projectId, sort: (sort += 10), createdBy: userId }));
  if (rows.length === 0) return 0;
  const added = await tx.insert(projectPlaces).values(rows).onConflictDoNothing().returning({ id: projectPlaces.id });
  return added.length;
}

export async function placeRoutes(app: FastifyInstance): Promise<void> {
  const managers = [app.authenticate, requirePermission('quality.manage')];

  app.get('/api/projects/:id/places', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    assertProjectAccess(req.user, id);
    return listPlaces(app.db, id, listQuery.parse(req.query).all === 'true');
  });

  app.post('/api/projects/:id/places', { preHandler: managers }, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = placeCreateSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    try {
      const row = await app.db.transaction(async (tx) => {
        await activeProject(tx, id, req.user);
        const others = await listPlaces(tx, id, true);
        if (others.some((p) => sameName(p.name, body.name))) throw placeExists();
        const sort = body.sort ?? others.reduce((m, p) => Math.max(m, p.sort), 0) + 10;
        const [p] = await tx.insert(projectPlaces).values({ projectId: id, name: body.name, floor: body.floor ?? null, sort, createdBy: req.user.id }).returning();
        await writeAudit(tx, { actor: req.user, ...audit, action: 'create', entity: 'project_places', entityId: p!.id, after: p });
        return p!;
      });
      return reply.status(201).send(row);
    } catch (err) {
      if (isUniqueViolation(err, 'project_places_name_unique')) throw placeExists();
      throw err;
    }
  });

  app.patch('/api/places/:id', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = placePatchSchema.parse(req.body);
    const { audit } = actorAndAudit(req);
    try {
      return await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(projectPlaces).where(eq(projectPlaces.id, id)).for('update');
        if (!before) throw new DomainError('PLACE_NOT_FOUND', 404, ERROR_MESSAGES.PLACE_NOT_FOUND);
        assertProjectAccess(req.user, before.projectId);
        const [after] = await tx.update(projectPlaces).set(patch).where(eq(projectPlaces.id, id)).returning();
        await writeAudit(tx, { actor: req.user, ...audit, action: 'update', entity: 'project_places', entityId: id, before, after });
        return after!;
      });
    } catch (err) {
      if (isUniqueViolation(err, 'project_places_name_unique')) throw placeExists();
      throw err;
    }
  });

  app.post('/api/projects/:id/places/fill', { preHandler: managers }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { audit } = actorAndAudit(req);
    return app.db.transaction(async (tx) => {
      await activeProject(tx, id, req.user);
      const added = await fillPlaces(tx, id, req.user.id);
      if (added > 0) await writeAudit(tx, { actor: req.user, ...audit, action: 'fill', entity: 'project_places', entityId: id, after: { added } });
      return { added, places: await listPlaces(tx, id) };
    });
  });
}
