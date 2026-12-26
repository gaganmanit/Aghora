import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ERROR_MESSAGES, ITEM_CATEGORIES, can, itemCreateSchema, itemImportSchema, itemPatchSchema, importRequestSchema, normaliseItemName, readItemList, type ImportRowResult, type ItemCreate } from '@aghora/shared';
import { getSetting } from '../masters/settings.js';
import { auditContext, writeAudit } from '../audit/audit.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import { assertGstRates } from '../bills/common.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { grnLines, indentLines, items, purchaseOrderLines, purchaseOrders, stockMovements, vendorItems } from '../db/schema/procurement.js';
import { materialNorms } from '../db/schema/contracts.js';
import { siteAssets, stockAuditLines, stockTransferLines, wastageLogs } from '../db/schema/inventory.js';
import { dprAlignments, dprMaterials } from '../db/schema/site.js';
import { DomainError, isUniqueViolation, conflict } from '../errors.js';
import { importFingerprint, ImportHasErrors, runImport, sendImportErrors } from '../imports/importRuns.js';

/** Content revision of the item master only, independent of stock and supplier queries. */
function itemOut(row: typeof items.$inferSelect) {
  const editRevision =
    'sha256-' +
    createHash('sha256')
      .update(JSON.stringify([row.id, row.code, row.name, row.category, row.uom, row.hsnSac, row.gstBps, row.reorderLevel, row.active]))
      .digest('hex');
  return { ...row, editRevision };
}
const itemStamp = z
  .string()
  .regex(/^"sha256-[a-f0-9]{64}"$/)
  .transform((value) => value.slice(1, -1));
