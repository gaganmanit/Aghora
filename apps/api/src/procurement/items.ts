import type { FastifyInstance } from 'fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ITEM_CATEGORIES, itemCreateSchema, itemPatchSchema, type ItemCreate } from '@aghora/shared';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission } from '../auth/guard.js';
import { assertGstRates } from '../bills/common.js';
import type { DbOrTx } from '../db/client.js';
import { parties } from '../db/schema/masters.js';
import { grnLines, indentLines, items, purchaseOrderLines, stockMovements, vendorItems } from '../db/schema/procurement.js';
import { materialNorms } from '../db/schema/contracts.js';
import { siteAssets, stockAuditLines, stockTransferLines, wastageLogs } from '../db/schema/inventory.js';
import { dprAlignments, dprMaterials } from '../db/schema/site.js';
import { DomainError, isUniqueViolation } from '../errors.js';

const idParams = z.object({ id: z.string().uuid() });
const listQuery = z.object({ category: z.enum(ITEM_CATEGORIES).optional(), active: z.enum(['true', 'false']).optional() });

const notFound = () => new DomainError('ITEM_NOT_FOUND', 404, 'Item not found');
const codeTaken = (err: unknown) =>
  isUniqueViolation(err, 'items_code_unique') ? new DomainError('ITEM_CODE_TAKEN', 409, 'An item with this code already exists') : err;

/**
 * A starter item master for Indian residential construction. HSN codes are given only where
 * the 4-digit heading is clear; GST rates are starting points that the CA must confirm (each
 * item's rate can be changed). Loaded only by `seed-items` (CLI) or `seedStarterItems`.
 */
export const STARTER_ITEMS: readonly ItemCreate[] = [
  { code: 'CEM-OPC53', name: 'Cement OPC 53 grade (50 kg bag)', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800, reorderLevel: '50' },
  { code: 'CEM-PPC', name: 'Cement PPC (50 kg bag)', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800, reorderLevel: '50' },
  { code: 'STL-TMT8', name: 'TMT steel bar Fe 500D, 8 mm', category: 'material', uom: 'kg', hsnSac: '7214', gstBps: 1800, reorderLevel: '200' },
  { code: 'STL-TMT12', name: 'TMT steel bar Fe 500D, 12 mm', category: 'material', uom: 'kg', hsnSac: '7214', gstBps: 1800, reorderLevel: '300' },
  { code: 'SND-RIVER', name: 'River sand', category: 'material', uom: 'cft', hsnSac: '2505', gstBps: 500, reorderLevel: '100' },
  { code: 'SND-MSAND', name: 'M-sand (manufactured sand)', category: 'material', uom: 'cft', hsnSac: '2505', gstBps: 500, reorderLevel: '100' },
  { code: 'AGG-20', name: 'Aggregate 20 mm', category: 'material', uom: 'cft', hsnSac: '2517', gstBps: 500, reorderLevel: '100' },
  { code: 'AGG-10', name: 'Aggregate 10 mm', category: 'material', uom: 'cft', hsnSac: '2517', gstBps: 500 },
  { code: 'BRK-RED', name: 'Red clay brick', category: 'material', uom: 'nos', hsnSac: '6904', gstBps: 1200, reorderLevel: '1000' },
  { code: 'BRK-FLYASH', name: 'Fly-ash brick', category: 'material', uom: 'nos', hsnSac: '6815', gstBps: 500, reorderLevel: '1000' },
  { code: 'TIL-VIT600', name: 'Vitrified floor tile 600 × 600 mm', category: 'material', uom: 'sqft', hsnSac: '6907', gstBps: 1800 },
  { code: 'PIP-PVC110', name: 'PVC pipe 110 mm (6 m length)', category: 'material', uom: 'nos', hsnSac: '3917', gstBps: 1800 },
  { code: 'WIR-BIND', name: 'Binding wire', category: 'consumable', uom: 'kg', hsnSac: '7217', gstBps: 1800, reorderLevel: '20' },
  { code: 'WIR-1.5SQ', name: 'Electrical wire 1.5 sq mm (90 m coil)', category: 'material', uom: 'coil', hsnSac: '8544', gstBps: 1800 },
  { code: 'PLY-SHUT12', name: 'Shuttering plywood 12 mm', category: 'consumable', uom: 'sheet', hsnSac: '4412', gstBps: 1800 },
  { code: 'TL-KUDALI', name: 'Kudali (pickaxe)', category: 'tool', uom: 'nos', hsnSac: '8201', gstBps: 1800 },
  { code: 'TL-WBARROW', name: 'Wheelbarrow', category: 'tool', uom: 'nos', hsnSac: '8716', gstBps: 1800 },
  { code: 'MC-MIXER', name: 'Concrete mixer, 1 bag, diesel', category: 'machinery', uom: 'nos', hsnSac: '8474', gstBps: 1800 },
  { code: 'MC-VIBR', name: 'Needle vibrator with 40 mm needle', category: 'machinery', uom: 'nos', gstBps: 1800 },
];

