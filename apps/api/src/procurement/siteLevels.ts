import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, itemSiteLevelSchema } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { assertProjectAccess, requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { projects } from '../db/schema/masters.js';
import { itemSiteLevels, items } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { qtyOut } from './common.js';

/**
 * Pass 13, 1.3: a reorder level per site. The office sets a site's own level (and, if it likes,
 * how much to order); where a site has none, the item's own level applies. A level of 0 means
 * the site never runs low on that item. The low-stock read and the stock balances read
 * (procurement/stock.ts) take the site's level first.
 */
const uuid = z.string().uuid().transform((id) => id.toLowerCase());
const params = z.object({ id: uuid, itemId: uuid });
const notFound = () => new DomainError('STOCK_LEVEL_NOT_FOUND', 404, ERROR_MESSAGES.STOCK_LEVEL_NOT_FOUND);

const view = (r: typeof itemSiteLevels.$inferSelect & { itemCode?: string; itemName?: string; uom?: string; itemLevel?: string | null }) => ({
  ...r,
  reorderLevel: qtyOut(r.reorderLevel)!,
  reorderQty: qtyOut(r.reorderQty),
  ...(r.itemLevel !== undefined ? { itemLevel: qtyOut(r.itemLevel) } : {}),
});

/** The levels a site has set, with each item's own level beside it. */
export async function siteLevels(db: DbOrTx, projectId: string) {
  const rows = await db
    .select({
      itemId: itemSiteLevels.itemId,
      projectId: itemSiteLevels.projectId,
      reorderLevel: itemSiteLevels.reorderLevel,
      reorderQty: itemSiteLevels.reorderQty,
      updatedBy: itemSiteLevels.updatedBy,
      updatedAt: itemSiteLevels.updatedAt,
      itemCode: items.code,
      itemName: items.name,
      uom: items.uom,
      itemLevel: items.reorderLevel,
    })
    .from(itemSiteLevels)
    .innerJoin(items, eq(items.id, itemSiteLevels.itemId))
    .where(eq(itemSiteLevels.projectId, projectId))
    .orderBy(asc(items.name));
  return rows.map(view);
}

export async function siteLevelRoutes(app: FastifyInstance): Promise<void> {
  const office = [app.authenticate, requirePermission('purchase.manage')];

  // Anyone with the site may read its levels (quantities only).
  app.get('/api/projects/:id/stock-levels', { preHandler: app.authenticate }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const { id } = z.object({ id: uuid }).parse(req.params);
    assertProjectAccess(req.user, id);
    return siteLevels(app.db, id);
  });

  app.put('/api/projects/:id/stock-levels/:itemId', { preHandler: office }, async (req) => {
    const { id, itemId } = params.parse(req.params);
    const body = itemSiteLevelSchema.parse(req.body);
    assertProjectAccess(req.user, id);
    return app.db.transaction(async (tx) => {
      const [item] = await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId));
      const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id));
      if (!item || !project) throw notFound();
      const where = and(eq(itemSiteLevels.itemId, itemId), eq(itemSiteLevels.projectId, id));
      const [before] = await tx.select().from(itemSiteLevels).where(where).for('update');
      const values = { reorderLevel: body.reorderLevel, reorderQty: body.reorderQty ?? null, updatedBy: req.user.id, updatedAt: new Date() };
      const [after] = before
        ? await tx.update(itemSiteLevels).set(values).where(where).returning()
        : await tx.insert(itemSiteLevels).values({ itemId, projectId: id, ...values }).returning();
      await writeAudit(tx, { ...auditContext(req), action: before ? 'update' : 'create', entity: 'item_site_levels', entityId: `${id}:${itemId}`, before: before ?? null, after });
      return view(after!);
    });
  });

  // Removing the site's level falls back to the item's own. Removing one that is not there is harmless.
  app.delete('/api/projects/:id/stock-levels/:itemId', { preHandler: office }, async (req) => {
    const { id, itemId } = params.parse(req.params);
    assertProjectAccess(req.user, id);
    return app.db.transaction(async (tx) => {
      const [before] = await tx.delete(itemSiteLevels).where(and(eq(itemSiteLevels.itemId, itemId), eq(itemSiteLevels.projectId, id))).returning();
      if (before) await writeAudit(tx, { ...auditContext(req), action: 'delete', entity: 'item_site_levels', entityId: `${id}:${itemId}`, before, after: null });
      return { removed: Boolean(before) };
    });
  });
}