async function currentItemEditor(tx: Tx, id: string, expected?: string) {
  if (expected && expected.toLowerCase() !== id.toLowerCase())
    throw conflict('ITEM_OPERATOR_CHANGED');
  const [current] = await tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, id)).for('share');
  if (!current?.active) throw new DomainError('UNAUTHENTICATED', 401, 'Sign in required');
  if (!can(current.role, 'purchase.manage')) throw new DomainError('FORBIDDEN', 403, 'You no longer have permission to edit items.');
  return { id, role: current.role };
}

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
  {
    code: 'CEM-OPC53',
    name: 'Cement OPC 53 grade (50 kg bag)',
    category: 'material',
    uom: 'bag',
    hsnSac: '2523',
    gstBps: 1800,
    reorderLevel: '50',
  },
  { code: 'CEM-PPC', name: 'Cement PPC (50 kg bag)', category: 'material', uom: 'bag', hsnSac: '2523', gstBps: 1800, reorderLevel: '50' },
  {
    code: 'STL-TMT8',
    name: 'TMT steel bar Fe 500D, 8 mm',
    category: 'material',
    uom: 'kg',
    hsnSac: '7214',
    gstBps: 1800,
    reorderLevel: '200',
  },
  {
    code: 'STL-TMT12',
    name: 'TMT steel bar Fe 500D, 12 mm',
    category: 'material',
    uom: 'kg',
    hsnSac: '7214',
    gstBps: 1800,
    reorderLevel: '300',
  },
  { code: 'SND-RIVER', name: 'River sand', category: 'material', uom: 'cft', hsnSac: '2505', gstBps: 500, reorderLevel: '100' },
  {
    code: 'SND-MSAND',
    name: 'M-sand (manufactured sand)',
    category: 'material',
    uom: 'cft',
    hsnSac: '2505',
    gstBps: 500,
    reorderLevel: '100',
  },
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
    const rows = await app.db
      .select()
      .from(items)
      .where(and(q.category ? eq(items.category, q.category) : undefined, q.active ? eq(items.active, q.active === 'true') : undefined))
      .orderBy(asc(items.name));
    return rows.map(itemOut);
  });

  /**
   * Pass 8, 1.7: what we last paid for the item, newest first: lines of issued orders (not
   * cancelled; short-closed ones count), at the rate approved (amendments included). Office only.
   */
  app.get('/api/items/:id/purchase-history', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async (req) => {
    const { id } = idParams.parse(req.params);
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) }).parse(req.query);
    return { rows: await purchaseHistory(app.db, id, limit) };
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
    return { ...itemOut(item), vendors, stock, ...(office && { unitLocked: await unitInUse(app.db, id) }) };
  });

  app.post('/api/items', { preHandler: write }, async (req, reply) => {
    const { confirmDuplicate, ...body } = itemCreateSchema.parse(req.body);
    const expected =
      req.headers['x-expected-operator-id'] === undefined ? undefined : z.string().uuid().parse(req.headers['x-expected-operator-id']);
    try {
      const result = await app.db.transaction(async (tx) => {
        const actor = await currentItemEditor(tx, req.user.id, expected);
        // A taken code is a refusal (ITEM_CODE_TAKEN); a similar name only a warning, after it.
        const [sameCode] = await tx.select({ id: items.id }).from(items).where(eq(items.code, body.code));
        if (sameCode) throw new DomainError('ITEM_CODE_TAKEN', 409, 'An item with this code already exists');
        const key = normaliseItemName(body.name);
        const matches = (await tx.select({ id: items.id, code: items.code, name: items.name, active: items.active }).from(items).orderBy(asc(items.name)))
          .filter((i) => normaliseItemName(i.name) === key);
        if (matches.length > 0 && confirmDuplicate !== true) return { matches, created: null };
        await assertGstRates(tx, [body.gstBps]);
        const [created] = await tx
          .insert(items)
          .values({ ...body, hsnSac: body.hsnSac ?? null, reorderLevel: body.reorderLevel ?? null })
          .returning();
        const after = matches.length > 0 ? { ...created, confirmedDuplicate: true, matches: matches.map((m) => m.id) } : created;
        await writeAudit(tx, { ...auditContext(req), actor, action: 'create', entity: 'items', entityId: created!.id, after });
        return { matches, created: created! };
      });
      if (!result.created) {
        // A warning, not a refusal: the screen shows the match and asks "Create anyway?".
        return reply.status(409).send({
          code: 'ITEM_POSSIBLE_DUPLICATE',
          message: ERROR_MESSAGES.ITEM_POSSIBLE_DUPLICATE(result.matches.map((m) => `${m.name} (${m.code})`).join(', ')),
          details: { matches: result.matches },
        });
      }
      return reply.status(201).send(itemOut(result.created));
    } catch (err) {
      throw codeTaken(err);
    }
  });

  // Pass 11, 1.4: the starter list loads from the screen. Idempotent by item code; one audit row for a press that adds.
  const starters = [app.authenticate, requireRole('owner', 'accountant')];
  app.get('/api/items/starter', { preHandler: starters }, async () => {
    const taken = new Set((await app.db.select({ code: items.code }).from(items)).map((r) => r.code));
    return { items: STARTER_ITEMS.map((it) => ({ code: it.code, name: it.name, category: it.category, uom: it.uom, hsnSac: it.hsnSac ?? null, gstBps: it.gstBps, alreadyThere: taken.has(it.code) })) };
  });
  app.post('/api/items/starter', { preHandler: starters }, async (req) => {
    return app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('item-import'))`);
      const added = await seedStarterItems(tx);
      if (added > 0) await writeAudit(tx, { ...auditContext(req), action: 'create', entity: 'items', entityId: 'starter-list', after: { added, listed: STARTER_ITEMS.length } });
      return { added };
    });
  });

  // Pass 9, 1.10: add items from a list (CSV): a preview marks each row, then one transaction adds them.
  const importers = [app.authenticate, requirePermission('masters.write'), requirePermission('purchase.manage')];
  app.post('/api/items/import/preview', { preHandler: importers }, async (req) => {
    const { csv } = itemImportSchema.parse(req.body);
    return { rows: (await checkItemList(app.db, csv)).map(({ item: _i, ...r }) => r) };
  });

  // Pass 11, 1.6: through the import runner, under the screen's request id.
  app.post('/api/items/import', { preHandler: importers }, async (req, reply) => {
    const { csv, createAnyway = [], requestId } = importRequestSchema.parse(req.body);
    const anyway = new Set(createAnyway);
    const fingerprint = importFingerprint({ kind: 'items', scope: null, csv, createAnyway });
    try {
      const result = await app.db.transaction(async (tx) => {
        const actor = await currentItemEditor(tx, req.user.id);
        // The item master's own lock too: the starter list and an import must not both add a code.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('item-import'))`);
        return runImport(tx, { kind: 'items', scope: null, requestId, fingerprint, actor: { id: req.user.id, role: req.user.role } }, async () => {
          const rows = await checkItemList(tx, csv);
          const shown = rows.map(({ item: _i, ...r }) => r);
          if (rows.some((r) => r.status === 'error')) throw new ImportHasErrors(shown.map(importRow), ERROR_MESSAGES.IMPORT_HAS_ERRORS);
          let added = 0;
          for (const r of rows) {
            if (r.status === 'already_there' || (r.status === 'possible_duplicate' && !anyway.has(r.row))) continue;
            const [created] = await tx.insert(items).values({ ...r.item!, hsnSac: r.item!.hsnSac ?? null, reorderLevel: r.item!.reorderLevel ?? null }).returning();
            await writeAudit(tx, { ...auditContext(req), actor, action: 'create', entity: 'items', entityId: created!.id, after: { ...created, importedFromList: true, row: r.row } });
            added += 1;
          }
          return { rows: shown.map(importRow), added, skipped: rows.length - added };
        });
      });
      return reply.status(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      if (err instanceof ImportHasErrors) return sendImportErrors(reply, err);
      throw err;
    }
  });

  app.patch('/api/items/:id', { preHandler: write }, async (req) => {
    const { id } = idParams.parse(req.params);
    const patch = itemPatchSchema.parse(req.body);
    const conditional = req.headers['if-match'] !== undefined || req.headers['x-expected-operator-id'] !== undefined;
    const expected = conditional ? itemStamp.parse(req.headers['if-match']) : undefined;
    const operator = conditional ? z.string().uuid().parse(req.headers['x-expected-operator-id']) : undefined;
    try {
      return await app.db.transaction(async (tx) => {
        // First-reference writers (such as indent creation) hold user SHARE before
        // item SHARE. Keep that order during a concurrent authority change too.
        const actor = await currentItemEditor(tx, req.user.id, operator);
        const [before] = await tx.select().from(items).where(eq(items.id, id)).for('update');
        if (!before) throw notFound();
        if (expected !== undefined && expected !== itemOut(before).editRevision) {
          throw conflict('ITEM_CHANGED');
        }
        if (patch.uom !== undefined && patch.uom !== before.uom && (await unitInUse(tx, id))) {
          throw new DomainError(
            'ITEM_UNIT_IN_USE',
            409,
            `Records already use ${before.uom}. Keep that unit or create another item for a different unit.`,
          );
        }
        if (patch.gstBps !== undefined) await assertGstRates(tx, [patch.gstBps]);
        const [after] = await tx.update(items).set(patch).where(eq(items.id, id)).returning();
        await writeAudit(tx, { ...auditContext(req), actor, action: 'update', entity: 'items', entityId: id, before, after });
        return itemOut(after!);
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
    stockMovements,
    vendorItems,
    indentLines,
    purchaseOrderLines,
    grnLines,
    materialNorms,
    stockAuditLines,
    stockTransferLines,
    wastageLogs,
    siteAssets,
    dprMaterials,
    dprAlignments,
  ];
  const checks = sources.map((table) => sql`exists (select 1 from ${table} where ${table.itemId} = ${id})`);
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

/** Lines of issued purchase orders for an item, newest first (Pass 8, 1.7). */
export async function purchaseHistory(db: DbOrTx, itemId: string, limit = 10) {
  return db
    .select({
      poId: purchaseOrders.id,
      poNo: purchaseOrders.docNo,
      date: purchaseOrders.poDate,
      vendorName: parties.name,
      projectCode: projects.code,
      qty: purchaseOrderLines.qty,
      ratePaise: purchaseOrderLines.ratePaise,
    })
    .from(purchaseOrderLines)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.poId))
    .innerJoin(parties, eq(parties.id, purchaseOrders.vendorId))
    .innerJoin(projects, eq(projects.id, purchaseOrders.projectId))
    .where(and(eq(purchaseOrderLines.itemId, itemId), eq(purchaseOrders.status, 'posted')))
    .orderBy(desc(purchaseOrders.poDate), desc(purchaseOrders.issuedAt), desc(purchaseOrderLines.lineNo))
    .limit(limit);
}

type ImportStatus = ImportRowResult['status'];
/** A checked item row as the import runner shows it. */
const importRow = (r: { row: number; code: string; name: string; status: ImportStatus; message?: string }): ImportRowResult & { code: string; name: string } => ({
  row: r.row,
  code: r.code,
  name: r.name,
  label: r.code,
  status: r.status,
  ...(r.message !== undefined && { message: r.message }),
});
/**
 * Pass 9, 1.10: each row of an item list as new, a possible duplicate (the same check as a
 * single create: a similar name, here or earlier in the list) or an error (bad cell, a code
 * already taken, or a GST rate not in Settings).
 */
async function checkItemList(db: DbOrTx, csv: string) {
  const read = readItemList(csv);
  if (read.error) throw new DomainError('IMPORT_BAD_LIST', 422, read.error);
  const existing = await db.select({ code: items.code, name: items.name, uom: items.uom }).from(items).orderBy(asc(items.name));
  const byCode = new Map(existing.map((i) => [i.code, i]));
  const byName = new Map<string, string[]>();
  for (const i of existing) byName.set(normaliseItemName(i.name), [...(byName.get(normaliseItemName(i.name)) ?? []), `${i.name} (${i.code})`]);
  const rates = await getSetting<number[]>(db, 'gst.rates');
  const listed = new Map<string, number>();
  return read.rows.map((r) => {
    const out = { row: r.row, code: r.code, name: r.name, item: r.item };
    if (r.error || !r.item) return { ...out, status: 'error' as ImportStatus, message: r.error };
    const sameCode = byCode.get(r.item.code);
    // Pass 11, 1.6: the same code, name and unit is the item already there; another name is a mistake.
    if (sameCode && normaliseItemName(sameCode.name) === normaliseItemName(r.item.name) && sameCode.uom.trim().toLowerCase() === r.item.uom.trim().toLowerCase())
      return { ...out, status: 'already_there' as ImportStatus, message: 'Already in the item list' };
    if (sameCode) return { ...out, status: 'error' as ImportStatus, message: 'An item with this code already exists' };
    if (!rates.includes(r.item.gstBps)) return { ...out, status: 'error' as ImportStatus, message: ERROR_MESSAGES.IMPORT_GST_RATE(String(r.item.gstBps / 100)) };
    const key = normaliseItemName(r.item.name);
    const matches = byName.get(key);
    const earlier = listed.get(key);
    listed.set(key, earlier ?? r.row);
    if (matches?.length) return { ...out, status: 'possible_duplicate' as ImportStatus, message: ERROR_MESSAGES.ITEM_POSSIBLE_DUPLICATE(matches.join(', ')) };
    if (earlier !== undefined) return { ...out, status: 'possible_duplicate' as ImportStatus, message: `Row ${earlier} of this list has nearly the same name` };
    return { ...out, status: 'new' as ImportStatus };
  });
}