/** Inserts the starter items whose codes are not taken yet; returns how many were added. */
export async function seedStarterItems(db: DbOrTx): Promise<number> {
  let added = 0;
  for (const it of STARTER_ITEMS) {
    const rows = await db
      .insert(items)
      .values({ ...it, hsnSac: it.hsnSac ?? null, reorderLevel: it.reorderLevel ?? null })
      .onConflictDoNothing({ target: items.code })
      .returning({ id: items.id });
    added += rows.length;
  }
  return added;
}

/** Item master: everyone signed in reads (indents need it); purchase.manage writes. */
export async function itemRoutes(app: FastifyInstance): Promise<void> {
  const write = [app.authenticate, requirePermission('purchase.manage')];

  app.get('/api/items', { preHandler: app.authenticate }, async (req) => {
    const q = listQuery.parse(req.query);
    return app.db
      .select()
      .from(items)
      .where(and(q.category ? eq(items.category, q.category) : undefined, q.active ? eq(items.active, q.active === 'true') : undefined))
      .orderBy(asc(items.name));
  });

  /** One item with its vendors (office only) and its stock on each project. */
  app.get('/api/items/:id', { preHandler: app.authenticate }, async (req) => {
    const { id } = idParams.parse(req.params);
    const [item] = await app.db.select().from(items).where(eq(items.id, id));
    if (!item) throw notFound();
    const office = req.user.role !== 'supervisor';
    const vendors = office
      ? await app.db
          .select({
            id: vendorItems.id,
            vendorId: vendorItems.vendorId,
            vendorName: parties.name,
            verificationStatus: parties.verificationStatus,
            ratePaise: vendorItems.ratePaise,
            gstBps: vendorItems.gstBps,
            preferredRank: vendorItems.preferredRank,
            validFrom: vendorItems.validFrom,
            active: vendorItems.active,
          })
          .from(vendorItems)
          .innerJoin(parties, eq(parties.id, vendorItems.vendorId))
          .where(eq(vendorItems.itemId, id))
          .orderBy(asc(vendorItems.preferredRank), asc(parties.name))
      : [];
    const stock = (await itemStock(app.db, id)).filter((s) => office || req.user.projectIds.includes(s.projectId));
    return { ...item, vendors, stock, ...(office && { unitLocked: await unitInUse(app.db, id) }) };
  });

  app.post('/api/items', { preHandler: write }, async (req, reply) => {
    const body = itemCreateSchema.parse(req.body);
    try {
      const row = await app.db.transaction(async (tx) => {
        await assertGstRates(tx, [body.gstBps]);
        const [created] = await tx
          .insert(items)
          .values({ ...body, hsnSac: body.hsnSac ?? null, reorderLevel: body.reorderLevel ?? null })
          .returning();
        await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'items', entityId: created!.id, after: created });
        return created!;
      });
      return reply.status(201).send(row);
    } catch (err) {
      throw codeTaken(err);
    }
  });

  app.patch('/api/items/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = itemPatchSchema.parse(req.body);
    try {
      return await app.db.transaction(async (tx) => {
        const [before] = await tx.select().from(items).where(eq(items.id, id)).for('update');
        if (!before) throw notFound();
        if (patch.uom !== undefined && patch.uom !== before.uom && await unitInUse(tx, id)) {
          throw new DomainError('ITEM_UNIT_IN_USE', 409, `Records already use ${before.uom}. Keep that unit or create another item for a different unit.`);
        }
        if (patch.gstBps !== undefined) await assertGstRates(tx, [patch.gstBps]);
        const [after] = await tx.update(items).set(patch).where(eq(items.id, id)).returning();
        await writeAudit(tx, { ...auditContext(req), action: 'update', entity: 'items', entityId: id, before, after });
        return after!;
      });
    } catch (err) {
      throw codeTaken(err);
    }
  });
}

/** These records store quantities or per-unit values without a conversion factor.
 * A zero balance or inactive rate still has history. Read again after the PATCH
 * row lock so that the first concurrent foreign-key reference is visible. */
async function unitInUse(db: DbOrTx, id: string) {
  const sources = [
    stockMovements, vendorItems, indentLines, purchaseOrderLines, grnLines, materialNorms,
    stockAuditLines, stockTransferLines, wastageLogs, siteAssets, dprMaterials, dprAlignments,
  ];
  const checks = sources.map(table => sql`exists (select 1 from ${table} where ${table.itemId} = ${id})`);
  const result = await db.execute<{ used: boolean }>(sql`select ${sql.join(checks, sql` or `)} as used`);
  return result.rows[0]!.used;
}

/** Quantity of an item on hand per project (all projects; the caller filters). */
async function itemStock(db: DbOrTx, itemId: string) {
  const rows = await db
    .select({
      projectId: stockMovements.projectId,
      qty: sql<string>`sum(${stockMovements.qty})::numeric(14,3)::text`,
    })
    .from(stockMovements)
    .where(eq(stockMovements.itemId, itemId))
    .groupBy(stockMovements.projectId);
  return rows;
}
